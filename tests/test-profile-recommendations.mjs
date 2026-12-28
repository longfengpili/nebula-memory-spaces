import './test-support/isolated-data-agent.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { reviewQueue, reviewDecision, reviewSource } from '../lib/reviews/review-resources.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'

test('画像推荐按范围和版本去重，只有人工可启用，并拦截过期来源', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-profile-ai-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'画像推荐空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'画像推荐项目',project_type:'product'})
  const platform=path.join(root,'platform')
  const work_directory=path.join(platform,'project')
  const project_path=path.join(work_directory,'.data-agent')
  const scope={workspace_id,project_id,context_id:'C001'}
  fs.mkdirSync(project_path,{recursive:true})
  fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
    schema_version:1,project_id,context_id:'C001',nebula:{workspace_id,port:8898}
  }))
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  service.registerDataAgent({data_agent_root:platform,work_directory})
  const state=service.native.load(workspace_id)
  const note={id:'rule',project_id,context_id:'C001',level:'project',status:'confirmed',
    title:'关卡规则',definition:'使用固定观察窗口',scope:'关卡漏斗',concept_key:'funnel',confirmed_at:'2026-01-01'}
  state.items.push(note)
  service.native.save(workspace_id,state)
  const m=service.database.relationMaintenance
  const recommendations=service.profileRecommendations
  assert.throws(()=>recommendations.queue(scope),/AI/)
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  assert.throws(()=>recommendations.queue({...scope,context_id:'C999'}),/绑定/)
  assert.equal(recommendations.queue({workspace_id,project_id,record_ids:['rule']}).queued,1)
  assert.equal(recommendations.queue(scope).queued,0)
  assert.equal(recommendations.entries({workspace_id,project_id,context_id:''}).some(row=>row.path==='native/rule'),false)
  assert.equal(m.claimAiInstance(),null)
  const claim=()=>m.claimAiInstance(Date.now(),recommendations)
  const job=claim()
  assert.equal(job.task,'recommend_profile')
  const post=(quote,result={})=>({id:job.id,lease:job.lease,result:{reason:'避免使用错误的窗口',quote,...result}})
  assert.throws(()=>m.finishAiInstance(post('原文中没有'),Date.now(),recommendations),/原文/)
  assert.deepEqual(service.analysisProfile(scope).project,[])
  const finish=m.finishAiInstance(post('固定观察窗口'),Date.now(),recommendations)
  const candidate=service.memoryReviewQueue({workspace_id,project_id}).items.find(item=>item.id===finish.candidate_id)
  assert.equal(candidate.kind,'profile')
  assert.deepEqual(service.analysisProfile(scope).project,[])
  const review=(id,decision='PASS',workspace=workspace_id)=>recommendations.review({workspace_id:workspace,id,decision})
  assert.throws(()=>review(candidate.id,'PASS','another'),/找不到/)
  note.definition='使用新观察窗口'
  service.native.save(workspace_id,state)
  assert.throws(()=>review(candidate.id),/来源已变化/)
  assert(service.memoryReviewQueue({workspace_id,status:'superseded'}).items.some(item=>item.id===candidate.id))
  assert.equal(recommendations.queue(scope).queued,1)
  const next=claim()
  const accepted=m.finishAiInstance({id:next.id,lease:next.lease,result:{
    reason:'分析时应先确定口径',quote:'新观察窗口'
  }},Date.now(),recommendations)
  assert.equal(review(accepted.candidate_id).review_state,'confirmed')
  assert.equal(review(accepted.candidate_id).review_state,'confirmed')
  assert.equal(service.analysisProfile(scope).project[0].definition,'使用新观察窗口')
  service.database.db.prepare('DELETE FROM project_bindings WHERE workspace_id=? AND project_id=? AND context_id=?').run(workspace_id,project_id,scope.context_id)
  assert.equal(recommendations.queue({workspace_id,project_id}).queued,0)
  assert.equal(recommendations.current({...scope,context_id:''},next,false),undefined)
  assert.equal(recommendations.current(scope,next,false),undefined)
})

test('个人与空间记忆进入实例队列并分别审核启用，无须绑定目录', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-profile-scopes-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'空间画像范围'})
  service.native.save(workspace_id,{...service.native.load(workspace_id),items:[{
    id:'guide',level:'company',status:'confirmed',title:'团队规则',definition:'统一检查统计窗口',
    scope:'团队分析',target_scope:'all_projects',concept_key:'check-window',confirmed_at:'2026-01-01',sources:[]
  }]})
  const receipt=service.sourceArchive.savePersonalKnowledge({title:'个人分析习惯',text:'先交代分母再给结论'})
  const maintenance=service.database.relationMaintenance
  const recommendations=service.profileRecommendations
  maintenance.configure({enabled:true})
  maintenance.configureAi({enabled:true})
  for (const layer of ['personal','workspace']) {
    const scope=layer==='personal' ? {layer} : {layer,workspace_id}
    assert.equal(recommendations.queue(scope).queued,1)
    assert.equal(recommendations.queue(scope).queued,0)
    const job=maintenance.claimAiInstance(Date.now(),recommendations)
    assert.equal(job.scope.layer,layer)
    const result=maintenance.finishAiInstance({id:job.id,lease:job.lease,result:{
      reason:'适用于日常协作',quote:job.source.body
    }},Date.now(),recommendations)
    const candidate=service.memoryReviewQueue({}).items.find(item=>item.id===result.candidate_id)
    assert.equal(candidate.profile_layer,layer)
    const getProfile=()=>layer==='personal' ? service.personalProfile() : service.workspaceProfile({workspace_id})
    assert.deepEqual(getProfile().items,[])
    const resource = reviewQueue(service,{kind:'profile'},true).items.find(row=>row.id===candidate.id)
    const args = {review_id:resource.review_id,decision:'PASS'}
    assert.equal(reviewSource(service,args,true).source_id,candidate.source_id)
    assert.throws(()=>reviewDecision(service,args,false,{isAdmin:true}),/网页/)
    assert.equal(reviewDecision(service,args,true,{isAdmin:true}).review_state,'confirmed')
    assert.equal(getProfile().items[0].source.id,layer==='personal' ? receipt.id : candidate.source_id)
  }
  assert.equal(service.memoryReviewQueue({workspace_id,status:'confirmed'}).items.filter(item=>item.kind==='profile').length,1)
})

test('未绑定项目沿项目范围推荐；新绑定加载项目画像，原目录画像保留局部范围', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-profile-project-wide-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'统一项目空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'无绑定项目',project_type:'product'})
  const scope={workspace_id,project_id}
  const state=service.native.load(workspace_id)
  state.items.push({id:'shared',project_id,level:'project',status:'confirmed',
    title:'项目业务规则',definition:'统一使用固定观察窗口',scope:'项目口径',concept_key:'project-window',confirmed_at:'2026-01-01'})
  service.native.save(workspace_id,state)
  const m=service.database.relationMaintenance
  const recommendations=service.profileRecommendations
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  assert.equal(recommendations.queue({...scope,layer:'project'}).queued,1)
  assert.equal(m.claimAiInstance(Date.now(),recommendations,['review_existing']),null)
  const job=m.claimAiInstance(Date.now(),recommendations,['recommend_profile'])
  assert.equal(job.scope.layer,'project')
  assert.equal(job.scope.context_id,'')
  const done=m.finishAiInstance({id:job.id,lease:job.lease,result:{
    reason:'项目统一统计口径',quote:'固定观察窗口'
  }},Date.now(),recommendations)
  assert.equal(recommendations.review({id:done.candidate_id,workspace_id,layer:'project',decision:'PASS'}).review_state,'confirmed')
  assert.equal(service.profile(scope).items[0].title,'项目业务规则')
  const snapshots=()=>service.captureApplicableProfiles(service.profileAccess(scope,[]))
  assert.equal(snapshots()[0].profile.project[0].title,'项目业务规则')
  const platform=path.join(root,'platform')
  const projects=[]
  for (const context_id of ['C001','C002']) {
    const work_directory=path.join(platform,context_id)
    const project_path=path.join(work_directory,'.data-agent')
    fs.mkdirSync(project_path,{recursive:true})
    fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
      schema_version:1,project_id,context_id,nebula:{workspace_id,port:8898}
    }))
    projects.push({work_directory,project_path})
  }
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects}))
  for (const {work_directory} of projects) service.registerDataAgent({data_agent_root:platform,work_directory})
  const newest = service.native.load(workspace_id)
  newest.items.push({id:'legacy',project_id,context_id:'C001',level:'project',status:'confirmed',title:'局部规则',
    definition:'旧目录使用专用核对项',scope:'旧目录',concept_key:'legacy-note',confirmed_at:'2026-01-01'})
  service.native.save(workspace_id,newest)
  service.setProjectProfile({...scope,context_id:'C001',path:'native/legacy',enabled:true,confirmation_ref:'旧目录确认'})
  assert.deepEqual(service.analysisProfile({...scope,context_id:'C001'}).project.map(item=>item.title).sort(),['局部规则','项目业务规则'])
  assert.deepEqual(service.analysisProfile({...scope,context_id:'C002'}).project.map(item=>item.title),['项目业务规则'])
  assert.deepEqual(snapshots()[0].profile.project.map(item=>item.title),['项目业务规则'])
})
