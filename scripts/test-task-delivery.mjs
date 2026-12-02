import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { calculations, deliveryDetail } from '../lib/task-delivery.mjs'

test('交付详情只读取当前绑定任务列出的证据，保留未知、逐候选结果和实际交付副本', t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-delivery-'))
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}))
  const write = (relative, content) => {
    const file = path.join(work, relative)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,typeof content==='string' ? content : JSON.stringify(content))
  }
  const scope = ['space','project','ctx','T001']
  const project = '.data-agent/'
  const run = 'analysis-runs/T001/'
  const calc = project+'calculations/T001/'
  let verified = true
  const service = {workspace:()=>({}),bindings:()=>[{owner:'data-agent',project_id:'project',context_id:'ctx',work_directory:work}],
    verifyBinding(){if (!verified) throw Error('已撤销')}}
  const read = (kind, file) => deliveryDetail(service, JSON.stringify(kind==='formal' ? scope : [...scope,kind]),file)
  write(calc+'result.md','- 状态：已自检，未独立审核')
  write(project+'calculations/dispatch-only/coordination.json',{})
  assert.deepEqual(calculations(work).map(i=>i.id),['T001'])
  assert.equal(read('calculation').outcomes,null)
  write(calc+'memory-capture.json',{status:'captured',items:[{concept_key:'旧候选'}]})
  assert.deepEqual(read('calculation').outcomes,[{candidate:'旧候选',status:null}])
  const report = run+'artifacts/reporter/final-report.md'
  const hash = createHash('sha256').update('报告内容').digest('hex')
  write(project+report,'报告内容')
  write(project+run+'state.json',{task_id:'T001',report:{[report]:hash}})
  const out = 'reports/'+path.basename(work)+'/T001/报告.md'
  write(out,'旧版本')
  assert.ok(!read('formal').files.some(f=>f.group==='交付物'))
  write(out,'报告内容')
  assert.equal(Buffer.from(read('formal',out).data,'base64').toString(),'报告内容')
  write(project+run+'artifacts/analyst/check.sql','SELECT 1')
  write(project+run+'artifacts/orchestrator/memory-capture.json',{
    status:'conflict_pending',items:[{evidence_refs:[run+'artifacts/analyst/check.sql',run+'../foreign.md']}],
    outcomes:[{candidate:'口径',status:'conflict_pending',review_candidate_id:'revision'}]})
  assert.match(read('formal').outcomes[0].reviewId,/^conflict:/)
  assert.equal(Buffer.from(read('formal','artifacts/analyst/check.sql').data,'base64').toString(),'SELECT 1')
  assert.throws(()=>read('formal','../foreign.md'))
  assert.throws(()=>read('calculation','artifacts/analyst/check.sql'))
  verified=false
  assert.throws(()=>read('formal',out),/已撤销/)
})
