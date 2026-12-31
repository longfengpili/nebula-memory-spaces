import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { TeamGateway } from '../lib/team/team-access-gateway.mjs'
import { configureDirectory, directoryInventory, directorySnapshot, publishDirectory } from '../lib/wiki/project-directory.mjs'

test('团队显式搜证只读当前有权限的目录，撤权后中止', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-team-wiki-'))
  const memory=path.join(root,'memory')
  MemoryDatabase.prepare(memory).close()
  const service=new ProjectMemory(memory)
  const gate=new TeamGateway(memory,service,{NEBULA_ADMIN_TOKEN:'synthetic-admin-secret'})
  const server=createServer((req,res)=>gate.handle(req,res,new URL(req.url,'http://localhost')))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    gate.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve))
    service.database.close(); fs.rmSync(root,{recursive:true,force:true})
  })
  const origin='http://127.0.0.1:'+server.address().port
  const {workspace_id}=service.management.createWorkspace({name:'Team sample'})
  const {project_id}=service.management.createProject({workspace_id,name:'Evidence sample',project_type:'product'})
  const project={workspace_id,project_id}
  async function member(actor,permissions,workspacePermissions,client='data-agent') {
    const activation=gate.access.issueActivation({actor_id:actor,actor_name:actor,client,client_type:client,
      grants:[{layer:'project',...project,permissions},...(workspacePermissions ?
        [{layer:'workspace',workspace_id,permissions:workspacePermissions}] : [])]},origin)
    const {token}=gate.access.activate(activation,origin)
    const credential=gate.access.authenticate(token)
    async function request(route,params={},body) {
      const reply=await fetch(origin+'/api/team/'+route+'?'+new URLSearchParams({layer:'project',...project,...params}),{
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        ...(body ? {method:'POST',body:JSON.stringify(body)} : {})
      })
      return {status:reply.status,body:await reply.json()}
    }
    if (client!=='data-agent') return {request,credential}
    const bound=await request('bindings',{}, {layer:'project',...project,local_project_id:'10000000-0000-4000-8000-000000000001'})
    assert.equal(bound.status,200,JSON.stringify(bound.body))
    return {request,credential,context_id:bound.body.scope.context_id}
  }
  const reader=await member('reader',['read_memory'])
  const author=await member('author',['read_memory','read_source'])
  const globalReader=await member('global-reader',['read_memory','read_source'],['read_memory','read_source'])
  const add=(id,title,body,context_id,extra)=>{
    const item={id,title,concept_key:id,definition:body,scope:'sample',project_id,context_id,
      status:'confirmed',level:'project',confirmed_at:'2026-01-01T00:00:00.000Z',confirmation_ref:'synthetic confirmation',...extra}
    const state=service.native.load(workspace_id)
    service.native.save(workspace_id,{...state,items:[...state.items,item]})
  }
  add('reader-visible','needle rule','Visible needle evidence.',reader.context_id)
  add('other-context','foreign-private','PRIVATE_CONTEXT must not reach the model.',author.context_id)
  const archive=(id,scope,name,sql,title=name)=>{
    const source=path.join(root,name)
    fs.writeFileSync(source,sql)
    service.sourceArchive.save({id,version:'v001',title,scope,files:[{source,name}]})
    return 'source-archive:'+id+':v001'
  }
  const privateSqlText='CREATE TABLE hidden.private_ads_fixture (rate int);\n-- PRIVATE_ARCHIVE'
  const privateSqlId=archive('S000091',{...project,context_id:author.context_id},'private_ads_fixture.sql',privateSqlText,'PRIVATE_ARCHIVE')
  add('private-sql-note','Private field lookup hidden.private_ads_fixture.rate','Private field lookup note.',author.context_id,{archive_id:privateSqlId})
  const ownAds='INSERT INTO fixture.ads_daily (rate) SELECT SUM(d.events) FROM fixture.dws_daily d;'
  const staticTarget=archive('S000092',project,'own-ads.sql',ownAds)
  const staticSource=archive('S000093',{workspace_id},'shared-dws.sql','CREATE TABLE fixture.dws_daily (events INT);')
  archive('S000094',{...project,context_id:reader.context_id},'sibling-private.sql',ownAds.replace('SUM','MAX'))
  const archived='ARCHIVE_ONLY authorized original line.'
  service.importProjectKnowledge({...project,import_key:'archive-fixture',confirm:true,confirmation_ref:'synthetic',
    original:{filename:'archive-fixture.md',base64:Buffer.from(archived).toString('base64'),
      sha256:createHash('sha256').update(archived).digest('hex')},
    notes:[{title:'archive marker',concept_key:'archive-marker',scope:'sample',definition:'archive marker summary.'}]})
  configureDirectory(service,{enabled:true,scopes:[project]})
  const entries=directoryInventory(service,project).map(row=>({...row,topic:'Overview',summary:row.body,quote:row.body}))
  publishDirectory(service,project,directorySnapshot(project,entries),null)

  const jobs=[]
  let revokeOnJudge
  service.inspectionModel={recallEvidence:async job=>{
    jobs.push(job)
    if(job.task==='recall_select') return {status:'ok',reply:{id:job.input.catalog[0].id}}
    if(job.task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    if(revokeOnJudge==='source') gate.access.update(author.credential.id,[{layer:'project',...project,permissions:['read_memory']}])
    if(revokeOnJudge==='credential') gate.access.revoke(author.credential.id)
    const line=job.input.documents[0].paragraphs.at(-1)
    return {status:'ok',reply:{enough:true,answer:line.line,gap:'',cites:[line.ref]}}
  }}
  const policy=await reader.request('policy',{context_id:reader.context_id})
  const search=(actor,query,mode,options={})=>actor.request('search',{context_id:actor.context_id,
    query,...(mode ? {evidence_mode:mode} : {}),...options})
  const nav={context_id:reader.context_id}
  const index=await reader.request('wiki/index',nav)
  assert.equal(index.status,200)
  assert.ok(index.body.topics.length)
  const topic=await reader.request('wiki/topics/'+index.body.topics[0].topic_id,nav)
  assert.equal(topic.status,200)
  assert.ok(topic.body.sources.some(s=>s.id==='native/reader-visible'))
  assert.doesNotMatch(JSON.stringify([index.body,topic.body]),/PRIVATE_CONTEXT|foreign-private/)
  const attached=await search(reader,'needle','off',{include_wiki_index:true})
  assert.equal(attached.body.wiki_index.revision,index.body.revision)
  const projectSearch=await reader.request('search',{query:'needle',include_wiki_index:true,wiki_context_id:reader.context_id})
  assert.equal(projectSearch.body.wiki_index.revision,index.body.revision)
  const wrong=await reader.request('search',{query:'needle',include_wiki_index:true,wiki_context_id:author.context_id})
  assert.equal(wrong.body.wiki_index.unavailable,'unavailable')
  assert.equal(policy.body.result.wiki_evidence_verify,true)
  assert.ok((await search(reader,'needle')).body.hits.length)
  assert.equal((await search(reader,'needle','off')).body.evidence,undefined)
  assert.equal(jobs.length,0)
  assert.equal((await search(reader,'needle','verify',{context_id:author.context_id})).status,403)
  assert.equal(jobs.length,0)
  for (const client of ['api','mcp']) {
    const payload={layer:'project',...project,query:'needle',source_ids:['native/reader-visible']}
    const denied=await member(client+'-denied',['read_memory','read_source'],null,client)
    const before=jobs.length
    assert.equal((await denied.request('wiki/verify',{},payload)).status,403)
    assert.equal(jobs.length,before)
    const accepted=await member(client+'-accepted',['read_memory','read_source','verify_wiki'],null,client)
    const verified=await accepted.request('wiki/verify',{},payload)
    assert.equal(verified.status,200,JSON.stringify(verified.body))
    assert.equal(verified.body.evidence.citations[0].path,'native/reader-visible')
    const receipt_id=verified.body.verification.receipt_id
    assert.ok(receipt_id,JSON.stringify(verified.body.verification))
    assert.equal((await accepted.request('verification-receipts',{...project,receipt_id})).body.status,'verified')
    assert.notEqual((await denied.request('verification-receipts',{...project,receipt_id})).status,200)
    const {claim:answer,citations}= (await accepted.request('verification-receipts',{...project,receipt_id})).body
    const adoption={...project,items:[{receipt_id,claim:answer,memory_id:citations[0].id}]}
    assert.equal((await accepted.request('memory-adoptions/validate',{},adoption)).body.items[0].status,'verified')
    const claim={...payload,proposed_answer:'假设甲',task_id:'isolated',reason:'decision'}
    const inputReport={...project,layer:'project',navigation_ref:verified.body.history_id,
      call_id:'agent_1',positions:[],citation_positions:[1]}
    const sent=await accepted.request('memory-input-reports',{},inputReport)
    assert.equal(sent.status,200,JSON.stringify(sent.body))
    assert.equal(sent.body.scope.project_id,project.project_id)
    assert.notEqual((await denied.request('memory-input-reports',{},inputReport)).status,200)
    const log=await accepted.request('history',{id:verified.body.history_id})
    assert.deepEqual(log.body.result.usage_trace.client_citations,[1])
    assert.equal(log.body.result.evidence,undefined)
    const reviewed=await accepted.request('wiki/verify',{},claim)
    assert.equal(reviewed.body.evidence.status,'sufficient')
    assert.equal(jobs.at(-2).input.proposed_answer,'假设甲')
    const count=jobs.length
    const reuse=await accepted.request('wiki/verify',{},claim)
    assert.equal(reuse.body.evidence.trace.reused,true)
    const saved=await accepted.request('history',{id:reuse.body.history_id})
    assert.equal(saved.body.result.verification_run.reused,true)
    assert.doesNotMatch(JSON.stringify(saved.body),/假设甲|proposed_answer/)
    assert.equal(jobs.length,count)
    await accepted.request('wiki/verify',{},{...claim,proposed_answer:'假设乙'})
    assert.ok(jobs.length>count)
    const label=await accepted.request('wiki/verify',{},{...payload,query:'needle 文件夹写着 1.0.5+，是否限制版本？'})
    assert.equal(label.body.evidence.citations[0].path,'native/reader-visible')
    const beforeVersion=jobs.length
    const limited=await accepted.request('wiki/verify',{},{...payload,query:'只查 1.0.5 的 needle'})
    assert.equal(limited.body.evidence.citations.length,0)
    assert.equal(jobs.length,beforeVersion)
    assert.equal((await accepted.request('wiki/verify',{},{...payload,context_id:reader.context_id})).status,403)
  }
  const direct=await search(reader,'needle','verify',{include_wiki_index:true})
  assert.equal(direct.body.wiki_index.revision,index.body.revision)
  assert.equal(direct.status,200,JSON.stringify(direct.body))
  assert.equal(direct.body.evidence.status,'sufficient')
  assert.match(direct.body.evidence.answer,/Visible needle/)
  assert.ok(direct.body.history_id)
  const noHit=await search(reader,'zz-absent-term','verify',{task_id:'T009'})
  assert.deepEqual(noHit.body.hits,[])
  assert.match(noHit.body.evidence.answer,/Visible needle/)
  const ref=noHit.body.evidence.citations[0].id
  const report={...project,layer:'project',context_id:reader.context_id,navigation_ref:noHit.body.history_id,
    call_id:'citation_only',positions:[],citation_positions:[1]}
  assert.equal((await reader.request('memory-input-reports',{},report)).status,200)
  assert.notEqual((await author.request('memory-input-reports',{},report)).status,200)
  const read=async()=> (await reader.request('history',{id:noHit.body.history_id})).body.result.usage_trace
  assert.equal((await read()).task_match_count,null)
  const key='recall-accepted-receipt:'+JSON.stringify([project.workspace_id,project.project_id,reader.context_id,'T009'])
  service.database.writeRecord('settings','',key,{ids:[ref,'not-visible']})
  assert.equal((await read()).task_match_count,1)
  const historical=await search(reader,'needle','verify',{known_at:'2026-07-01T00:00:00Z'})
  assert.equal(historical.status,200)
  assert.equal(historical.body.evidence.reason,'evidence_unavailable')
  assert.match(historical.body.evidence.gap,/已知时点/)
  const withoutSource=await search(reader,'archive marker','verify')
  assert.ok(withoutSource.body.hits.some(hit=>hit.title==='archive marker'))
  const privateSql=await search(reader,'hidden.private_ads_fixture.rate 的 SQL 血缘','verify')
  assert.doesNotMatch(JSON.stringify(privateSql.body),/PRIVATE_ARCHIVE|private_ads_fixture\.sql/)
  assert.doesNotMatch(JSON.stringify(jobs),/ARCHIVE_ONLY|PRIVATE_CONTEXT|PRIVATE_ARCHIVE/)
  const withSource=await search(author,'archive marker','verify')
  assert.match(withSource.body.evidence.answer,/ARCHIVE_ONLY/)
  const history=await author.request('history',{id:withSource.body.history_id})
  assert.equal(history.body.result.evidence,undefined)
  assert.doesNotMatch(JSON.stringify(history.body),/ARCHIVE_ONLY/)

  const staticQuery='fixture.ads_daily.rate 的 SQL 血缘'
  const beforeStatic=jobs.length
  const projectOnly=await search(author,staticQuery,'verify')
  assert.equal(projectOnly.body.evidence.status,'partial',JSON.stringify(projectOnly.body.evidence))
  assert.doesNotMatch(JSON.stringify(projectOnly.body.evidence),/shared-dws\.sql|sibling-private\.sql/)
  const workspaceGrant=permissions=>[{layer:'project',...project,permissions:['read_memory','read_source']},
    {layer:'workspace',workspace_id,permissions}]
  for (const permission of ['read_memory','read_source']) {
    gate.access.update(globalReader.credential.id,workspaceGrant([permission]))
    const missing=await search(globalReader,staticQuery,'verify')
    assert.equal(missing.body.evidence.status,'partial')
    assert.doesNotMatch(JSON.stringify(missing.body.evidence),/shared-dws\.sql/)
  }
  gate.access.update(globalReader.credential.id,workspaceGrant(['read_memory','read_source']))
  const complete=await search(globalReader,staticQuery,'verify')
  assert.equal(complete.body.evidence.status,'sufficient',JSON.stringify(complete.body.evidence))
  assert.deepEqual(new Set(complete.body.evidence.citations.map(row=>row.source_file.archive_id)),new Set([staticTarget,staticSource]))
  assert.doesNotMatch(JSON.stringify(complete.body.evidence),/sibling-private\.sql/)
  const citation=complete.body.evidence.citations.find(row=>row.source_file.archive_id===staticSource)
  const opened=await globalReader.request('source',{context_id:globalReader.context_id,
    id:citation.source_file.archive_id,archive_file:String(citation.source_file.index)})
  assert.equal(opened.status,200)
  assert.equal(createHash('sha256').update(Buffer.from(opened.body.files[0].base64,'base64')).digest('hex'),citation.source_file.sha256)
  assert.equal(jobs.length,beforeStatic)
  const file=service.sourceArchive.file.bind(service.sourceArchive)
  service.sourceArchive.file=(id,index)=>{
    if (id===staticSource) queueMicrotask(()=>gate.access.update(globalReader.credential.id,workspaceGrant(['read_memory'])))
    return file(id,index)
  }
  const staticRevoked=await search(globalReader,staticQuery,'verify')
  service.sourceArchive.file=file
  assert.equal(staticRevoked.body.evidence.reason,'source_changed')
  assert.deepEqual(staticRevoked.body.evidence.citations,[])
  assert.doesNotMatch(JSON.stringify(staticRevoked.body.evidence),/shared-dws\.sql|sibling-private\.sql/)
  assert.equal((await globalReader.request('source',{context_id:globalReader.context_id,id:staticSource,archive_file:'0'})).status,404)
  assert.equal(jobs.length,beforeStatic)

  revokeOnJudge='source'
  const beforeSource=jobs.length
  const sourceRevoked=await search(author,'Private field lookup hidden.private_ads_fixture.rate','verify')
  assert.equal(sourceRevoked.body.evidence.reason,'source_changed')
  assert.doesNotMatch(JSON.stringify(sourceRevoked.body.evidence),/PRIVATE_ARCHIVE|private_ads_fixture\.sql/)
  assert.ok(!JSON.stringify(sourceRevoked.body.evidence).includes(createHash('sha256').update(privateSqlText).digest('hex')))
  assert.deepEqual(jobs.slice(beforeSource).map(job=>job.task),['recall_judge'])
  gate.access.update(author.credential.id,[{layer:'project',...project,permissions:['read_memory','read_source']}])
  revokeOnJudge='credential'
  const before=jobs.length
  const revoked=await search(author,'archive marker','verify')
  assert.equal(revoked.status,401)
  assert.equal(revoked.body.evidence,undefined)
  assert.deepEqual(jobs.slice(before).map(job=>job.task),['recall_judge'])
  const metadata=service.native.load(project.workspace_id)
  delete metadata.team_contexts[reader.context_id]
  service.native.save(project.workspace_id,metadata)
  assert.equal((await reader.request('memory-input-reports',{},report)).status,403)
  assert.equal((await read()).task_match_count,null)
})
