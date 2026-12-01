import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryDatabase } from '../lib/memory-database.mjs'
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
  assert.equal(recommendations.queue(scope).queued,1)
  assert.equal(recommendations.queue(scope).queued,0)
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
})
