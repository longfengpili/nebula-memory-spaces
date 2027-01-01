import {wikiNavigation,withWikiIndex,withVerificationAdvice} from '../wiki/navigation.mjs'
import { createHash } from 'node:crypto'
import {readReviewResource} from '../reviews/review-resources.mjs'
import {resolveMemoryRoute,applyPathArguments} from '../memory-http-routes.mjs'
import { allowsTeamAccess } from './team-access.mjs'
import { fail, teamRead, teamRows, teamScope } from './team-catalog.mjs'
import { captureCandidate, comparePersonalCapture } from '../delivery/capture-comparison.mjs'
import { submitPrivateReview } from './team-personal-review.mjs'
import { recordTeamEvent } from './team-provenance.mjs'
import { readReportTemplate } from './team-report-template.mjs'
import { teamDelivery } from './team-delivery.mjs'
import { storeTeamSearch,readTeamSearch,reportTeamInput,recordTeamNavigation } from './team-search-history.mjs'
import { handleTeamInspection } from './team-inspection.mjs'
import {validateTask} from '../delivery/adoption-gate.mjs'
import {readProof,checkAdoption} from '../wiki/verification-ledger.mjs'
import { activeEvidenceReader,permittedArchive,canVerifyTeamEvidence, readTeamWikiArchive, verifyTeamEvidence } from './team-wiki-evidence.mjs'

const deliveryRoutes=new Map([
  ['POST bindings',['bind',['read_memory','write_memory','read_receipt','read_profile','read_source']]],
  ['GET policy',['policy',['read_memory','write_memory','read_receipt','read_profile','read_source']]],
  ['GET receipts',['receipt',['read_receipt','write_memory']]],
  ['GET capture-check',['lookup',['read_memory']]],
  ['POST comparisons',['compare',['read_memory','write_memory']]],
  ['POST deliveries',['deliver',['read_memory','write_memory']]]
])

function check(principal,permission,scope) {
  if(!allowsTeamAccess(principal,permission,scope)) fail(403,'该范围没有所需权限')
}

function writeProfile(service,principal,input,scope) {
  check(principal,'write_profile',scope)
  if(input.source_type && input.source_type!=='text') fail(400,'仅支持文本画像')
  if(input.profile_id) {
    check(principal,'read_profile',scope)
    const row=teamRows(service,principal,scope,['profile']).find(row=>row.id===input.profile_id)
    if(!row) fail(404,'找不到画像')
    const result=service.updateAuthoredProfile({profile_id:input.profile_id,expected_revision:input.expected_revision,
      title:input.title,text:input.text,enabled:input.enabled})
    recordTeamEvent(service.database,principal,result.id,result.revision===row.revision?'reused':'revised',result.revision)
    return {...result,scope,stored:result.revision!==row.revision}
  }
  const result=service.createAuthoredProfile({...scope,title:input.title,text:input.text,enabled:input.enabled,
    tags:input.tags,importance:input.importance})
  recordTeamEvent(service.database,principal,result.id,'created',result.revision)
  return {...result,scope,stored:true}
}

function writeMemory(service,principal,input,scope) {
  check(principal,'write_memory',scope)
  const title=input.title??input.concept_key??input.text?.slice(0,80)
  const text=input.text
  if(typeof text!=='string' || !text.trim() || Buffer.byteLength(text)>65536 || typeof title!=='string' || !title.trim() || title.length>160) fail(400,'记忆标题或正文无效')
  const digest=createHash('sha256').update(JSON.stringify([title,text,input.concept_key??null,input.applicability??null])).digest('hex')
  const readable=allowsTeamAccess(principal,'read_memory',scope)
  const ack={status:'submitted',scope}
  const concept_key=input.concept_key??('team-'+digest.slice(0,24))
  if(scope.layer==='personal') {
    const blind=!readable
    // 只写接入的比对在服务端完成，匹配内容仅提供给管理员审核。
    const rows=teamRows(service,principal,scope,['memory'],false,'write_memory')
    const comparison=comparePersonalCapture({native:{personalPages:()=>[]},personalKnowledge:()=>rows.map(row=>({
      id:row.id,title:row.title,concept_key:row.concept_key,scope:'个人知识',definition:row.text,updated_at:row.updated_at
    }))},captureCandidate({title,text},'personal'))
    if(comparison.status==='reuse') {
      recordTeamEvent(service.database,principal,comparison.target_id,'reused')
      if(blind) return ack
      return {id:comparison.target_id,status:'reused',stored:false,scope,comparison}
    }
    if(blind && comparison.status==='confirmation_pending') {
      submitPrivateReview(service.database,principal,title,text,comparison)
      return ack
    }
    if(!blind && (comparison.status==='confirmation_pending' || input.confirm_comparison!==undefined) &&
       input.confirm_comparison!==comparison.fingerprint) return {status:'confirmation_pending',stored:false,scope,comparison}
    const result=service.sourceArchive.savePersonalKnowledge({title,text})
    recordTeamEvent(service.database,principal,result.id,'created')
    if(blind) return ack
    return {...result,scope,status:'published',stored:true,comparison}
  }
  if(scope.layer==='workspace') {
    const bytes=Buffer.from(text)
    // 同一授权范围内按内容复用现有候选，保留首次提交者。
    const previous=service.database.db.prepare("SELECT entry_id,status FROM memory_entries WHERE workspace_id=? AND owner_level='workspace' AND json_extract(attributes,'$.record.task_id')=?").get(scope.workspace_id,'workspace-import-'+digest)
    if(previous) {
      recordTeamEvent(service.database,principal,previous.entry_id,'reused')
      return readable?{id:previous.entry_id,scope,stored:false,status:previous.status}:ack
    }
    const result=service.importWorkspaceCandidate({...scope,import_key:digest,concept_key,title,scope:input.applicability??'当前空间',
      definition:text,proposer:principal.actor_name,target_scope:'all_projects',
      original:{filename:'knowledge.md',base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')}})
    const id=JSON.stringify([scope.workspace_id,result.id])
    recordTeamEvent(service.database,principal,id,'created')
    return readable?{id,status:result.status,scope,stored:true}:ack
  }
  service.projectProfileScope(scope)
  // 未指定业务目录的 MCP 提交使用此凭据自己的审核上下文。
  const bindingId=principal.owner_binding_id ?? principal.id
  const nativeScope=scope.context_id?scope:teamDelivery({service,scope,grantId:bindingId,operation:'bind',
    input:{local_project_id:'00000000-0000-4000-8000-000000000001'}}).scope
  const state=service.native.metadata(scope.workspace_id)
  const registration=state.team_contexts?.[nativeScope.context_id]
  if(registration?.grant_id!==bindingId || registration?.project_id!==scope.project_id) fail(403,'该凭据未绑定此上下文')
  if(!service.native.captureAuthorization(state,nativeScope).enabled) fail(403,'项目尚未启用收录')
  const projects=[...service.projects(scope.workspace_id).filter(project=>project.connection==='data-agent'),...Object.values(state.team_contexts??{})]
  const normalize=value=>value.normalize('NFKC').replace(/\s+/gu,' ').trim()
  const matching=teamRows(service,principal,{...scope,context_id:undefined},['memory'],false,'write_memory')
    .filter(row=>row.concept_key===concept_key)
  const equivalent=row=>normalize(row.text)===normalize(text) &&
    normalize(row.record.scope??'')===normalize(input.applicability??'当前项目') &&
    !row.record.versions?.length && !row.record.validity && !Object.keys(row.attributes.retrieval_annotations??{}).length
  if(matching.length && matching.every(equivalent)) {
    recordTeamEvent(service.database,principal,matching[0].id,'reused')
    return readable?{id:matching[0].id,scope,status:'reused',stored:false}:ack
  }
  const before=service.database.db.prepare("SELECT entry_id FROM memory_entries WHERE owner_level='project' AND workspace_id=? AND project_id=? AND context_id IS ? AND json_extract(attributes,'$.record.submission_source')='mcp' AND json_extract(attributes,'$.record.concept_key')=? AND body=?")
    .all(scope.workspace_id,scope.project_id,nativeScope.context_id,concept_key,text.trim())
  const row=service.native.run('submit-note',nativeScope,{title,text,concept_key,applicability:input.applicability??'当前项目'},projects)
  const id=JSON.stringify([scope.workspace_id,row.id]), stored=!before.some(item=>item.entry_id===id)
  recordTeamEvent(service.database,principal,id,stored?'created':'reused')
  return readable?{id,scope,stored,status:row.status}:ack
}

function visibleWiki(service,principal,scope,input) {
  if (scope.context_id && !principal.isAdmin) {
    const binding=service.native.metadata(scope.workspace_id).team_contexts?.[scope.context_id]
    if (binding?.grant_id!==(principal.owner_binding_id ?? principal.id) || binding.project_id!==scope.project_id) fail(403,'目录绑定不匹配')
  }
  const rows=teamRows(service,principal,scope,['memory'],[true,'true'].includes(input.layered))
  return new Set(rows.map(row=>row.record_id ? (row.layer==='personal'?'personal/':'native/')+row.record_id : row.id))
}

export function runTeamOperation({service,principal,method,route,input={}}) {
  if(!service?.database) fail(503,'需要原生 SQLite 记忆库')
  if(!input || typeof input!=='object' || Array.isArray(input)) fail(400,'需要对象参数')
  if(method==='POST' && route==='memory-input-reports')return reportTeamInput(service,principal,input)
  if (route==='reviews' || route.startsWith('reviews/')) {
    if (method!=='GET' || !(principal?.isAdmin===true || principal?.reviewReader===true)) fail(403,'仅管理员可查看审核记录')
    const match=resolveMemoryRoute('/api/'+route,method)
    if (!match?.operation) fail(404,'找不到审核入口')
    return readReviewResource(service,match.operation,applyPathArguments(input,match.pathArgs))
  }
  const scope=teamScope(input)
  if (method==='GET' && route==='verification-receipts' || method==='POST' && route==='memory-adoptions/validate') {
    activeEvidenceReader(service,scope,principal)()
    const visible=visibleWiki(service,principal,scope,{layered:true})
    const allowed=(id,file)=>{
      if(file || id.startsWith('source-archive:') && !visible.has(id)){
        try {
          const archive=file?.archive_id??id
          if(!permittedArchive(principal,scope,service.sourceArchive.manifest(archive).scope)) return false
          if(archive===id) return true
        } catch { return false }
      }
      return id.startsWith('business:') ? visible.has(JSON.parse(id.slice(9))[1]) : Boolean(file)||visible.has(id)
    }
    const actor='team:'+principal.id
    if(method==='POST' && input.used) {
      if(!Array.isArray(input.used)||input.used.some(id=>typeof id!=='string'||!allowed(id))) fail(403,'采用来源不可见')
      return validateTask(service,scope,actor,input,allowed)
    }
    return method==='GET'?readProof(service,input,actor,allowed):{items:checkAdoption(service,input,actor,allowed)}
  }
  if (method==='GET' && (route==='wiki/index' || /^wiki\/topics\/[a-f0-9]{64}$/.test(route))) {
    const topic_id=route==='wiki/index' ? undefined : route.split('/')[2]
    return {...wikiNavigation(service,{...input,topic_id},visibleWiki(service,principal,scope,input)),scope}
  }
  if(method==='GET' && ['search','profiles','stats','detail','source','graph','revisions'].includes(route)) {
    const load = () => {
      const result=teamRead(service,principal,route,input,scope)
      if (route!=='search') return result
      // 团队项目四路可跨目录，附带目录仍按发起绑定过滤。
      const nav=input.wiki_context_id && scope.project_id && !scope.context_id
        ? {...input,context_id:input.wiki_context_id} : input
      return withWikiIndex(service,nav,result,()=>visibleWiki(service,principal,teamScope(nav),nav),'team:'+principal.id)
    }
    return ['profiles','detail','revisions'].includes(route) ? service.database.transaction(load,{readOnly:true}) : load()
  }
  if((method==='POST' || method==='PATCH' && route==='profiles') && ['profiles','memories'].includes(route)) {
    if(scope.layer==='global') fail(400,'写入需要明确指定层级')
    return service.database.transaction(()=>route==='profiles'?writeProfile(service,principal,input,scope):writeMemory(service,principal,input,scope))
  }
  fail(404,'找不到入口')
}

async function body(req) {
  const chunks=[]
  let size=0
  for await(const chunk of req) {
    size+=chunk.length
    if(size>(req.url?.split('?')[0]==='/api/team/deliveries'?12:1)*1024*1024) fail(413,'请求正文过大')
    chunks.push(chunk)
  }
  const input=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(!input || typeof input!=='object' || Array.isArray(input)) fail(400,'需要对象参数')
  return input
}

export async function handleTeamOperation({req,res,url,principal,service,refreshPrincipal}) {
  if(await handleTeamInspection({req,res,url,principal,service,refreshPrincipal})) return true
  const route=url.pathname.slice('/api/team/'.length)
  let status=200,value
  try {
    const input=req.method==='GET'?Object.fromEntries(url.searchParams):await body(req)
    if(refreshPrincipal) principal=refreshPrincipal()
    if(!principal) fail(401,'凭据已失效')
    const saveSearch=result=>{
      // 只保留核验元数据，成员回放不会取得原文、待证结论或模型答案。
      const {evidence,...snapshot}=result
      const trace=evidence?.trace
      if (trace) snapshot.verification_run={status:evidence.status,reason:trace.reason,
        initiator:trace.initiator,reused:Boolean(trace.reused),model_calls:trace.model_calls,
        citation_count:evidence.citations?.length??0,read_count:trace.reused?0:trace.reads?.length,
        model_document_count:trace.reused?0:trace.model_document_numbers?.length,
        elapsed_ms:trace.elapsed_ms,model_steps:trace.model_steps}
      const history_id=service.database.transaction(()=>storeTeamSearch(service.database.db,principal,input.q??input.query,snapshot,
        {task_id:input.task_id,citations:evidence?.citations}))
      return {...result,history_id}
    }
    const delivery=deliveryRoutes.get(req.method+' '+route)
    if(delivery) {
      const [operation,permissions]=delivery,scope=teamScope(input)
      if(scope.layer!=='project') fail(403,'此操作需要项目授权')
      const allowed=permissions.map(permission=>allowsTeamAccess(principal,permission,scope))
      if(!(operation==='policy'||operation==='bind'||operation==='receipt'?allowed.some(Boolean):allowed.every(Boolean))) fail(403,'该范围没有所需权限')
      value=await teamDelivery({service,scope,principal,grantId:principal.owner_binding_id ?? principal.id,operation,input})
      if(operation==='policy' && !allowsTeamAccess(principal,'write_memory',scope)) value={...value,result:{...value.result,enabled:false}}
      if(operation==='policy' && canVerifyTeamEvidence(principal,scope)) value.result.wiki_evidence_verify=true
    } else if(req.method==='POST' && route==='wiki/verify') {
      const checked=await verifyTeamEvidence({service,scope:teamScope(input),input,principal,refreshPrincipal})
      value=saveSearch(withVerificationAdvice(service,{...input,evidence_mode:'verify'},checked,'team:'+principal.id))
    } else if(req.method==='GET' && route==='report-template') {
      value=readReportTemplate({service,principal,refreshPrincipal,scope:teamScope(input),input})
    } else if(req.method==='GET' && route==='history') {
      value=readTeamSearch(service,principal,input.id,{trace:true})
    } else if (req.method==='GET' && route==='source' && input.archive_file!==undefined) {
      value=readTeamWikiArchive({service,scope:teamScope(input),input,principal,refreshPrincipal})
    } else {
      value=req.method==='GET' && route==='search' && input.evidence_mode==='verify'
        ? await verifyTeamEvidence({service,scope:teamScope(input),input,principal,refreshPrincipal})
        : runTeamOperation({service,principal,method:req.method,route,input})
      if (req.method==='GET' && route==='search' && input.evidence_mode==='verify') {
        const active=refreshPrincipal ? refreshPrincipal() : principal
        if (!active || active.id!==principal.id) fail(401,'凭据已失效')
        value=withWikiIndex(service,input,value,()=>visibleWiki(service,active,teamScope(input),input),'team:'+principal.id)
      }
      if (req.method==='GET' && input.navigation_ref && !value.unavailable) {
        const action=route.startsWith('wiki/topics/')?'topic':route==='wiki/index'?'index':
          ['detail','source'].includes(route)?'source':null
        if (action) try {recordTeamNavigation(service,principal,input.navigation_ref,action,
          value.sources?.length ?? value.topics?.length ?? 1,{scope:teamScope(input),task_id:input.task_id})}
        catch {console.warn('团队导航事件未保存')}
      }
      if(req.method==='GET' && route==='search'){
        value=saveSearch(value)
      }
    }
  } catch(error) {
    const code=error.status??error.statusCode
    status=[400,401,403,404,409,413,503].includes(code)?code:400
    value={error:error.status===status?error.message:'请求未完成，请核对参数与收录状态'}
  }
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
  res.end(JSON.stringify(value))
  return true
}
