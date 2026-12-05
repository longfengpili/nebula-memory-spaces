import { createHash, randomUUID } from 'node:crypto'

export function directoryInventory(service, scope) {
  let pages
  if (scope.project_id) {
    const resolved=scope.context_id ? service.resolve(scope,{projectWide:true}) : null
    if (resolved && !resolved.native || !resolved && service.workspace(scope.workspace_id).storage!=='native')
      throw new Error('目录需要原生星域项目')
    pages=resolved?.pages ?? service.native.projectPages(scope,{projectWide:true})
    pages=[...pages,...(service.profile?.(scope).items ?? [])]
  } else if (scope.workspace_id) {
    if (service.workspace(scope.workspace_id).storage!=='native') throw new Error('目录需要原生星域空间')
    pages=[...service.native.overviewPages(scope.workspace_id).filter(page=>page.level==='company'),
      ...service.workspaceProfile(scope).items]
  } else {
    pages=[...service.native.personalPages(),...service.personalKnowledge(),...service.personalProfile().items]
  }
  pages=[...new Map(pages.filter(page=>typeof page.path==='string' && !page.superseded_by &&
    (!page.source_context_id || page.source_context_id===scope.context_id)).reverse().map(page=>[page.path,page])).values()]
  return pages
    .map(page => {
      const body = page.definition ?? ''
      const version = createHash('sha256').update(JSON.stringify([page.title,page.scope,body,page.versions])).digest('hex')
      return { id:page.path,workspace_id:scope.workspace_id,project_id:scope.project_id,title:page.title,scope:page.scope,body,version }
    }).sort((a,b) => a.id.localeCompare(b.id))
}

export function directoryEntries(draft) {
  return draft.pages.flatMap(page=>page.sections.map(entry=>({...entry,topic:page.title})))
}

export async function projectDirectoryDraft(service, scope, previous = []) {
  const sources = directoryInventory(service,scope)

  const model = service.inspectionModel
  if (!model) throw new Error('此实例没有内置模型执行器')
  const existing=new Map(previous.map(row=>[row.id,row]))
  const entries=sources.flatMap(source=>{
    const row=existing.get(source.id)
    return row?.version===source.version ? [row] : []
  })
  const topics = new Map(entries.map(row=>[row.topic,true]))
  const unchanged=new Set(entries.map(row=>row.id))
  const pending=sources.filter(source=>!unchanged.has(source.id))
  for (let offset=0; offset<pending.length; offset+=4) {
    const batch = pending.slice(offset,offset+4)
    const result = await model.directoryBatch({
      id:'directory/'+scope.project_id+'/'+batch[0].version, task:'project_directory',
      scope, sources:batch, topics:[...topics.keys()].slice(0,100)
    })
    if (result.status !== 'ok') throw new Error('目录生成未完成：'+result.status)
    const rows = result.reply.entries
    if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('模型目录条数与底册不一致')
    for (const source of batch) {
      const row = rows.find(item => item?.id === source.id)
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

const directoryKey = scope => 'ai-directory/'+JSON.stringify([scope.workspace_id??null,scope.project_id??null,scope.context_id??null])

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
  const draft=await projectDirectoryDraft(service,scope,current.entries)
  return publishDirectory(service,scope,draft,current.version)
}
