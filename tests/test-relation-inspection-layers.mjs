import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {reviewQueue,reviewDetail,reviewDecision} from '../lib/reviews/review-resources.mjs'

test('个人、空间关系增量发现、审核以及周期复核限定在同层同空间',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-relation-layer-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>{service.database.close(); fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id:w}=service.management.createWorkspace({name:'产品'})
  const {workspace_id:other}=service.management.createWorkspace({name:'其他'})
  const db=service.database,maintenance=db.relationMaintenance,at=Date.now()
  maintenance.configure({enabled:true},at)
  maintenance.configureAi({enabled:true},at)
  for (const [layer,ws] of [['personal',null],['workspace',w],['workspace',other]]) {
    for (const id of ['aa','bb']) {
      db.putMemory({id:(ws??'private')+id,workspace_id:ws,owner_level:layer,entry_type:'memory',status:'published',
        title:'相同口径'+id,body:'测试原文 '+id,updated_at:new Date().toISOString()})
    }
  }
  for (const [ws,permission] of [[null,{personal:true}],[w,{workspaces:[w]}]]) {
    const job=maintenance.claimAiInstance(Date.now(),service.profileRecommendations,['match_new'],null,permission)
    assert.ok(job, '同层入库应产生任务')
    assert.equal(job.scope.workspace_id,ws??'')
    assert.ok(job.endpoints.every(x=>x.workspace_id===ws && !x.project_id))
    maintenance.finishAiInstance({id:job.id,lease:job.lease,result:{action:'add',type:'related',reason:'口径相关',
      quotes:{from:job.endpoints[0].body,to:job.endpoints[1].body}}},Date.now(),service.profileRecommendations)
    const item=reviewQueue(service,{kind:'relation'},true).items.find(row=>(row.workspace_id||null)===ws)
    assert.ok(item)
    const detail=reviewDetail(service,{review_id:item.review_id},true)
    assert.equal(detail.endpoints.length,2)
    assert.ok(detail.endpoints.every(x=>x.workspace_id===ws && !x.project_id))
    assert.equal(reviewDecision(service,{review_id:item.review_id,decision:'confirm',reviewer:'核验'},true,{isAdmin:true}).status,'confirmed')
    assert.equal(maintenance.claimAiInstance(Date.now(),service.profileRecommendations,['match_new'],null,permission),null)
  }
  assert.equal(maintenance.relations.stored().filter(edge=>!edge.automatic).length,2)
  service.sourceArchive.savePersonalKnowledge({title:'个人方法',text:'另一条需要对照的个人方法'})
  const archive=maintenance.claimAiInstance(Date.now(),service.profileRecommendations,['match_new'],null,{personal:true})
  assert.ok(archive?.endpoints.some(node=>node.id.startsWith('source-archive:')), '已发布的个人知识档案应触发增量关系巡检')
  const future=Date.now()+8*86400000
  maintenance.runAiDue(future)
  assert.equal(maintenance.claimAiInstance(future,service.profileRecommendations,['review_existing'],future-1000,{personal:true}),null,
    '周期巡检重新排队不能将历史记忆视为新入库')
  const job=maintenance.claimAiInstance(future,service.profileRecommendations,['review_existing'],null,{personal:true})
  assert.ok(job)
  assert.ok(job.endpoints.every(x=>x.workspace_id===null))
  assert.equal(maintenance.claimAiInstance(future,service.profileRecommendations,['review_existing'],null,{workspaces:[other]}),null)
})
