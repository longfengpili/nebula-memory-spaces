import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { teamDelivery } from '../lib/team-delivery.mjs'

test('异机交付只使用当前授权的登记、固定证据和回执', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'team-delivery-'))
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
  t.after(()=>{service.database.close(); fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id} = service.management.createWorkspace({name:'交付'})
  const {project_id} = service.management.createProject({workspace_id,name:'项目',project_type:'product'})
  const grantId = randomUUID(), local_project_id = randomUUID()
  const call = (operation,scope,input,grant=grantId) => teamDelivery({service,operation,scope,input,grantId:grant})
  const {scope} = await call('bind',{workspace_id,project_id},{local_project_id})
  assert.deepEqual((await call('bind',{workspace_id,project_id},{local_project_id})).scope,scope)
  await assert.rejects(async()=>call('policy',scope,{},randomUUID()))
  const ref='calculations/T1/result.md', bytes=Buffer.from('- 状态：已自检，未独立审核')
  const sha256=createHash('sha256').update(bytes).digest('hex')
  const task_summary={task_id:'T1',kind:'calculation',review_status:'self_checked',review_ref:ref,
    deliverables:[ref],evidence:[{ref,sha256}],request:'测试',memory_usage:null}
  const input={kind:'calculation',task_id:'T1',receipt_version:1,task_summary,items:[],decisions:[],
    originals:[{ref,base64:bytes.toString('base64')}]}
  const meta=service.native.load(workspace_id)
  meta.policies[project_id]={enabled:true,authorization_ref:'测试'}
  service.native.save(workspace_id,meta)
  await assert.rejects(async()=>call('deliver',scope,{...input,originals:[{ref,base64:'eA=='}]}))
  const receipt=(await call('deliver',scope,input)).result
  assert.equal(receipt.source_verification,'archive_sha256')
  assert.equal(receipt.grant_id,grantId)
  assert.deepEqual((await call('deliver',scope,input)).result,receipt)
  assert.equal((await call('receipt',scope,{kind:'calculation',task_id:'T1'})).result.receipt_id,receipt.receipt_id)
  await assert.rejects(async()=>call('deliver',scope,{...input,task_summary:{...task_summary,request:'变化'}}))
  assert.equal(service.sourceArchive.deliveryDocument(scope,'T1','calculation').files.length,1)
})
