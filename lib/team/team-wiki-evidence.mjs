import { projectRecallIntent } from '../recall/project-recall.mjs'
import { recallWikiEvidence, wikiEvidenceEligible } from '../recall/wiki-evidence.mjs'
import { memorySnapshot } from '../reviews/memory-revisions.mjs'
import { allowsTeamAccess } from './team-access.mjs'
import { fail, teamRead, teamRows } from './team-catalog.mjs'

export function canVerifyTeamEvidence(principal,scope) {
  return principal.client_type==='data-agent' && scope.layer==='project' && Boolean(scope.context_id) &&
    allowsTeamAccess(principal,'read_memory',scope)
}

export async function verifyTeamEvidence({service,scope,input,principal,refreshPrincipal}) {
  const {workspace_id,project_id,context_id}=scope
  const bindingId=principal.owner_binding_id ?? principal.id
  const currentPrincipal=()=>{
    const active=refreshPrincipal ? refreshPrincipal() : principal
    if (!active || active.id!==principal.id) fail(401,'凭据已失效')
    if (!canVerifyTeamEvidence(active,scope)) fail(403,'Wiki 核对需要项目读取授权和当前目录绑定')
    const binding=service.native.metadata(workspace_id).team_contexts?.[context_id]
    if (binding?.grant_id!==bindingId || binding.project_id!==project_id) fail(403,'当前授权与项目绑定不一致')
    return active
  }
  const search=(query,filters={})=>teamRead(service,currentPrincipal(),'search',{...input,...filters,q:query,query},scope)
  const query=input.q ?? input.query
  const result=search(query)
  const args={...input,query,layered:'false'}
  if (projectRecallIntent(args).known_at || !wikiEvidenceEligible(service,args,scope)) return result

  // 原文授权独立于普通记忆授权。先校验归档归属，再把该条放入模型候选。
  const archiveVisible=(active,archiveId)=>{
    if (!allowsTeamAccess(active,'read_source',scope)) return false
    try {
      const origin=service.sourceArchive.manifest(archiveId).scope
      return origin?.workspace_id===workspace_id && origin.project_id===project_id &&
        (!origin.context_id || origin.context_id===context_id)
    } catch { return false }
  }
  const reads=new Map()
  const rows=()=>{
    const active=currentPrincipal()
    const visible=teamRows(service,active,scope,['memory']).flatMap(row=>{
      if (!row.record_id) return []
      const snapshot=memorySnapshot({...row,body:row.text})
      if (snapshot.archive_id && !archiveVisible(active,snapshot.archive_id)) return []
      const page=service.native.databasePage({record:row.record,title:row.title,body:row.text,updated_at:row.updated_at})
      return [{row,snapshot,page:service.annotatedBusinessPage(scope,page)}]
    })
    for (const [id,archiveId] of reads) {
      const entry=visible.find(item=>item.page.path===id)
      if (!entry || entry.snapshot.archive_id!==archiveId) throw Error('source_changed')
    }
    return visible
  }
  const evidenceHits=hits=>{
    const visible=new Map(rows().map(item=>[item.row.id,item.page.path]))
    return hits.flatMap(hit=>visible.has(hit.id)?[{path:visible.get(hit.id)}]:[])
  }
  const response=await recallWikiEvidence(service,args,{...result,evidence_hits:evidenceHits(result.hits)},{
    visiblePages:()=>rows().map(item=>item.page),
    searchFallback:(terms,filters)=>({hits:evidenceHits(search(terms,filters).hits)}),
    readSource:page=>{
      const entry=rows().find(item=>item.page.path===page.id)
      if (!entry) throw Error('source_changed')
      const document=entry.snapshot.archive_id
        ? teamRead(service,currentPrincipal(),'source',{id:entry.row.id},scope)
        : {text:entry.snapshot.body}
      reads.set(page.id,entry.snapshot.archive_id)
      return document
    },
    allowArchivedLineage:false,
  })
  currentPrincipal()
  return {...result,evidence:response.evidence}
}
