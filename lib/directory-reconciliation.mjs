import {
  directoryEnabled, directoryInventory, directoryKey, directorySnapshot, directoryState, publishDirectory
} from './project-directory.mjs'

const actions=new Set(['dedup','merge','choose','hold'])
const settingKey=scope=>directoryKey(scope)+'/reconciliation'
const bounded=(value,size)=>typeof value==='string' && value.trim() && value.length<=size

export function directoryReconciliations(service,scope) {
  return service.configRecord('settings',settingKey(scope)) ?? []
}

export function saveDirectoryReconciliations(service,scope,records) {
  if (records.length) service.saveConfigRecord('settings',settingKey(scope),
    [...directoryReconciliations(service,scope),...records],{replace:true})
}

export function directoryEvidence(body) {
  return (body.match(/[^。！？\r\n]+[。！？]?|[。！？]/gu) ?? [])
    .flatMap(line=>line.match(/[\s\S]{1,550}/gu) ?? [])
    .map(line=>line.trim()).filter(Boolean).map((text,index)=>({ref:'E'+(index+1),text}))
}

export function verifiedDirectoryDraft(source,draft) {
  if (!bounded(draft?.topic,64) || !bounded(draft?.summary,480) || !Array.isArray(draft.evidence) ||
      !draft.evidence.length || draft.evidence.length>16) return null
  const evidence=[...new Set(draft.evidence.map(value=>typeof value==='string' ? value : value?.text))]
  if (!evidence.every(text=>bounded(text,600) && source.body.includes(text))) return null
  return {topic:draft.topic.trim(),summary:draft.summary.trim(),quote:evidence[0],evidence_quotes:evidence}
}

export function publishDirectoryChanges(service,scope,state,changes,{redirects}={}) {
  if (!changes.size) return state.version
  const entries=state.entries.map(entry=>{
    const update=changes.get(entry.id)
    return update ? {...entry,topic:update.topic,summary:update.summary,quote:update.quote,
      evidence_quotes:update.evidence_quotes,
      ...(Object.hasOwn(update,'preferred_child') ? {preferred_child:update.preferred_child} : {}),
      ...(update.related_topics ? {related_topics:update.related_topics} : {})} : entry
  })
  const snapshot=directorySnapshot(scope,entries,state.wiki)
  if (redirects) snapshot.topic_redirects=redirects
  return publishDirectory(service,scope,snapshot,state.version,{operation:'inspection'}).version
}

// The administrator applies an accepted preview while the server is offline.
export function applyDirectoryPreview(service,scope,{batchId,plans,at=Date.now()}) {
  if (!bounded(batchId,120) || !Array.isArray(plans) || !plans.length || !directoryEnabled(service,scope) ||
      plans.some(row=>!bounded(row?.id,120) || !bounded(row.source_id,240) || !actions.has(row.action) ||
        !bounded(row.reason,600) || !Array.isArray(row.review_ids) || row.review_ids.length<2 ||
        new Set(row.review_ids).size!==row.review_ids.length || typeof row.update!=='boolean') ||
      new Set(plans.map(row=>row.source_id)).size!==plans.length || new Set(plans.map(row=>row.id)).size!==plans.length) {
    throw new Error('目录归并验收清单无效')
  }
  return service.database.transaction(()=>{
    const state=directoryState(service,scope)
    if (!state.version || state.pending || state.stale) throw new Error('请先刷新当前目录')
    const auditKey=directoryKey(scope)+'/inspection'
    const audit=service.configRecord('settings',auditKey)
    const prior=new Map(directoryReconciliations(service,scope).filter(row=>row.batch_id===batchId)
      .map(row=>[row.group_id,row]))
    const history=new Map((audit?.findings ?? []).map(row=>[row.review_id,row]))
    const sources=new Map(directoryInventory(service,scope).map(row=>[row.id,row]))
    const entries=new Map(state.entries.map(row=>[row.id,row]))
    const changes=new Map()
    const decisions=[]
    const outcomes=plans.map(plan=>{
      if (prior.has(plan.id)) return prior.get(plan.id)
      const source=sources.get(plan.source_id), entry=entries.get(plan.source_id)
      const draft=source && verifiedDirectoryDraft(source,plan.draft)
      let issue=null
      if (!source || !entry || source.archive || source.version!==plan.version ||
          (plan.context ?? null)!==source.source_context_id) issue='原文版本或可见范围在预演后已变化'
      else if (!plan.review_ids.every(id=>{
        const row=history.get(id)
        return row?.id===source.id && row.version===source.version && row.status==='deferred'
      })) issue='原处理记录已变化，需要重新核对'
      else if (!plan.current || ['topic','summary','quote'].some(field=>entry[field]!==plan.current[field]) ||
          (entry.evidence_quotes?.length ?? 0)>0) issue='当前目录在预演后已变化'
      else if (plan.action!=='hold' && !draft) issue='归并稿或引文无法核验'
      const status=issue || plan.action==='hold' ? 'deferred' : plan.update ? 'applied' : 'unchanged'
      if (status==='applied') changes.set(source.id,draft)
      const record={batch_id:batchId,group_id:plan.id,source_id:plan.source_id,source_version:plan.version,
        title:source?.title ?? plan.title,action:plan.action,status,candidate_ids:plan.review_ids,
        reason:plan.reason,verification:issue || plan.citation_review || plan.reason,at,
        topic:draft?.topic ?? null,summary:draft?.summary ?? null,evidence:draft?.evidence_quotes ?? []}
      decisions.push(record)
      return record
    })
    const version=publishDirectoryChanges(service,scope,state,changes)
    if (changes.size && audit?.version===state.version) {
      service.saveConfigRecord('settings',auditKey,{...audit,version},{replace:true})
    }
    saveDirectoryReconciliations(service,scope,decisions)
    return outcomes
  })
}
