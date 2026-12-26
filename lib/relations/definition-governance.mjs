import { typedReviewId } from '../reviews/review-id.mjs'

// Public and team searches use different identifiers. Never accept candidate IDs from a request.
export function hitId(hit,scope) {
  if (hit.id?.startsWith('business:')) return hit.id
  if (hit.path?.startsWith('personal/')) return 'business:'+JSON.stringify(['personal',hit.path])
  if (hit.path?.startsWith('native/')) return 'business:'+JSON.stringify([hit.workspace_id ?? scope?.workspace_id,hit.path])
  if (hit.type!=='memory' || !hit.id || hit.id.startsWith('source-archive:')) return
  if (hit.layer==='personal') return 'business:'+JSON.stringify(['personal','personal/'+hit.id])
  try {
    const [workspace,record]=JSON.parse(hit.id)
    if (workspace===hit.workspace_id && record) return 'business:'+JSON.stringify([workspace,'native/'+record])
  } catch { /* Not a native memory. */ }
}

// A confirmed difference documents the dispute. Only repair of a source or rejection clears the hold.
export function activeDisputes(maintenance,ids) {
  if (!maintenance || !ids.size) return []
  const db=maintenance.database.db
  const rows=db.prepare(`SELECT payload,status FROM candidates WHERE dataset=?
    AND status IN ('pending','deferred','confirmed') AND json_extract(payload,'$.ai.finding')='conflict'`).all(maintenance.log.dataset)
  const current=[]
  for (const row of rows) {
    const item=JSON.parse(row.payload)
    if (!ids.has(item.from) && !ids.has(item.to)) continue
    const inspection=maintenance.candidateInspection(item)
    if (![item.from,item.to].every((id,i)=>{
      const node=inspection?.nodes.get(id)
      return node?.status==='published' && node.revision===item.revisions[i?'to':'from']
    })) continue
    current.push({...item,status:row.status})
  }
  return current
}

export function governDefinitions(service,input,result) {
  const maintenance=service.database?.relationMaintenance
  if (!maintenance || input.known_at || input.as_of || result.known_at || result.as_of) return
  const ids=new Map(),groups=new Map()
  for (const hit of [...(result.hits ?? []),...(result.evidence?.citations ?? [])]) {
    const id=hitId(hit,result.scope ?? input)
    if (!id || ids.has(id)) continue
    ids.set(id,hit.path ?? hit.id)
    if (!hit.concept_key) continue
    const level=hit.level ?? hit.layer
    const personal=hit.path?.startsWith('personal/') || level==='personal'
    const workspace=personal?'':hit.workspace_id ?? result.scope?.workspace_id ?? input.workspace_id
    const project=level==='project' ? hit.project_id ?? hit.source_project_id ?? result.scope?.project_id ?? input.project_id : ''
    const context=hit.context_id ?? hit.source_context_id
    if (!personal && !workspace || level==='project' && !project) continue
    const key=JSON.stringify([workspace,project,context,level,hit.concept_key])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push({id,workspace,project,context})
  }
  const disputes=activeDisputes(maintenance,ids)
  const blocked=new Set(),reviews=[]
  for (const dispute of disputes) {
    for (const endpoint of [dispute.from,dispute.to]) if (ids.has(endpoint)) blocked.add(ids.get(endpoint))
    if (ids.has(dispute.from) && ids.has(dispute.to) && !dispute.cross)
      reviews.push({review_id:typedReviewId('relation',dispute),status:dispute.status})
  }
  if (blocked.size) return {status:'disputed',blocked:[...blocked],reviews}
  // Bounded work per search. The regular inspection cycle covers remaining pairs.
  if (input.version || input.evidence_mode==='off' || result.evidence) return
  let attempts=0
  for (const group of groups.values()) {
    for (const [i,a] of group.entries()) for (const b of group.slice(i+1)) {
      if (++attempts>4) return
      const state=maintenance.requestDefinitionCheck(a.workspace,a.project,a.context,a.id,b.id)
      if (state==='pending' || state==='leased') return {status:'checking'}
    }
  }
}
