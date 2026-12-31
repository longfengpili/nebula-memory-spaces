import { profileRevision, priorProfileSelections } from './profile-selections.mjs'
import { profileConversionReceipts } from './profile-conversion.mjs'

function range({layer,workspace_id,project_id,context_id}, writing=false) {
  const scoped = [workspace_id,project_id,context_id]
  if (scoped.some(id=>id !== undefined && (typeof id !== 'string' || !id.trim()))) throw new Error('画像范围无效')
  if (layer==='personal' && scoped.every(id=>id===undefined)) return {layer}
  if (layer==='workspace' && workspace_id && !context_id && (!writing || !project_id)) {
    return {layer,workspace_id,...(project_id ? {project_id} : {})}
  }
  if (layer==='project' && workspace_id && project_id) return {layer,workspace_id,project_id,...(context_id ? {context_id} : {})}
  throw new Error('请选择有效的画像层级与范围')
}

function refId(scope,id) {
  // The same source can be selected independently for a project and its directory.
  const owner=scope.layer==='workspace' ? {layer:scope.layer,workspace_id:scope.workspace_id} : scope
  return 'ref.'+Buffer.from(JSON.stringify([owner,id])).toString('base64url')
}

function selections(service,scope) {
  if (scope.layer!=='project') return service.profileSelections.read(scope.layer,scope.workspace_id,true)
  const records=service.annotations.cache.get(service.annotations.directory(scope))
  return new Map([...(records?.values() ?? [])].map(({data})=>[data.path,data]))
}

function selectedRecord(records,scope,item) {
  return records.get(scope.layer==='project' ? item.path : item.id)
}

function referenceVersion(item,record) {
  return profileRevision([item.source?.revision ?? null,Boolean(item.selected),
    record?.changed_at ?? record?.profile_changed_at ?? null,record?.profile_history?.length ?? 0])
}

function managementEntries(service,scope) {
  if (scope.layer==='personal') {
    const data=service.personalProfile({manage:true})
    if (service.database) {
      const entries=new Map(data.entries.map(item=>[item.id,item]))
      for (const item of service.personalMemoryProfileEntries()) entries.set(item.id,item)
      data.entries=[...entries.values()]
    }
    return data
  }
  return scope.layer==='workspace' ? service.workspaceProfile({...scope,manage:true}) : service.profile({...scope,manage:true})
}

function describe(scope,item,record) {
  const authored=Boolean(item.authored)
  return {...item,layer:scope.layer,source_type:authored?'text':'memory',profile_id:authored?item.id:refId(scope,item.id),
    revision:authored?item.source.revision:referenceVersion(item,record)}
}

export function listProfiles(service,input) {
  const scope=range({...input,layer:input.scope})
  const data=managementEntries(service,scope)
  const records=selections(service,scope)
  const conversions=profileConversionReceipts(service,data.entries.filter(item=>item.authored).map(item=>item.id))
  return {...data,entries:data.entries.map(item=>{
    const managed=describe(scope,service.withProfileSourceRevision(item),selectedRecord(records,scope,item))
    const conversion=conversions.get(item.id)
    return conversion ? {...managed,conversion} : managed
  })}
}

function findReference(service,profile_id) {
  let raw
  try { raw=JSON.parse(Buffer.from(profile_id.slice(4),'base64url').toString()) } catch { throw new Error('画像编号无效') }
  if (!Array.isArray(raw) || raw.length!==2 || !raw[0]) throw new Error('画像编号无效')
  const scope=range(raw[0],true)
  if (refId(scope,raw[1])!==profile_id) throw new Error('画像编号无效')
  const item=managementEntries(service,scope).entries.find(row=>row.id===raw[1] && !row.authored)
  if (!item) throw new Error('找不到画像来源')
  return {scope,item}
}

function setReference(service,scope,item,input) {
  const args={...scope,usage_policy:input.usage_policy,id:item.id,path:item.path,enabled:input.enabled,
    expected_revision:item.source?.revision,confirmation_ref:input.confirmation_ref}
  if (scope.layer==='project') service.setProjectProfile(args)
  else if (scope.layer==='workspace') service.setWorkspaceProfile(args)
  else service.setPersonalProfile(args)
  const updated=managementEntries(service,scope).entries.find(row=>row.id===item.id)
  return describe(scope,service.withProfileSourceRevision(updated),selectedRecord(selections(service,scope),scope,updated))
}

export async function createProfile(service,input,legacyWrite) {
  const scope=range(input,true)
  if (input.source_type==='text') {
    if (!service.database && scope.layer==='personal' && legacyWrite) {
      service.profileText(input.title,input.text)
      if (input.enabled) throw new Error('旧库个人画像请在保存后选用')
      return legacyWrite({text:input.text,tags:input.tags,importance:input.importance,scope:'personal_profile'})
    }
    const result=service.createAuthoredProfile(input)
    return {...result,profile_id:result.id,source_type:'text'}
  }
  if (input.source_type!=='memory') throw new Error('请选择画像来源 text 或 memory')
  const create=()=>{
    const item=managementEntries(service,scope).entries.find(row=>row.id===input.source_id && !row.authored)
    if (!item?.source?.revision) throw new Error('请选择当前范围内的来源记忆')
    if (input.expected_revision!==item.source.revision) throw new Error('来源已更新，请刷新后重新确认')
    if (item.selected) throw new Error('来源已选用，请更新现有画像')
    if (input.enabled===false) throw new Error('选用来源记忆时须启用画像')
    return setReference(service,scope,item,{...input,enabled:true})
  }
  return service.database ? service.database.transaction(create) : create()
}

export function updateProfile(service,input) {
  if (!input.profile_id.startsWith('ref.')) {
    const editable=['profile_id','expected_revision','title','text','enabled','target_scope','targets','usage_policy']
    if (Object.keys(input).some(key=>!editable.includes(key))) throw new Error('不能更改画像来源或所属层级')
    return service.updateAuthoredProfile(input)
  }
  const update=()=>{
    const {scope,item}=findReference(service,input.profile_id)
    const record=selectedRecord(selections(service,scope),scope,item)
    if (!record && !item.selected) throw new Error('来源尚未选用')
    if (input.expected_revision!==referenceVersion(item,record)) throw new Error('画像已更新，请重新读取后再编辑')
    if(Object.hasOwn(input,'usage_policy')){
      if(!item.selected || item.state!=='eligible' || Object.keys(input).some(k=>!['profile_id','expected_revision','usage_policy'].includes(k)))
        throw Error('仅可单独调整当前有效画像的使用策略')
      return setReference(service,scope,item,{...input,enabled:true,confirmation_ref:record?.confirmation_ref||'在画像管理中设置使用策略'})
    }
    if (Object.keys(input).some(key=>!['profile_id','enabled','confirmation_ref','expected_revision'].includes(key))) {
      throw new Error('引用画像仅支持更新选用状态与确认依据')
    }
    return setReference(service,scope,item,input)
  }
  return service.database ? service.database.transaction(update) : update()
}

export function profileRevisions(service,id) {
  if (!id.startsWith('ref.')) return service.authoredProfileRevisions(id)
  const {scope,item}=findReference(service,id)
  const record=selectedRecord(selections(service,scope),scope,item)
  if (!record && !item.selected) throw new Error('来源尚未选用')
  const revisions=priorProfileSelections(record)
  if (!revisions.length) revisions.push({title:item.title,text:item.definition,revision:item.source?.revision,enabled:item.selected})
  for (const [index,version] of revisions.entries()) {
    version.source_revision=version.revision
    version.revision_number=revisions.length-index
    delete version.revision
  }
  revisions[0].revision=referenceVersion(item,record)
  revisions[0].current=true
  return {id,revisions}
}
