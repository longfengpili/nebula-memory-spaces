import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { MemoryDatabase } from '../lib/memory-database.mjs'

test('后台任务直接从未绑定项目记忆排队，生成升级和画像候选',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-inspect-background-'))
  const previous=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=root
  MemoryDatabase.prepare(root).close()
  const {activateSqliteProjectMemory}=await import('../lib/project-memory-http.mjs')
  const service=activateSqliteProjectMemory()
  const model=service.inspectionModel,maintenance=service.database.relationMaintenance
  const seen=[]
  const provider=http.createServer(async(req,res)=>{
    let text=''
    for await (const chunk of req) text+=chunk.toString()
    const task=JSON.parse(JSON.parse(text).messages.at(-1).content)
    seen.push(task.task)
    let result={skip:true}
    if (task.task==='recommend_profile') result={reason:'稳定口径',quote:task.source.body}
    if (task.task==='promote_workspace') result={
      title:'漏斗分母',definition:'使用进入关卡的用户数。',scope:'关卡漏斗',reason:'空间明文约定',
      differences:'保留观察期限制',authority_quote:'空间全部产品',targets:[task.projects[0].id],
      quotes:task.sources.map(s=>({id:s.id,quote:s.body}))
    }
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}))
  })
  provider.listen(0,'127.0.0.1')
  await once(provider,'listening')
  t.after(async()=>{
    await model.stop()
    await new Promise(resolve=>provider.close(resolve))
    service.database.close()
    if(previous===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  const {workspace_id}=service.management.createWorkspace({name:'本机测试'})
  const {project_id}=service.management.createProject({workspace_id,name:'产品',project_type:'product'})
  maintenance.configure({enabled:true})
  maintenance.configureAi({enabled:true})
  model.configure({base_url:'http://127.0.0.1:'+provider.address().port,model:'fixture',enabled:true,relations:false})
  const state=service.native.load(workspace_id)
  state.items.push({id:'old',project_id,context_id:null,level:'project',status:'confirmed',title:'旧口径',
    scope:'旧项目',concept_key:'old',definition:'旧记录',confirmed_at:'2025-01-01'},
    {id:'fresh',project_id,context_id:null,level:'project',status:'confirmed',title:'漏斗分母',
      scope:'空间全部产品',concept_key:'funnel',definition:'使用进入关卡的用户数。',confirmed_at:new Date().toISOString()})
  service.native.save(workspace_id,state)
  const {MemoryNebulaServer}=await import('../lib/runtime/index.mjs')
  const clock=Object.assign(Object.create(MemoryNebulaServer.prototype),{inspectionModel:model,cfg:{refreshMs:60000}})
  MemoryNebulaServer.prototype.startTimers.call(clock,maintenance)
  t.after(()=>{clearTimeout(clock.relationStartup);clearInterval(clock.relationTimer);clearInterval(clock.timer)})
  const deadline=Date.now()+8000
  while (!model.status().counts.suggested && Date.now()<deadline) {
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  assert.equal(model.status().counts.suggested,1,'正式后台启动定时器应无须手动操作完成第一条')
  for(let i=0;i<2;i++) await model.run()
  assert.deepEqual(seen.sort(),['promote_workspace','recommend_profile'])
  const {reviewQueue}=await import('../lib/reviews/review-resources.mjs')
  assert.deepEqual(reviewQueue(service,{},true).items.map(s=>s.review_type).sort(),['profile','promotion'])
  assert.equal(service.native.workspaceProfilePages(workspace_id,project_id,[]).length,0)
  assert.equal(service.profile({workspace_id,project_id}).items.length,0)
})
