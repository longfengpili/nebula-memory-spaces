import { createHash } from 'node:crypto'

export function directoryInventory(service, scope) {
  const { pages, native } = service.resolve(scope, { projectWide:true })
  if (!native) throw new Error('目录草稿需要原生星域项目')
  return pages.filter(page => !page.superseded_by && (!page.source_context_id || page.source_context_id === scope.context_id))
    .map(page => {
      const body = page.definition ?? ''
      const version = createHash('sha256').update(JSON.stringify([page.title,page.scope,body,page.versions])).digest('hex')
      return { id:page.path,project_id:scope.project_id,title:page.title,scope:page.scope,body,version }
    }).sort((a,b) => a.id.localeCompare(b.id))
}

export async function projectDirectoryDraft(service, scope) {
  const sources = directoryInventory(service,scope)
  if (!sources.length) throw new Error('此范围暂无已发布项目记忆')
  const model = service.inspectionModel
  if (!model) throw new Error('此实例没有内置模型执行器')
  const topics = new Map()
  const entries = []
  for (let offset=0; offset<sources.length; offset+=4) {
    const batch = sources.slice(offset,offset+4)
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
      if (!topics.has(topic)) topics.set(topic,[])
      topics.get(topic).push(source.id)
      entries.push({id:source.id,title:source.title,version:source.version,topic,summary:row.summary,quote:row.quote})
    }
  }
  const current=directoryInventory(service,scope)
  if (JSON.stringify(current.map(s=>[s.id,s.version])) !== JSON.stringify(sources.map(s=>[s.id,s.version]))) {
    throw new Error('生成期间项目记忆已变更，请重新生成')
  }
  const pages = [...topics.keys()].map(title=>({
    title,sections:entries.filter(entry=>entry.topic===title)
  }))
  const index = pages.map(page=>({topic:page.title,sources:page.sections.length,
    description:page.sections.map(entry=>entry.summary).join(' ').slice(0,240)}))
  return {status:'draft',scope,generated_at:new Date().toISOString(),source_count:sources.length,index,pages}
}
