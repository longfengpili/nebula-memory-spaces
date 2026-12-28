import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {reviewQueue,reviewDetail,reviewDecision} from '../lib/reviews/review-resources.mjs'
import {teamToolOperation} from '../lib/team/team-mcp.mjs'
import {runTeamOperation} from '../lib/team/team-operations.mjs'
import {verificationAdvice} from '../lib/wiki/verification.mjs'
import {withVerificationAdvice} from '../lib/wiki/navigation.mjs'
import {recordAcceptedMemoryUsage} from '../lib/recall/recall-scoring.mjs'

const owner={isAdmin:true,actor_name:'本人'}
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-definitions-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>{service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const db=service.database,maintenance=db.relationMaintenance
  const hits=['aa','bb'].map(id=>({id,path:'personal/'+id,layer:'personal',type:'memory',concept_key:'dau',match_quality:3}))
  function put(id,body,scope='当日用户'){
    db.putMemory({id,workspace_id:null,owner_level:'personal',entry_type:'memory',status:'published',
      title:'DAU '+id,body,concept_key:'dau',scope,updated_at:new Date().toISOString()})
  }
  put('aa','DAU = 当日登录人数')
  put('bb','DAU = 当日付费人数')
  const search=(args={},items=hits)=>withVerificationAdvice(service,{query:'DAU',...args},{hits:items}).verification
  return {db,service,maintenance,hits,put,search}
}

for(const decision of ['confirm','reject','defer']) test('口径冲突复用巡检和审核 · '+decision,t=>{
  const {db,service,maintenance:m,hits,put,search}=fixture(t)
  assert.equal(search().level,'none')
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  assert.equal(search({known_at:'2020-01-01'}).reason,'historical')
  assert.equal(search().reason,'checking')
  assert.equal(search({},[...hits].reverse()).reason,'checking')
  assert.equal(db.db.prepare('SELECT count(*) n FROM relation_ai_jobs').get().n,1)
  const job=m.claimAiInstance(Date.now(),service.profileRecommendations,['discover_existing'],null,{personal:true})
  assert.ok(job)
  const payload={id:job.id,lease:job.lease,result:{action:'add',type:'difference',finding:'conflict',reason:'同范围下分母相互矛盾',
    quotes:{from:job.endpoints[0].body,to:job.endpoints[1].body}}}
  m.finishAiInstance(payload,Date.now(),service.profileRecommendations)
  const item=reviewQueue(service,{kind:'relation'},true).items[0]
  const detail=reviewDetail(service,{review_id:item.review_id},true)
  assert.equal(detail.ai.finding,'conflict')
  assert.equal(search().governance.reviews[0].review_id,item.review_id)
  const principal={id:'reader',client_type:'mcp',grants:[{layer:'personal',permissions:['read_memory']}]}
  const operation=teamToolOperation('search_memories',{scope:'personal',query:'DAU'})
  const read=runTeamOperation({service,principal,...operation})
  assert.equal(read.verification.level,'disputed')
  assert.equal(read.verification.adoption_allowed,false)
  assert.equal(read.verification.model_calls,0)
  assert.throws(()=>runTeamOperation({service,principal:{...principal,grants:[]},...operation}))
  const solo=search({evidence_mode:'off'},hits.slice(0,1))
  assert.equal(solo.adoption_allowed,false)
  assert.deepEqual(solo.governance.reviews,[])
  assert.equal(search({known_at:'2020-01-01'}).level,'none')
  const adopt=()=>recordAcceptedMemoryUsage(service,{workspace_id:'w',project_id:'p',context_id:'c'},
    {kind:'formal',task_id:'t',task_summary:{review_status:'independent_reviewed'}},[job.from])
  assert.throws(adopt,/待治理冲突/)
  reviewDecision(service,{review_id:item.review_id,decision,reviewer:'管理员'},true,{isAdmin:true})
  assert.equal(search().adoption_allowed,decision==='reject')
  const single={hits:[{type:'memory',layer:'personal',id:'aa'}],evidence:{status:'sufficient',answer:'当日登录人数',citations:[{path:'personal/aa',quote:'DAU = 当日登录人数'}]}}
  const checked=withVerificationAdvice(service,{query:'DAU',evidence_mode:'verify'},single)
  assert.equal(checked.verification.adoption_allowed,decision==='reject')
  assert.equal(checked.verification.governance?.reviews.length ?? 0,0)
  if (decision==='reject') assert.doesNotThrow(adopt)
  put('bb','修订为当日登录人数')
  assert.equal(search().level==='disputed',decision!=='reject')
  if(decision!=='reject'){
    assert.ok(reviewQueue(service,{kind:'relation'},true).items.some(x=>x.review_id===item.review_id))
    const next=reviewDetail(service,{review_id:item.review_id},true)
    const request={review_id:item.review_id,decision:'use_left',reviewer:'管理员',reason:'核对计算原件',expected:next.resolution_pin}
    assert.throws(()=>reviewDecision(service,{...request,expected:'old'},true,owner),/变化/)
    assert.throws(()=>reviewDecision(service,request,true,{isAdmin:false}),/管理员/)
    assert.equal(reviewDecision(service,request,true,owner).resolution.closed,true)
    assert.notEqual(search().level,'disputed')
    assert.equal(db.memory('aa').body,db.memory('bb').body)
    assert.throws(()=>reviewDecision(service,request,true,{isAdmin:true}))
  }
})

test('不同适用范围不追加冲突任务',t=>{
  const {maintenance:m,put,search,db}=fixture(t)
  put('bb','DAU = 当日付费人数','仅付费用户')
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  assert.equal(search().level,'none')
  assert.equal(db.db.prepare('SELECT count(*) n FROM relation_ai_jobs').get().n,0)
})

test('核验分级保留 SQL 本地核对，明确要求须有可核验的引文',()=>{
  const hits=[{exact:true}]
  assert.equal(verificationAdvice({query:'DAU'},{hits}).level,'none')
  assert.equal(verificationAdvice({query:'DAU'},{hits:[]}).level,'recommended')
  for (const query of ['请核对原文','da.ads.dau 核对原文']) {
    const request=verificationAdvice({query},{hits})
    assert.equal(request.level,'required')
    assert.equal(request.adoption_allowed,false)
    assert.equal(request.model_calls,0)
    for(const status of ['partial','insufficient','incomplete','sufficient']) {
      const evidence={status,citations:[{path:'personal/aa'}]}
      assert.equal(verificationAdvice({query},{hits,evidence}).adoption_allowed,status==='sufficient')
    }
    assert.equal(verificationAdvice({query},{hits,evidence:{status:'sufficient',citations:[]}}).adoption_allowed,false)
  }
})

for(const decision of ['different_scope','false_positive','postpone','edit','use_right','replace_version','merge_definitions'])
test('管理员裁定与原子复核 · '+decision,t=>{
  const {service,db,maintenance:m,search}=fixture(t)
  for(const id of ['aa','bb']){
    const entry=db.memory(id)
    db.putMemory({...entry,record:{id,concept_key:'dau',scope:'当日用户',versions:[]}})
  }
  m.configure({enabled:true});m.configureAi({enabled:true})
  search()
  const job=m.claimAiInstance(Date.now(),service.profileRecommendations,['discover_existing'],null,{personal:true})
  m.finishAiInstance({id:job.id,lease:job.lease,result:{action:'add',type:'difference',finding:'conflict',
    reason:'口径不同',quotes:{from:job.endpoints[0].body,to:job.endpoints[1].body}}},Date.now(),service.profileRecommendations)
  const item=reviewQueue(service,{kind:'relation'},true).items[0]
  const detail=()=>reviewDetail(service,{review_id:item.review_id},true)
  const request={review_id:item.review_id,decision,reason:'核对归档原件',expected:detail().resolution_pin,
    changes:[{version:'v1',scope:'全体用户',body:'DAU = 登录人数'},{version:'v2',scope:'付费用户',body:'付费活跃 = 付费人数'}],
    old_index:0,old_from:'2024-01-01',new_from:'2025-01-01',merged_body:'当日登录人数'}
  if(decision==='replace_version') assert.throws(()=>reviewDecision(service,{...request,new_from:'2023-01-01'},true,owner))
  const outcome=reviewDecision(service,request,true,owner)
  assert.equal(outcome.resolution.closed,!['edit','postpone'].includes(decision))
  assert.equal(search().level==='disputed',!outcome.resolution.closed)
  if(decision==='edit'){
    reviewDecision(service,{...request,expected:detail().resolution_pin,decision:'recheck',confirmed:true},true,owner)
    assert.notEqual(search().level,'disputed')
  }
})
