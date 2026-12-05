import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import {CONTEXT, PROJECT, WORKSPACE} from './project-binding.mjs'

export function directoryInventory(service, scope) {
  let pages
  if (scope.project_id) {
    const resolved=scope.context_id ? service.resolve(scope,{projectWide:true}) : null
    if (resolved ? !resolved.native : service.workspace(scope.workspace_id).storage!=='native')
      throw new Error('目录需要原生星域项目')
    if (!resolved) service.projectProfileScope(scope)
    pages=resolved?.pages ?? service.native.projectPages(scope,{projectWide:true})
    pages=[...pages,...(service.profile?.(scope).items ?? [])]
  } else if (scope.workspace_id) {
    if (service.workspace(scope.workspace_id).storage!=='native') throw new Error('目录需要原生星域空间')
    pages=[...service.native.overviewPages(scope.workspace_id).filter(page=>page.level==='company'),
      ...service.workspaceProfile(scope).items]
  } else {
    pages=[...service.native.personalPages(),...service.personalKnowledge(),...service.personalProfile().items]
  }
  if (service.sourceArchive && service.sourceVisibility) {
    const visible=service.sourceVisibility()
    for (const item of service.sourceArchive.entries()) {
      if (item.level!=='source' || item.workspace_id!==scope.workspace_id ||
          item.project_id!==scope.project_id || !visible(item)) continue
      const manifest=service.sourceArchive.manifest(item.id)
      if ((manifest.scope?.context_id ?? null)!==(scope.context_id ?? null)) continue
      pages.push({path:item.id,title:item.title,scope:'资料原件',definition:item.title,versions:[item.version],
        archive:true})
    }
  }
  pages=[...new Map(pages.filter(page=>typeof page.path==='string' && !page.superseded_by &&
    (!page.source_context_id || page.source_context_id===scope.context_id)).reverse().map(page=>[page.path,page])).values()]
  return pages
    .map(page => {
      const body = page.definition ?? ''
      const version = createHash('sha256').update(JSON.stringify([page.title,page.scope,body,page.versions])).digest('hex')
      return { id:page.path,workspace_id:scope.workspace_id,project_id:scope.project_id,title:page.title,scope:page.scope,body,version,archive:page.archive }
    }).sort((a,b) => a.id.localeCompare(b.id))
}

export function directoryEntries(draft) {
  return draft.pages.flatMap(page=>page.sections.map(entry=>({...entry,topic:page.title})))
}

export async function projectDirectoryDraft(service, scope, previous = []) {
  const sources = directoryInventory(service,scope)

  const model = service.inspectionModel
  const existing=new Map(previous.map(row=>[row.id,row]))
  const entries=sources.flatMap(source=>{
    if (source.archive) return [{id:source.id,title:source.title,version:source.version,
      topic:'资料原件',summary:source.title,quote:source.body}]
    const row=existing.get(source.id)
    return row?.version===source.version && row.title===source.title && row.quote && source.body.includes(row.quote) ? [row] : []
  })
  const topics = new Map(entries.map(row=>[row.topic,true]))
  const unchanged=new Set(entries.map(row=>row.id))
  const pending=sources.filter(source=>!unchanged.has(source.id))
  for (let offset=0; offset<pending.length; offset+=4) {
    const batch = pending.slice(offset,offset+4)
    if (!model) throw new Error('此实例没有内置模型执行器')
    const excerpts=new Map(batch.map(source=>[source.id,source.body.slice(0,6800)
      .split(/(?<=[。！？])|\r?\n/).flatMap(line=>line.match(/[\s\S]{1,360}/g) ?? []).map(line=>line.trim()).filter(Boolean)]))
    const result = await model.directoryBatch({
      id:'directory/'+scope.project_id+'/'+batch[0].version, task:'project_directory',
      scope, sources:batch.map(source=>({...source,body:excerpts.get(source.id).map((line,i)=>'【S'+(i+1)+'】'+line).join('\n')})), topics:[...topics.keys()].slice(0,100)
    })
    if (result.status !== 'ok') throw new Error('目录生成未完成：'+result.status)
    const rows = result.reply.entries
    if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('模型目录条数与底册不一致')
    for (const source of batch) {
      const entry = rows.find(item => item?.id === source.id)
      const tag = typeof entry?.quote==='string' && /^【S(\d+)】/.exec(entry.quote)
      const row = tag ? {...entry,quote:excerpts.get(source.id)[Number(tag[1])-1]} : entry
      if (!row || ![row.topic,row.summary,row.quote].every(value => typeof value === 'string' && value.trim()) ||
          row.topic.length>64 || row.summary.length>480 || row.quote.length>600 ||
          !source.body.slice(0,8000).includes(row.quote)) throw new Error('目录引用无法核实：'+source.id)
      const topic=row.topic.trim()
      topics.set(topic,true)
      entries.push({id:source.id,title:source.title,version:source.version,topic,summary:row.summary,quote:row.quote})
    }
  }
  const current=directoryInventory(service,scope)
  if (JSON.stringify(current.map(s=>[s.id,s.version])) !== JSON.stringify(sources.map(s=>[s.id,s.version]))) {
    throw new Error('生成期间项目记忆已变更，请重新生成')
  }
  const pages = [...topics.keys()].sort((a,b)=>a.localeCompare(b)).map(title=>({
    title,sections:entries.filter(entry=>entry.topic===title)
  }))
  const index = pages.map(page=>({topic:page.title,sources:page.sections.length,
    description:page.sections.map(entry=>entry.summary).join(' ').slice(0,240)}))
  return {status:'draft',scope,generated_at:new Date().toISOString(),source_count:sources.length,index,pages}
}

export const directoryKey = scope => 'ai-directory/'+JSON.stringify([scope.workspace_id??null,scope.project_id??null,scope.context_id??null])

export function directoryState(service, scope) {
  const saved=service.configRecord('settings',directoryKey(scope))
  const inventory=new Map(directoryInventory(service,scope).map(row=>[row.id,row]))
  const entries=saved ? directoryEntries(saved).filter(row=>inventory.get(row.id)?.version===row.version) : []
  return {scope,version:saved?.version ?? null,source_count:inventory.size,entries,
    pending:Math.max(0,inventory.size-entries.length),stale:(saved?.source_count ?? 0)-entries.length}
}

export function publishDirectory(service, scope, draft, expectedVersion) {
  const key=directoryKey(scope)
  const old=service.configRecord('settings',key)
  if ((old?.version ?? null)!==expectedVersion) throw new Error('目录已有新版本，请刷新')
  const inventory=new Map(directoryInventory(service,scope).map(row=>[row.id,row]))
  const entries=directoryEntries(draft)
  if (directoryKey(draft.scope)!==key || entries.length!==inventory.size ||
      new Set(entries.map(row=>row.id)).size!==entries.length ||
      entries.some(row=>{
        const source=inventory.get(row.id)
        return !source || row.version!==source.version || row.title!==source.title ||
          !row.topic?.trim() || !row.summary?.trim() || !row.quote?.trim() || !source.body.includes(row.quote)
      })) throw new Error('目录引用或版本需要重新核验')
  const saved={...draft,source_count:inventory.size,status:'published',version:randomUUID()}
  service.database.transaction(()=>{
    if (old) service.saveConfigRecord('settings',key+'/previous',old,{replace:true})
    service.saveConfigRecord('settings',key,saved,{replace:true})
  })
  return saved
}

export async function refreshDirectory(service, scope) {
  const current=directoryState(service,scope)
  let previous=current.entries
  if (!current.version && scope.context_id==='C003') {
    try {
      const legacy=JSON.parse(fs.readFileSync(path.join(service.root+'.mode','C003-recall-directory.json'),'utf8'))
      if (directoryKey(legacy.scope)===directoryKey(scope)) previous=directoryEntries(legacy)
    } catch { /* 首次安装没有试点目录。 */ }
  }
  const draft=await projectDirectoryDraft(service,scope,previous)
  return publishDirectory(service,scope,draft,current.version)
}

const settingsKey='ai-directory-settings'
export const directorySettings = service => service.configRecord('settings',settingsKey) ?? {enabled:false,scopes:[],inspection:false}
export const directoryEnabled = (service,scope) => {
  const settings=directorySettings(service)
  return settings.enabled && settings.scopes.some(item=>directoryKey(item)===directoryKey(scope))
}

export function parseDirectoryScope(input) {
  const {workspace_id,project_id,context_id}=input
  if (workspace_id!==undefined && (typeof workspace_id!=='string' || !WORKSPACE.test(workspace_id)) ||
      project_id!==undefined && (!workspace_id || typeof project_id!=='string' || !PROJECT.test(project_id)) ||
      context_id!==undefined && (!project_id || typeof context_id!=='string' || !CONTEXT.test(context_id)))
    throw new Error('目录范围无效')
  return { ...(workspace_id ? {workspace_id} : {}),...(project_id ? {project_id} : {}),...(context_id ? {context_id} : {}) }
}

export function configureDirectory(service,input) {
  const current=directorySettings(service)
  const {enabled=current.enabled,inspection=current.inspection,scopes=current.scopes}=input
  if (typeof enabled!=='boolean' || typeof inspection!=='boolean' || !Array.isArray(scopes) || scopes.length>200)
    throw new Error('目录设置无效')
  const unique=new Map()
  for (const item of scopes) {
    const scope=parseDirectoryScope(item)
    directoryInventory(service,scope)
    unique.set(directoryKey(scope),scope)
  }
  const settings={enabled,inspection,scopes:[...unique.values()]}
  service.saveConfigRecord('settings',settingsKey,settings,{replace:true})
  return settings
}
