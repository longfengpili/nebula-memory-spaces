import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { memoryRevisionDraft, submitMemoryRevision } from '../lib/reviews/manual-memory-revisions.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { teamDelivery } from '../lib/team/team-delivery.mjs'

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
test('两个客户端交付时，断线重试复用逐条回执，冲突候选保留各自任务来源', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'team-delivery-retry-'))
  MemoryDatabase.prepare(root).close()
  const deviceFile = path.join(root,'device.json')
  let service = new ProjectMemory(root,{deviceFile})
  t.after(()=>{service.database.close(); fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id} = service.management.createWorkspace({name:'测试'})
  const {project_id} = service.management.createProject({workspace_id,name:'项目',project_type:'product'})
  const grantId = randomUUID()
  const {scope} = teamDelivery({service,grantId,operation:'bind',scope:{workspace_id,project_id},
    input:{local_project_id:randomUUID()}})
  const meta = service.native.load(workspace_id)
  meta.policies[project_id] = {enabled:true,authorization_ref:'测试授权'}
  service.native.save(workspace_id,meta)
  const deliver = (operation,input) => teamDelivery({service,grantId,scope,operation,input}).result
  function batch(task_id,keys) {
    const ref = 'calculations/'+task_id+'/result.md'
    const bytes = Buffer.from('- 状态：已自检，未独立审核')
    const review_status = 'self_checked'
    return {task_id,kind:'calculation',receipt_version:1,
      task_summary:{task_id,kind:'calculation',review_ref:ref,review_status,deliverables:[ref],
        evidence:[{ref,sha256:createHash('sha256').update(bytes).digest('hex')}]},
      originals:[{ref,base64:bytes.toString('base64')}],
      items:keys.map(concept_key=>({...scope,task_id,concept_key,scope:'本项目',definition:task_id+'的定义',
        review_status,review_ref:ref,evidence_refs:[ref]})),
      decisions:keys.map(key=>({candidate:key,concept_key:key,action:'new',reason:'本任务结论'}))}
  }
  // 两个客户端共用一个服务；仅在指定请求完成事务后切断 HTTP 响应。
  const server = http.createServer(async(req,res)=>{
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const result = deliver('deliver',JSON.parse(Buffer.concat(chunks)))
      if (req.url === '/drop') res.destroy()
      else res.end(JSON.stringify(result))
    } catch (error) {res.writeHead(500); res.end(error.message)}
  })
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  t.after(()=>new Promise(ok=>server.close(ok)))
  async function post(input,route='/deliver') {
    const r = await fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',body:JSON.stringify(input)})
    if (!r.ok) throw Error(await r.text())
    return r.json()
  }
  const first = batch('T1',['alpha','beta','gamma'])
  await assert.rejects(post(first,'/drop'),/fetch failed/)
  const recovered = deliver('receipt',{kind:first.kind,task_id:first.task_id})
  const retried = await post(first)
  assert.equal(retried.receipt_id,recovered.receipt_id)
  assert.deepEqual(retried.outcomes.map(o=>[o.outcome_id,o.status]),recovered.outcomes.map(o=>[o.outcome_id,o.status]))
  assert.deepEqual(retried.outcomes.map(o=>o.status),Array(3).fill('published'))
  const results = await Promise.all(['T2','T3'].map(id=>post(batch(id,['shared']))))
  assert.deepEqual(results.map(r=>r.outcomes[0].status).sort(),['conflict_pending','published'])
  assert.equal(new Set(results.map(r=>r.receipt_id)).size,2)
  for (const [index,r] of results.entries()) {
    const task = 'T'+(index+2)
    assert.equal(r.task_id,task)
    assert.equal(deliver('receipt',{kind:first.kind,task_id:task}).receipt_id,r.receipt_id)
  }
  const items = service.native.load(workspace_id).items
  assert.equal(items.filter(i=>i.task_id==='T1').length,3)
  assert.deepEqual(items.filter(i=>i.concept_key==='shared').map(i=>i.task_id).sort(),['T2','T3'])

  const pending=results.find(receipt=>receipt.outcomes[0].status==='conflict_pending')
  const conflictKey={kind:pending.kind,task_id:pending.task_id,receipt_id:pending.receipt_id}
  const conflictReceipt=deliver('receipt',conflictKey)
  assert.equal(conflictReceipt.outcomes[0].current_status,'conflict_pending')

  const memoryId=retried.outcomes[0].memory_id
  const {expected_revision,snapshot}=memoryRevisionDraft(service,memoryId)
  assert.equal(submitMemoryRevision(service,{id:memoryId,expected_revision,title:'修订后的标题',
    body:snapshot.body,scope:snapshot.scope,reason:'测试正式记忆修订'}).status,'published')
  const firstKey={kind:first.kind,task_id:first.task_id,receipt_id:retried.receipt_id}
  const revisedReceipt=deliver('receipt',firstKey)
  assert.equal(revisedReceipt.outcomes[0].memory_version,1)
  assert.equal(revisedReceipt.outcomes[0].current_version,2)

  service.database.close()
  service = new ProjectMemory(root,{deviceFile})
  assert.deepEqual(deliver('receipt',firstKey),revisedReceipt)
  assert.deepEqual(deliver('receipt',conflictKey),conflictReceipt)
  assert.equal(memoryRevisionDraft(service,memoryId).snapshot.title,'修订后的标题')
  const expected=first.originals[0]
  const archived=service.sourceArchive.deliveryDocument(scope,first.task_id,first.kind)
  assert.equal(archived.files.length,1)
  const file=service.sourceArchive.file(archived.archive_id,String(archived.files[0].index))
  const bytes=fs.readFileSync(file.path)
  assert.equal(file.name,expected.ref)
  assert.deepEqual(bytes,Buffer.from(expected.base64,'base64'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'),first.task_summary.evidence[0].sha256)
  assert.deepEqual(await post(first),retried)
})
