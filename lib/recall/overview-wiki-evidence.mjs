import {directoryInventory} from '../wiki/project-directory.mjs'
import { recallWikiEvidence, wikiEvidenceEligible } from './wiki-evidence.mjs'

const wikiEvidenceRuns = new Map()

export async function overviewWikiEvidence(service, graphConfig, {id,token,trigger,source_ids,proposed_answer,reason,task_id,identity,initiator}) {
  const history = service.searchHistory
  const row = history.get(id)
  const scope = {...row?.scope,layer:row?.scope?.kind}
  if (typeof token !== 'string' || !row || row.evidence_request !== token || row.client !== 'web' ||
      row.operation !== 'memory-search' || !['project','workspace','personal'].includes(scope.kind)) throw new Error('本次检索已变化，请重新搜索')
  if (row.evidence) return {evidence:row.evidence}
  const args = { workspace_id:scope.workspace_id, project_id:scope.project_id, query:row.query, source_ids,proposed_answer,reason,task_id,initiator, layered:'true',
    include_personal:String(row.options.include_personal), version:row.options.version,
    as_of:row.options.as_of, known_at:row.options.known_at, recent:row.options.recent, updated_after:row.options.updated_after }
  if (!wikiEvidenceEligible(service,args,scope)) return {evidence:null}
  const key = token
  if (!wikiEvidenceRuns.has(key)) {
    let persistFeedback
    const job = recallWikiEvidence(service,args,{scope,hits:row.evidence_hits ?? row.hits},{
      identity,visiblePages:()=>scope.project_id ? [...service.overviewSearchInputs(args).pages.values()] :
        directoryInventory(service,scope).filter(p=>!p.archive).map(p=>({path:p.id})),
      readSource:(row,id)=>!scope.project_id ? {text:row.body} : row.source_request
        ? service.memoryDocument(graphConfig,{id,...row.source_request})
        : service.catalogSource(graphConfig,id),
      onFeedback:write=>{persistFeedback=write}
    }).then(({evidence})=>{
      if (!history.saveEvidence(id,token,evidence,trigger)) throw new Error('本次检索已变化，请重新搜索')
      persistFeedback?.()
      return {evidence}
    }).finally(()=>wikiEvidenceRuns.delete(key))
    wikiEvidenceRuns.set(key,job)
  }
  return wikiEvidenceRuns.get(key)
}
