import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {InspectionModel} from '../lib/inspection/inspection-model.mjs'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {configureDirectory,directoryState,refreshDirectory} from '../lib/wiki/project-directory.mjs'
import {pilotRecall} from '../lib/recall/wiki-evidence.mjs'
import {reviewQueue,reviewDecision} from '../lib/reviews/review-resources.mjs'

test('C003 和未绑定项目的两级升级、目录更新、目标范围与个人授权',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-promote-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'产品'})
  const project=name=>service.management.createProject({workspace_id,name,project_type:'product'}).project_id
  const [a,b,c]=['SecretPageTile','乙','丙'].map(project)
  const spaceScope={workspace_id}
  const projectScope={workspace_id,project_id:a,context_id:'C003'}
  const platform=path.join(root,'data-agent')
  const work=path.join(platform,'SecretPageTile')
  const record=path.join(work,'.data-agent')
  fs.mkdirSync(record,{recursive:true})
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,
    projects:[{work_directory:work,project_path:record}]}))
  fs.writeFileSync(path.join(record,'memory-binding.json'),JSON.stringify({
    schema_version:1,project_id:a,context_id:'C003',nebula:{workspace_id,port:8898}
  }))
  service.registerDataAgent({data_agent_root:platform,work_directory:work,storage:'native'})
  const modelCalls=[]
  service.inspectionModel={async directoryBatch(job) {
    modelCalls.push(job.sources.map(source=>source.id))
    return {status:'ok',reply:{entries:job.sources.map(source=>({
      id:source.id,topic:'统计',summary:source.body,quote:'【S1】'
    }))}}
  }}
  const state=service.native.load(workspace_id)
  for(const [i,p] of [a,b].entries()) state.items.push({id:'rule'+i,project_id:p,context_id:null,level:'project',status:'confirmed',
    title:'统一观察窗口',definition:'同一观察窗口'+i,scope:'埋点',concept_key:'window-'+i,confirmed_at:'2026-01-01'})
  service.native.save(workspace_id,state)
  await refreshDirectory(service,projectScope)
  assert.deepEqual(directoryState(service,projectScope).entries.map(row=>row.title),['统一观察窗口'])
  const m=service.database.relationMaintenance
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  const p=service.promotionRecommendations
  assert.ok(p,'星域原生升级服务')
  const proposals=(task_type,opts={})=>p.queue({workspace_id,task_type,...opts}).queued
  const claim=task=>m.claimAiInstance(Date.now(),service.profileRecommendations,[task])
  const complete=(job,result)=>m.finishAiInstance({id:job.id,lease:job.lease,result},Date.now(),service.profileRecommendations)
  const queue=()=>reviewQueue(service,{kind:'promotion'},true).items
  const decide=(row,args)=>reviewDecision(service,{review_id:row.review_id,decision:'PASS',...args},true,{isAdmin:true})
  assert.equal(proposals('promote_workspace',{record_ids:['other']}),0)
  assert.equal(proposals('promote_workspace'),1)
  assert.equal(proposals('promote_workspace'),0)
  assert.equal(m.claimAiInstance(),null)
  assert.equal(m.claimAiInstance(Date.now(),service.profileRecommendations,['promote_workspace'],Date.now()+60000),null)
  assert.equal(m.claimAiInstance(Date.now(),service.profileRecommendations,['promote_workspace'],0,
    {projects:[{workspace_id,project_id:a}]}),null)
  const job=claim('promote_workspace')
  const result={title:'统计窗口',definition:'明确分母和窗口',scope:'指标',reason:'两项目口径一致',differences:'单位不同，需保留口径',
    quotes:job.sources.map(s=>({id:s.id,quote:s.body})),targets:[a,b]}
  assert.throws(()=>complete(job,{...result,quotes:[{id:'unknown',quote:'无'}]}),/原文|来源/)
  complete(job,result)
  assert.equal(service.native.workspaceProfilePages(workspace_id,a,[]).length,0)
  assert.equal(directoryState(service,spaceScope).pending,0)
  const [candidate]=queue()
  assert.equal(candidate.projects.length,3)
  assert.equal(reviewQueue(service,{kind:'promotion',workspace_id,project_id:b},true).items.length,1)
  assert.ok(candidate.review_id)
  assert.equal(decide(candidate,{}).review_state,'confirmed')
  assert.equal(service.native.workspaceProfilePages(workspace_id,a,[]).length,1)
  assert.equal(directoryState(service,spaceScope).pending,1)
  assert.equal(directoryState(service,{}).source_count,0)
  await refreshDirectory(service,spaceScope)
  assert.deepEqual(directoryState(service,spaceScope).entries.map(row=>row.title),['统计窗口'])
  assert.equal(service.native.workspaceProfilePages(workspace_id,c,[]).length,0)
  const recall=project_id=>service.overviewSearch({workspace_id,project_id,query:'明确分母和窗口'}).hits.map(hit=>hit.title)
  assert.ok(recall(a).includes('统计窗口'))
  assert.ok(!recall(c).includes('统计窗口'))
  assert.equal(proposals('promote_workspace'),0)
  assert.equal(proposals('promote_personal'),1)
  const portable=claim('promote_personal')
  complete(portable,{...result,targets:undefined,quotes:portable.sources.map(s=>({id:s.id,quote:s.body}))})
  const [personal]=queue()
  assert.throws(()=>decide(personal,{}),/跨公司/)
  assert.throws(()=>decide(personal,{portable:true,definition:'见 C001'}),/内部/)
  assert.equal(service.database.personalKnowledge().length,0)
  assert.equal(decide(personal,{portable:true}).review_state,'confirmed')
  assert.equal(service.database.personalKnowledge()[0].definition,result.definition)
  await refreshDirectory(service,{})
  assert.deepEqual(directoryState(service,{}).entries.map(row=>row.title),['统计窗口'])
  assert.equal(modelCalls.length,3)
  assert.deepEqual(directoryState(service,projectScope).entries.map(row=>row.title),['统一观察窗口'])
  assert.equal(service.database.personalKnowledge()[0].sources,undefined)

  const projectDirectory={workspace_id,project_id:a}
  const scopes=[projectDirectory,spaceScope,{}]
  configureDirectory(service,{enabled:true,scopes})
  for (const item of scopes) await refreshDirectory(service,item,{hierarchy:true})
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if (task==='recall_select') {
      const id=input.range==='project' ? null : input.catalog[0].id
      return {status:'ok',reply:{id}}
    }
    return {status:'ok',reply:{enough:false,answer:'现有范围提供补充',gap:'缺少项目专项证据',
      cites:input.documents[0]?.paragraphs.filter(row=>row.line.includes('明确分母和窗口')).map(row=>row.ref) ?? []}}
  }
  const request={...projectScope,query:'其他口径仍需核实',scope:'context',layered:'true',evidence_pilot:'1'}
  const personalOff=await pilotRecall(service,{...request,include_personal:'false'},'data-agent','data-agent')
  assert.deepEqual(personalOff.evidence.trace.reads.map(row=>row.range),['workspace'])
  const personalOn=await pilotRecall(service,{...request,include_personal:'true'},'data-agent','data-agent')
  assert.deepEqual(personalOn.evidence.trace.reads.map(row=>row.range),['workspace','personal'])
  assert.ok(personalOn.evidence.citations[0].quote.includes('明确分母和窗口'))
  service.inspectionModel.settings=()=>({scopes:{all:false,personal:false,workspaces:[],
    projects:[{workspace_id,project_id:a}]}})
  const restricted=await pilotRecall(service,{...request,include_personal:'true'},'data-agent','data-agent')
  assert.deepEqual(restricted.evidence.trace.reads,[])
  delete service.inspectionModel.settings

  const edit=service.native.load(workspace_id)
  const target=edit.items.find(s=>s.level==='company')
  target.definition+=' 修订过的已有上层口径'
  service.native.save(workspace_id,edit)
  assert.equal(directoryState(service,spaceScope).stale,1)
  await refreshDirectory(service,spaceScope)
  assert.equal(directoryState(service,spaceScope).stale,0)
  assert.equal(p.queueTargetChanges({workspace_id,task_type:'promote_workspace',record_ids:[target.id]}).queued,1)
  assert.equal(m.claimAiInstance(Date.now(),service.profileRecommendations,['promote_workspace'],0,
    {projects:[{workspace_id,project_id:a},{workspace_id,project_id:b}]}),null)
  const changedTarget=claim('promote_workspace')
  assert.equal(changedTarget.existing_targets[0].id,target.id)
  complete(changedTarget,{...result,target_id:target.id,definition:'补证后保留观察窗口'})
  const update=queue()[0]
  const invalid=service.native.load(workspace_id)
  invalid.items.find(s=>s.id===target.id).scope='另一次人工修订'
  service.native.save(workspace_id,invalid)
  assert.throws(()=>decide(update,{}),/不允许|变化/)
  assert.equal(proposals('promote_workspace'),1)
  const changedAgain=claim('promote_workspace')
  const relation=complete(changedAgain,{action:'conflict',reason:'两条定义存在差异',
    quotes:changedAgain.sources.map(s=>({id:s.id,quote:s.body}))})
  assert.ok(relation.candidate_id)
  assert.ok(reviewQueue(service,{kind:'relation'},true).items.some(r=>r.id===relation.candidate_id))
  assert.equal(queue().length,0)
  const additional=service.native.load(workspace_id)
  additional.items.find(s=>s.id==='rule1').definition+=' 新证据'
  service.native.save(workspace_id,additional)
  assert.equal(proposals('promote_workspace'),1)
  const supplement=claim('promote_workspace')
  complete(supplement,{...result,target_id:target.id,definition:'新的建议正文',targets:[c],
    quotes:supplement.sources.map(s=>({id:s.id,quote:s.body}))})
  const [supplementReview]=queue()
  assert.equal(decide(supplementReview,{}).published_id,target.id)
  const preserved=service.native.load(workspace_id).items.find(s=>s.id===target.id)
  assert.equal(preserved.definition,target.definition)
  assert.deepEqual(preserved.targets,[a,b])
  assert.equal(proposals('promote_workspace'),0)
  const one=service.native.load(workspace_id)
  one.items.push({...one.items[0],id:'only',concept_key:'directory',title:'项目规则',scope:'项目内',definition:'仅统计关键路径'})
  service.native.save(workspace_id,one)
  assert.equal(proposals('promote_workspace',{record_ids:['only']}),1)
  const single=claim('promote_workspace')
  const singleDraft={...result,targets:[a],quotes:[{id:'only',quote:'仅统计关键路径'}]}
  assert.throws(()=>complete(single,singleDraft),/权威依据/)
  const revised=service.native.load(workspace_id)
  revised.items.find(s=>s.id==='only').scope='该规则适用于空间全部产品'
  service.native.save(workspace_id,revised)
  assert.equal(complete(single,singleDraft).status,'stale')
  assert.equal(proposals('promote_workspace',{record_ids:['only']}),1)
  const retry=claim('promote_workspace')
  complete(retry,{...singleDraft,authority_quote:'该规则适用于空间全部产品'})
  const [singleReview]=queue()
  decide(singleReview,{decision:'FAIL'})
  assert.equal(proposals('promote_workspace',{record_ids:['only']}),0)
  const both=service.native.load(workspace_id)
  both.items.push({...both.items[0],id:'retry-source',concept_key:'retry-rule',title:'重试条目'})
  service.native.save(workspace_id,both)
  assert.equal(proposals('promote_workspace',{record_ids:['retry-source']}),1)
  let clock=Date.now()
  const runner=new InspectionModel({dataRoot:root,secretRoot:path.join(os.tmpdir(),'nebula-test-credentials'),
    clock:()=>clock,fetchImpl:async()=>{throw new Error('模拟暂时失败')},
    claim:({capabilities,since,scopes})=>m.claimAiInstance(clock,service.profileRecommendations,capabilities,since,scopes),
    finish:input=>m.finishAiInstance(input,clock,service.profileRecommendations)})
  runner.configure({base_url:'http://127.0.0.1:10773/v1',model:'local',enabled:true,include_backlog:true,
    relations:false,profiles:false,project_upgrades:true})
  for(let attempt=0;attempt<3;attempt++) {
    assert.equal((await runner.run()).status,'failed')
    clock+=200000
  }
  const failed=runner.status().recent[0].job_id
  runner.configure({project_upgrades:false})
  assert.throws(()=>m.retryFailedInspectionJob(failed),/配置|能力|范围/)
  runner.configure({project_upgrades:true})
  assert.deepEqual(m.retryFailedInspectionJob(failed),{status:'queued'})
  assert.throws(()=>m.retryFailedInspectionJob(failed),/失败/)
  assert.equal(m.claimAiInstance(clock,service.profileRecommendations,['promote_workspace']).attempt,1)
})


test('个人知识已有归档原件时仅补来源，不复制或覆盖正文',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-promote-archive-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'来源空间'})
  const archived=service.sourceArchive.savePersonalKnowledge({title:'固定观察窗',text:'保留个人原文'})
  const state=service.native.load(workspace_id)
  state.items.push({id:'shared',level:'company',submission_source:'workspace_import',
    status:'confirmed',title:'固定观察窗',scope:'空间',definition:'最短检查七天',concept_key:'window',
    confirmed_at:'2026-01-01',target_scope:'all_projects',sources:[]})
  service.native.save(workspace_id,state)
  const m=service.database.relationMaintenance
  m.configure({enabled:true})
  m.configureAi({enabled:true})
  const p=service.promotionRecommendations
  assert.equal(p.queue({workspace_id,task_type:'promote_personal'}).queued,1)
  const job=m.claimAiInstance(Date.now(),service.profileRecommendations,['promote_personal'])
  assert.equal(job.existing_targets[0].id,archived.id)
  const result={title:'通用观察窗',definition:'方法摘要',scope:'指标',reason:'固定统计前观察时长',differences:'适用范围独立核定',
    target_id:archived.id,quotes:[{id:'shared',quote:'七天'}]}
  m.finishAiInstance({id:job.id,lease:job.lease,result},Date.now(),service.profileRecommendations)
  const [row]=reviewQueue(service,{kind:'promotion'},true).items
  assert.equal(row.existing_target.read_only,true)
  const decision={review_id:row.review_id,decision:'PASS',portable:true}
  assert.throws(()=>reviewDecision(service,{...decision,update_mode:'revise'},true,{isAdmin:true}),/不支持/)
  assert.equal(reviewDecision(service,decision,true,{isAdmin:true}).published_id,archived.id)
  assert.equal(service.sourceArchive.document(archived.id).text,'保留个人原文')
  assert.equal(service.database.personalKnowledge().length,0)
  assert.equal(p.queueTargetChanges({task_type:'promote_personal',record_ids:[archived.id]}).queued,0)
})
