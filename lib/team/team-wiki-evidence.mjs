import {checkInitiator} from '../wiki/verification-request.mjs'
import {directorySettings} from '../wiki/project-directory.mjs'
import { projectRecallIntent } from '../recall/project-recall.mjs'
import { recallWikiEvidence, wikiEvidenceEligible } from '../recall/wiki-evidence.mjs'
import { memorySnapshot } from '../reviews/memory-revisions.mjs'
import { archivedSqlFiles } from '../wiki/evidence-passages.mjs'
import { allowsTeamAccess } from './team-access.mjs'
import { fail, teamRead, teamRows } from './team-catalog.mjs'

export function canVerifyTeamEvidence(principal,scope) {
  return principal.client_type==='data-agent' && scope.layer==='project' && Boolean(scope.context_id) &&
    allowsTeamAccess(principal,'read_memory',scope)
}

export function activeEvidenceReader(service,scope,principal,refreshPrincipal) {
  const bindingId=principal.owner_binding_id ?? principal.id
  return ()=>{
    const active=refreshPrincipal ? refreshPrincipal() : principal
    if (!active || active.id!==principal.id) fail(401,'凭据已失效')
    if (['api','mcp'].includes(active.client_type) && ['personal','workspace','project'].includes(scope.layer) && !scope.context_id &&
        allowsTeamAccess(active,'verify_wiki',scope) && allowsTeamAccess(active,'read_memory',scope) &&
        allowsTeamAccess(active,'read_source',scope)) return active
    if (!canVerifyTeamEvidence(active,scope)) fail(403,'Wiki 核对需要项目读取授权和当前目录绑定')
    const binding=service.native.metadata(scope.workspace_id).team_contexts?.[scope.context_id]
    if (binding?.grant_id!==bindingId || binding.project_id!==scope.project_id) fail(403,'当前授权与项目绑定不一致')
    return active
  }
}

export function permittedArchive(active,scope,origin) {
  if (origin?.workspace_id!==scope.workspace_id) return false
  if (origin.project_id) return origin.project_id===scope.project_id && (!origin.context_id || origin.context_id===scope.context_id) &&
    allowsTeamAccess(active,'read_source',scope)
  const workspace={layer:'workspace',workspace_id:scope.workspace_id}
  return !origin.context_id && allowsTeamAccess(active,'read_memory',workspace) && allowsTeamAccess(active,'read_source',workspace)
}

export function readTeamWikiArchive({service,scope,input,principal,refreshPrincipal}) {
  const currentPrincipal=activeEvidenceReader(service,scope,principal,refreshPrincipal)
  const initial=currentPrincipal()
  const id=input.id
  let manifest
  try { manifest=service.sourceArchive.manifest(id) } catch { fail(404,'找不到归档原件') }
  if (!permittedArchive(initial,scope,manifest.scope)) fail(404,'找不到归档原件')
  let file,bytes
  try {
    file=service.sourceArchive.file(id,input.archive_file)
    if (!/\.sql$/i.test(file.name) || file.size>512*1024) fail(404,'找不到归档原件')
    bytes=fs.readFileSync(file.path)
  } catch { fail(404,'找不到归档原件') }
  if (createHash('sha256').update(bytes).digest('hex')!==file.sha256) fail(409,'原件哈希已变化')
  if (!permittedArchive(currentPrincipal(),scope,manifest.scope)) fail(404,'找不到归档原件')
  const name=file.name.split(/[/\\]/).at(-1)
  return {scope,id,files:[{index:file.index,name,sha256:file.sha256,base64:bytes.toString('base64')}]}
}

export async function verifyTeamEvidence({service,scope,input,principal,refreshPrincipal}) {
  const {workspace_id,project_id,context_id}=scope
  const currentPrincipal=activeEvidenceReader(service,scope,principal,refreshPrincipal)
  checkInitiator(input,currentPrincipal().client_type,directorySettings(service).navigation)
  const search=(query,filters={})=>teamRead(service,currentPrincipal(),'search',{...input,...filters,q:query,query},scope)
  const query=input.q ?? input.query
  if (typeof query!=='string' || !query.trim() || query.length>2000) fail(400,'核验问题无效')
  const result=search(query)
  const args={...input,query:result.query_analysis?.effective_query??query,layered:'false'}
  if (projectRecallIntent(args).known_at) {
    currentPrincipal()
    return {...result,evidence:{status:'incomplete',reason:'evidence_unavailable',answer:'',citations:[],
      gap:'团队核对暂不支持指定已知时点的原文快照'}}
  }
  if (!wikiEvidenceEligible(service,args,scope)) return result

  // 原文授权独立于普通记忆授权。先校验归档归属，再把该条放入模型候选。
  const archiveVisible=(active,archiveId)=>{
    if (!allowsTeamAccess(active,'read_source',scope)) return false
    try {
      const origin=service.sourceArchive.manifest(archiveId).scope
      return origin?.workspace_id===workspace_id && origin.project_id===project_id &&
        (!origin.context_id || origin.context_id===context_id)
    } catch { return false }
  }
  const checkedArchives=new Set()
  const reads=new Map()
  const rows=()=>{
    const active=currentPrincipal()
    const visible=teamRows(service,active,scope,['memory']).flatMap(row=>{
      if (!row.record_id && scope.layer==='personal' && row.id.startsWith('source-archive:'))
        return [{row,snapshot:{body:row.text},page:{path:row.id,level:'personal'}}]
      if (!row.record_id) return []
      if (scope.layer==='personal') return [{row,snapshot:{body:row.text},page:{path:'personal/'+row.record_id,level:'personal'}}]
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
    return hits.flatMap(hit=>visible.has(hit.id)?[{path:visible.get(hit.id),match_quality:hit.match_quality,exact:hit.exact}]:[])
  }
  const response=await recallWikiEvidence(service,args,{...result,evidence_hits:evidenceHits(result.hits)},{
    identity:principal.id,visiblePages:()=>rows().map(item=>item.page),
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
    readArchivedSql:()=>{
      const authorize=(id,origin)=>{
        const allowed=permittedArchive(currentPrincipal(),scope,origin)
        if (allowed) checkedArchives.add(id)
        return allowed
      }
      const {files,complete}=archivedSqlFiles(service,scope,{layered:true,authorize})
      return {complete,files:files.map(file=>({...file,source_file:{...file.source_file,
        name:file.source_file.name.split(/[/\\]/).at(-1)}}))}
    },
  })
  let evidence=response.evidence
  try {
    const active=currentPrincipal()
    if (reads.size) rows()
    for (const id of checkedArchives) {
      let origin
      try { origin=service.sourceArchive.manifest(id).scope } catch { throw Error('source_changed') }
      if (!permittedArchive(active,scope,origin)) throw Error('source_changed')
    }
  } catch (error) {
    if (error.message!=='source_changed') throw error
    evidence={...evidence,reason:'source_changed'}
  }
  if (evidence?.reason==='source_changed') {
    const {model_calls,elapsed_ms}=evidence.trace ?? {}
    evidence={status:'incomplete',reason:'source_changed',answer:'',citations:[],gap:'原文或授权已变化，需重新核对',
      trace:{queries:[query],reads:[],decisions:[],model_calls,elapsed_ms}}
  }
  if (evidence?.sql_lineage || evidence?.candidates?.length) {
    const sourceRequest=row=>row.source_file ? {...row,source_request:{...scope,id:row.source_file.archive_id,
      archive_file:String(row.source_file.index)}} : row
    evidence={...evidence,citations:evidence.citations.map(sourceRequest),
      ...(evidence.candidates ? {candidates:evidence.candidates.map(sourceRequest)} : {})}
  }
  return {...result,evidence}
}
import fs from 'node:fs'
import {createHash} from 'node:crypto'
