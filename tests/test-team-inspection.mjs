import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { RelationAiJobs,relationAiSchema } from '../lib/inspection/job-queue.mjs'
import { inspectionSelection,publicLease } from '../lib/team/team-inspection.mjs'

test('巡检只统计和领取明确授权的层级与关联项目',()=>{
 const db=new DatabaseSync(':memory:')
 try {
  db.exec(relationAiSchema)
  const jobs=new RelationAiJobs({dataset:'A'})
  const {condition,keys}=inspectionSelection(jobs,{grants:[
   {layer:'workspace',workspace_id:'w',permissions:['inspect']},
   {layer:'project',workspace_id:'w',project_id:'a',permissions:['inspect']}
  ]})
  const count=(ws,p,cross)=>db.prepare('SELECT count(*) n FROM (SELECT ? dataset,? workspace_id,? project_id,? payload) WHERE '+condition)
    .get('A',ws,p,JSON.stringify({task:'match_new',cross}),...keys).n
  assert.equal(count('w','',undefined),1)
  assert.equal(count('w','a',undefined),1)
  assert.equal(count('w','b',undefined),0)
  assert.equal(count('w','a',{project_id:'b'}),0)
  assert.equal(count('','',undefined),0)
  assert.notEqual(publicLease('a','random-server-lease'),publicLease('b','random-server-lease'))
 } finally { db.close() }
})
