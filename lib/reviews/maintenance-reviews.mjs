import { directoryKey, directoryScopeOf, directoryState, parseDirectoryScope } from '../wiki/project-directory.mjs'
import { visibleTopicReviews } from '../wiki/directory-topic-review.mjs'
import { topicReviewRecords } from '../wiki/topic-review-records.mjs'
import { reviewDirectoryFinding } from '../wiki/directory-inspection.mjs'
import { decideEnhancement } from '../recall/description-queue.mjs'

export const maintenanceReviewTypes = ['wiki','description']

const wikiStates = {pending:'pending',accepted:'confirmed',rejected:'rejected',stale:'superseded',applied:'confirmed'}
const descriptionStates = {review:'pending',accepted:'confirmed',rejected:'rejected',stale:'superseded'}
const iso = time=>time == null ? undefined : new Date(time).toISOString()

function wikiReviews(service,scope,filter) {
  if (!topicReviewRecords(service,directoryKey(scope)).length) return []
  return visibleTopicReviews(service,scope,directoryState(service,scope))
    .filter(row=>wikiStates[row.status] && row.status!=='applied' &&
      (!filter.id || filter.id===row.id) && (!filter.status || filter.status===wikiStates[row.status]) &&
      (!filter.context_id || filter.context_id===row.context_id))
    .map(row=>({...row,...scope,title:row.sources[0]?.title ?? row.from ?? row.to,
      review_state:wikiStates[row.status],created_at:iso(row.at),review_decided_at:iso(row.decided_at)}))
}

function descriptionReviews(service,filter) {
  const rows=service.database.db.prepare(`SELECT j.id AS source_id,j.revision,j.scope,j.state,j.review,j.reviewer,j.updated,s.title,
      m.context_id AS source_context_id
    FROM description_jobs j LEFT JOIN descriptor_sources s USING(id)
    LEFT JOIN memory_entries m ON json_type(j.scope,'$.context_id') IS NULL
      AND j.id GLOB 'business:*' AND m.entry_id=substr(j.id,length('business:')+1)
      AND m.workspace_id=json_extract(j.scope,'$.workspace_id') AND m.project_id=json_extract(j.scope,'$.project_id')
      AND m.updated_at IS json_extract(j.scope,'$.stamp')
    WHERE j.review IS NOT NULL AND j.state IN ('review','accepted','rejected','stale')
      AND (? IS NULL OR CAST(j.revision AS TEXT)=?) ORDER BY j.updated,j.revision`).all(filter.id ?? null,filter.id ?? null)
  return rows.flatMap(row=>{
    const scope=JSON.parse(row.scope)
    if (scope.kind==='memory' && !Object.hasOwn(scope,'context_id') && row.source_context_id!=null) {
      scope.context_id=row.source_context_id
    }
    const review_state=descriptionStates[row.state]
    for (const key of ['workspace_id','project_id','context_id']) {
      if (filter[key] && filter[key]!==scope[key]) return []
    }
    if (filter.status && filter.status!==review_state) return []
    return [{...scope,id:String(row.revision),source_id:row.source_id,title:row.title ?? row.source_id,
      review_state,description_review:JSON.parse(row.review),reviewer:row.reviewer ? JSON.parse(row.reviewer).actor_name : undefined,
      created_at:iso(row.updated),review_decided_at:review_state==='pending' ? undefined : iso(row.updated)}]
  })
}

export function maintenanceReviews(service,type,filter) {
  if (!service.database) return []
  if (type==='description') return descriptionReviews(service,filter)
  const scope=directoryScopeOf(filter)
  if (filter.id) return wikiReviews(service,parseDirectoryScope(scope),filter)
  const rows=filter.workspace_id ? [] : wikiReviews(service,{},filter)
  for (const space of service.workspaces()) {
    if (space.storage!=='native' || filter.workspace_id && filter.workspace_id!==space.workspace_id) continue
    const {workspace_id}=space
    if (!filter.project_id) rows.push(...wikiReviews(service,{workspace_id},filter))
    for (const {project_id} of service.management.projects(workspace_id).items) {
      if (!filter.project_id || filter.project_id===project_id) rows.push(...wikiReviews(service,{workspace_id,project_id},filter))
    }
  }
  return rows
}

export function decideMaintenanceReview(service,type,item,input,actor) {
  if (type==='description') return decideEnhancement(service,{revision:Number(item.id),approve:input.decision==='accept'},actor)
  const result=reviewDirectoryFinding(service,directoryScopeOf(item),{
    review_id:item.id,decision:input.decision,target_topic:input.target_topic
  })
  return result ?? {status:input.decision==='accept'?'accepted':'rejected'}
}
