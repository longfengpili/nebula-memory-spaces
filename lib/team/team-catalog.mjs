import { allowsTeamAccess } from './team-access.mjs'
import { buildLexicalIndex } from '../recall/project-lexical.mjs'
import { historicalEntryReader } from '../recall/known-at.mjs'
import { memoryScorer, scoreMemoryId } from '../recall/recall-scoring.mjs'
import { projectRecallIntent, recallProject, effectiveValidity } from '../recall/project-recall.mjs'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { readRecallSettings, describeRecallRun } from '../recall/recall-settings.mjs'
import { mergeBusinessProfiles } from '../profiles/profile-selections.mjs'
import { teamEvents } from './team-provenance.mjs'
import { currentHistoryMemory, memoryReference, memoryRevisionInfo } from '../reviews/memory-revision-history.mjs'
import { memorySnapshot } from '../reviews/memory-revisions.mjs'

export function fail(status,message) { throw Object.assign(new Error(message),{status}) }

export function teamScope(input) {
  const {workspace_id,project_id,context_id}=input
  const layer=input.layer ?? (project_id?'project':workspace_id?'workspace':'global')
  if (!['global','personal','workspace','project'].includes(layer) ||
      (['global','personal'].includes(layer) && (workspace_id || project_id || context_id)) ||
      (layer==='workspace' && (!workspace_id || project_id || context_id)) ||
      (layer==='project' && (!workspace_id || !project_id))) fail(400,'范围无效')
  return {layer,...(workspace_id?{workspace_id}:{}),...(project_id?{project_id}:{}),...(context_id?{context_id}:{})}
}

function scopesFor(service,principal,scope,permission,layered=false) {
  if(scope.layer!=='global') {
    const canAddress=principal.isAdmin || principal.grants.some(grant=>grant.layer===scope.layer &&
      grant.workspace_id===scope.workspace_id && grant.project_id===scope.project_id)
    if(!canAddress) return []
    const candidates=[scope]
    if(layered && scope.layer==='project') candidates.push({layer:'workspace',workspace_id:scope.workspace_id})
    if(layered && scope.layer!=='personal') candidates.push({layer:'personal'})
    return candidates.filter(candidate=>allowsTeamAccess(principal,permission,candidate))
  }
  if(principal.isAdmin) {
    return [{layer:'personal'},...service.workspaces().flatMap(({workspace_id})=>[
      {layer:'workspace',workspace_id},...Object.keys(service.native.metadata(workspace_id).projects ?? {})
        .map(project_id=>({layer:'project',workspace_id,project_id}))])]
  }
  const allowed=principal.grants.filter(grant=>allowsTeamAccess(principal,permission,grant))
  return [...new Map(allowed.map(grant=>[JSON.stringify([grant.layer,grant.workspace_id,grant.project_id]),grant])).values()]
}

// 每次查询只读取精确授权层的正文，然后使用这些正文建立检索索引。
export function teamRows(service,principal,scope,types=['memory','profile'],layered=false,permission=null,{history=false}={}) {
  const db=service.database.db
  const rows=[],allowed=new Set()
  for(const type of types) {
    for(const grant of scopesFor(service,principal,scope,permission??'read_'+type,layered)) {
      allowed.add(type)
      const records=db.prepare(`SELECT * FROM catalog_entries WHERE (status='published' OR (? AND entry_type='memory' AND status='superseded')) AND entry_type=?
        AND owner_level=? AND workspace_id IS ? AND project_id IS ? AND (? IS NULL OR context_id IS NULL OR context_id=?)`)
        .all(Number(history),type,grant.layer,grant.workspace_id??null,grant.project_id??null,scope.context_id??null,scope.context_id??null)
      for(const row of records) {
        const attributes=JSON.parse(row.attributes), record=attributes.record ?? {}
        if(scope.project_id && grant.layer==='workspace' && type==='memory' &&
          !workspaceApplies(service,scope,record)) continue
        rows.push({id:row.entry_id,title:row.title,text:row.body,layer:grant.layer,
          workspace_id:row.workspace_id,project_id:row.project_id,context_id:row.context_id,
          type,status:row.status,record_id:row.record_id,updated_at:row.updated_at,concept_key:record.concept_key ?? attributes.concept_key,
          enabled:attributes.enabled ?? false,revision:attributes.profile_revision,attributes,record})
      }
      if(type==='memory' && grant.layer==='personal') {
        const archives=db.prepare(`SELECT id,version,title,body,updated_at FROM source_archives
          WHERE scope_json IS NULL AND json_extract(provenance_json,'$.kind')='published_wiki'
          AND json_extract(provenance_json,'$.status')='published'`).all()
        for(const archive of archives) rows.push({id:'source-archive:'+archive.id+':'+archive.version,
          title:archive.title,text:archive.body??'',concept_key:archive.id,layer:'personal',type,updated_at:archive.updated_at,
          attributes:{},record:{}})
      }
    }
  }
  if(!allowed.size) fail(403,'缺少读取权限')
  return rows
}

function workspaceApplies(service,scope,record) {
  if (record.target_scope==='all_projects') return true
  if (record.target_scope==='all_products') return service.native.metadata(scope.workspace_id).types?.[scope.project_id]==='product'
  return record.targets?.includes(scope.project_id)
}

function readableHistory(service,principal,scope,row) {
  return Boolean(currentHistoryMemory(service,service.database.memory(row.id),entry=>
    allowsTeamAccess(principal,'read_memory',{...entry,layer:entry.owner_level}) &&
    (entry.owner_level!=='workspace' || !scope.project_id || workspaceApplies(service,scope,entry.record))))
}

function matchReference(row,id) {
  return row.id===id || row.type==='memory' && row.record_id && memoryReference(row)===id
}

export function publicItem(row) {
  const {id,title,text,layer,workspace_id,project_id,context_id,type,updated_at,concept_key,enabled,revision,
    revision_number,revision_id,revision_at,source_revision_number}=row
  return {id,title,text,definition:text,layer,workspace_id,project_id,context_id,type,updated_at,concept_key,
    ...(revision_number ? {revision_number,revision_at,...(revision_id ? {revision_id} : {})} : {}),
    ...(source_revision_number ? {source_revision_number} : {}),
    ...(type==='profile'?{enabled,revision}:{})}
}

function applicable(service,principal,scope) {
  const groups={personal:[],workspace:[],project:[]}
  const conflicts=[]
  const scopes=scopesFor(service,principal,scope,'read_profile',true)
  for(const grant of scopes) {
    const {workspace_id,project_id,layer}=grant
    const result=layer==='personal'?service.personalProfile():layer==='workspace'?
      service.workspaceProfile({workspace_id,project_id:scope.project_id}):service.profile({workspace_id,project_id})
    for(const item of result.items) {
      if(scope.context_id && item.source_context_id && scope.context_id!==item.source_context_id) continue
      if(scope.context_id && item.context_id && scope.context_id!==item.context_id) continue
      const id=item.path?.startsWith('native/')?JSON.stringify([workspace_id,item.path.slice(7)]):
        item.path?.startsWith('personal/')?item.path.slice(9):item.id
      groups[layer].push({id,title:item.title,text:item.definition,definition:item.definition,layer,
        type:'profile',enabled:true,workspace_id,project_id,context_id:item.context_id,concept_key:item.concept_key,
        revision:item.source?.revision,profile_kind:layer,attributes:{},record:{},
        revision_number:item.revision_number,revision_at:item.revision_at,source_revision_number:item.source?.revision_number})
    }
    for(const conflict of result.conflicts??[]) conflicts.push(conflict.concept_key)
  }
  if(scope.layer==='project') {
    const merged=mergeBusinessProfiles({items:groups.workspace,conflicts:[]},{items:groups.project,conflicts:[]})
    groups.workspace=merged.workspace
    groups.project=merged.project
    conflicts.push(...merged.conflicts.map(row=>row.concept_key))
  }
  return {allowed:scopes.length>0,rows:Object.values(groups).flat().filter(row=>row.layer==='personal'||!conflicts.includes(row.concept_key))}
}

function sourceDocument(service,principal,row,edition) {
  const snapshot=edition?.snapshot ?? memorySnapshot({...row,body:row.text})
  const archiveId=row.id.startsWith('source-archive:')?row.id:snapshot.archive_id
  if(!archiveId) return {text:snapshot.body,files:[]}
  const manifest=service.sourceArchive.manifest(archiveId), owner=manifest.scope??{}
  const archiveScope={layer:owner.project_id?'project':owner.workspace_id?'workspace':'personal',
    workspace_id:owner.workspace_id,project_id:owner.project_id}
  if(!allowsTeamAccess(principal,'read_source',archiveScope)) fail(403,'缺少归档原件权限')
  if(manifest.files.reduce((sum,file)=>sum+file.size,0)>8*1024*1024) fail(413,'归档原件超过读取上限')
  const files=manifest.files.map(({index,name,sha256,size})=>{
    const entry=service.sourceArchive.file(archiveId,String(index)),bytes=fs.readFileSync(entry.path)
    if(createHash('sha256').update(bytes).digest('hex')!==sha256) fail(409,'归档原件校验失败')
    return {index,name:/^(?:[a-z]:|[/\\\\])/i.test(name)?name.split(/[/\\\\]/).at(-1):name,size,sha256,base64:bytes.toString('base64')}
  })
  return {archive_id:archiveId,text:service.sourceArchive.document(archiveId).text,files}
}

function graphEdges(service,rows) {
  const identifiers=new Map(), nodes=[]
  for(const row of rows) {
    const id=row.type==='memory' && row.record_id ? 'business:'+JSON.stringify(row.workspace_id?
      [row.workspace_id,'native/'+row.record_id]:['personal','personal/'+row.record_id]):row.id
    identifiers.set(id,row.id)
    nodes.push({id,text:row.text,workspace_id:row.workspace_id,reference_ids:(row.record?.sources??[])
      .map(source=>'business:'+JSON.stringify([row.workspace_id,'native/'+source]))})
  }
  return service.relations.edges(nodes).map(edge=>({from:identifiers.get(edge.from),to:identifiers.get(edge.to),type:edge.type}))
}

function revisions(service,row,input) {
  if(row.type==='profile') return service.authoredProfileRevisions(row.id).revisions.map(({title,text,revision,revision_number,enabled,at,current})=>
    ({title,text,revision,revision_number,enabled,at,current:Boolean(current)}))
  const ledger=input.revision_id!=null ? [memoryEdition(service,row,input.revision_id)] : service.database.revisions.list(row.id)
  const annotations=input.context_id && input.revision_id==null?service.database.revisions.list(row.id,input.context_id):[]
  return [...ledger,...annotations].map(entry=>({version:entry.version,kind:entry.kind,at:entry.changed_at,
    title:entry.snapshot.title,text:entry.snapshot.body})).concat(ledger.length?[]:[
      {version:itemRevision(service,row)?.revision_number ?? 1,kind:'baseline',at:row.updated_at,title:row.title,text:row.text}])
}

function memoryEdition(service,row,revisionId) {
  let key
  try { key=JSON.parse(revisionId) } catch { /* 下方统一拒绝未知或越界版本 */ }
  if (!Array.isArray(key) || key.length!==3 || key[0]!==row.record_id || key[1]!=='memory' ||
      !Number.isSafeInteger(key[2]) || key[2]<1) fail(404,'找不到这条记忆的修订')
  const [edition]=service.database.revisions.list(row.id,'',{version:key[2]})
  if (!edition) fail(404,'找不到这条记忆的修订')
  return edition
}

function itemRevision(service,row) {
  return memoryRevisionInfo(service.database,row.id,{
    entryId:row.type==='memory' && !row.id.startsWith('source-archive:') ? row.id : undefined
  })
}

export function teamRead(service,principal,route,input,scope) {
  if(route==='profiles') {
    const profiles=applicable(service,principal,scope)
    if(!profiles.allowed) fail(403,'缺少画像权限')
    const items=profiles.rows.filter(row=>!input.filter_layer || row.layer===input.filter_layer).map(publicItem)
    return {scope,items,...Object.fromEntries(['personal','workspace','project'].map(layer=>[layer,items.filter(item=>item.layer===layer)]))}
  }
  if(route==='source') {
    const id=input.id??input.entry_id
    const row=teamRows(service,principal,scope,['memory'],false,'read_source',{history:true}).find(row=>matchReference(row,id))
    if(!row) fail(404,'找不到原件')
    const history=row.status==='superseded' || input.revision_id!=null
    if(history && !readableHistory(service,principal,scope,row)) fail(404,'找不到原件')
    const edition=input.revision_id!=null ? memoryEdition(service,row,input.revision_id) : row.status==='superseded' ?
      service.database.revisions.list(row.id).findLast(item=>item.kind!=='superseded') : undefined
    if (history && (!edition || edition.kind==='superseded')) fail(404,'找不到原件')
    return {scope,id:row.id,...sourceDocument(service,principal,row,edition)}
  }
  const dataVersion=route==='search' ? service.database.dataVersion() : undefined
  const history=route==='revisions' || route==='search' && Boolean(input.known_at)
  let rows=teamRows(service,principal,scope,undefined,['search','graph'].includes(route) && input.layered!=='false',null,{history})
  if(route==='graph') return {scope,nodes:rows.map(({id,title,layer,type})=>({id,title,layer,type})),edges:graphEdges(service,rows)}
  if(route==='stats') {
    return {scope,nodes:rows.length,edges:graphEdges(service,rows).length,
      memories:rows.filter(row=>row.type==='memory').length,profiles:rows.filter(row=>row.type==='profile').length}
  }
  if(route==='detail' || route==='revisions') {
    const row=rows.find(item=>matchReference(item,input.id??input.entry_id))
    if(!row) fail(404,'找不到条目')
    if(route==='revisions') {
      if (row.status==='superseded' && !readableHistory(service,principal,scope,row)) fail(404,'找不到条目')
      return {scope,id:row.id,revisions:revisions(service,row,input)}
    }
    const audit=teamEvents(service.database,row.id)
    return {scope,item:{...publicItem({...row,...itemRevision(service,row)}),provenance:audit.find(event=>event.action==='created')??null,audit}}
  }
  const query=input.q ?? input.query
  const limit=Number(input.top_k ?? input.limit ?? 20)
  if(typeof query!=='string' || !query.trim() || query.length>2000 || !Number.isInteger(limit) || limit<1 || limit>100) fail(400,'查询词或条数无效')
  const settings=readRecallSettings(service)
  const intent=projectRecallIntent({...input,query,recent:input.recent??settings.recent})
  rows=rows.filter(row=>row.type==='memory')
  const selectedProfiles=settings.profiles && !intent.known_at ? applicable(service,principal,scope).rows.filter(row=>
    (input.layered!=='false' || scope.layer==='global' || row.layer===scope.layer) &&
    (input.include_personal!=='false' || scope.layer==='personal' || row.layer!=='personal')):[]
  if(input.include_personal==='false' && scope.layer!=='personal') rows=rows.filter(row=>row.layer!=='personal')
  const profilesById=new Map(selectedProfiles.map(row=>[row.id,row]))
  const ids=new Set(rows.map(row=>row.id))
  rows.push(...selectedProfiles.filter(row=>!ids.has(row.id)))
  const since=input.updated_after?Date.parse(input.updated_after):null
  if(since!==null && !Number.isFinite(since)) fail(400,'更新时间无效')
  const historical=intent.known_at ? historicalEntryReader(service.database,intent.known_at) : undefined
  let unknown=0
  const pages=rows.flatMap(row=>{
    let metadata=row.record
    if(!historical && row.type==='memory' && row.layer==='project' && row.record.confirmed_at) {
      const native=service.native.databasePage({record:row.record,title:row.title,body:row.text,updated_at:row.updated_at})
      metadata=service.annotatedBusinessPage({workspace_id:row.workspace_id,project_id:row.project_id,context_id:row.context_id},native)
    }
    if (historical) {
      if (row.status==='superseded' && !readableHistory(service,principal,scope,row)) return []
      const edition=row.type==='memory' && row.record_id && historical({...row,owner_level:row.layer},scope.context_id ?? row.context_id)
      if (!edition?.snapshot) { unknown+=Number(!edition || edition.unverified); return [] }
      const {snapshot,...revision}=edition
      if (row.layer==='workspace' && scope.project_id && !workspaceApplies(service,scope,snapshot)) return []
      metadata=snapshot
      row={...row,...revision,title:snapshot.title,text:snapshot.body,updated_at:revision.revision_at}
    }
    return [{row,path:row.id,title:row.title,definition:row.text,
    concept_key:row.concept_key,scope:metadata.scope,versions:metadata.versions??[],
    validity:metadata.validity,aliases:metadata.aliases??[],level:row.layer==='workspace'?'company':row.layer,
    confirmed_at:row.record.confirmed_at ?? '',source_ids:((historical ? metadata.source_ids : row.record.sources) ?? []).map(id=>JSON.stringify([row.workspace_id,id]))}]})
    .filter(page=>(!intent.version || page.versions.includes(intent.version)) &&
      (since===null || Date.parse(page.row.updated_at)>=since) && (!intent.as_of ||
        (effectiveValidity(page)?.from<=intent.as_of && (!page.validity.to || page.validity.to>intent.as_of))))
  const edges=settings.graph && !historical?graphEdges(service,pages.map(page=>page.row)).map(({from,to,type})=>[from,to,type]):[]
  const scoreCandidate=historical ? undefined : memoryScorer(service,settings,({row})=>row.type==='memory' && row.record_id
    ? scoreMemoryId(row,{path:row.layer==='personal'?'personal/'+row.record_id:'native/'+row.record_id,level:row.layer}) : row.id)
  const ranked=recallProject(buildLexicalIndex(pages),pages,pages,intent,edges,pages,{...settings,graph:settings.graph && !historical,weakRetry:settings.weak_retry,scoreCandidate})
  const selected=ranked.hits.slice(0,limit)
  const recall={lexical:[],time:[],graph:[],profile:[]}
  let hits=selected.map(({page,score,signals,scoring})=>{
    for(const arm of ['lexical','time','graph']) if(signals[arm]) recall[arm].push({id:page.path,reason:signals[arm]})
    if(profilesById.has(page.path)) recall.profile.push({id:page.path,reason:'已启用的画像'})
    return {...publicItem({...page.row,...(page.row.type==='memory' && !historical ? itemRevision(service,page.row) : {})}),score,scoring}
  })
  if (service.database.dataVersion()!==dataVersion) hits=hits.map(
    ({revision_number,revision_id,revision_at,source_revision_number,...hit})=>hit)
  return {scope,hits,recall,...(historical ? {known_at:intent.known_at,known_time_unverified:unknown} : {}),
    recall_run:describeRecallRun(historical ? {...settings,graph:false,profiles:false} : settings,scope,{intent,updated_after:input.updated_after,analysis:ranked.analysis})}
}
