import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {receiveLocalDelivery, verifiedAdoptedMemoryIds, verifyDeliveryEvidence} from '../lib/delivery/delivery-evidence.mjs'
import {recordAcceptedMemoryUsage, setMemoryWeight, weightFor} from '../lib/recall/recall-scoring.mjs'

const scope={workspace_id:'studio',project_id:'p1',context_id:'C001'}
const id='business:["studio","native/00000000-0000-4000-a000-000000000001"]'
const archive='source-archive:demo:v001'
const usage=`## 已发布知识的使用
| ${id} | 范围 | 主题 | 链接 | 依据 | 采用 | 去重 |
| ${id} | 范围 | 主题 | 链接 | 依据 | 采用 | 去重 |
| ${archive} | 范围 | 主题 | 链接 | 依据 | 部分采用 | 不计 |
| source-archive:unseen:v001 | 范围 | 主题 | 链接 | 依据 | 未采用 | 不计 |`

test('正式交付从核验后的使用原件取得实际采用记录并核对可见范围',t=>{
  const task='T1', base='analysis-runs/'+task+'/'
  const files=new Map()
  const put=(ref,text)=>{
    const bytes=Buffer.from(text)
    files.set(base+ref,{base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')})
    return files.get(base+ref).sha256
  }
  const hash=put('report.md','已验收报告')
  const usagePath='artifacts/orchestrator/knowledge-usage.md'
  const usageHash=put(usagePath,usage)
  const prepare=(fingerprint,windows=false,modify=()=>{})=>{
    const path=name=>windows ? (base+name).replaceAll('/','\\') : base+name
    const report=path('report.md')
    const fingerprints={[report]:hash,...(fingerprint ? {[path(usagePath)]:fingerprint} : {})}
    const state={task_id:task,status:'completed',report:{[report]:hash},
      report_review:{status:'passed',reviewer:'验收人',report,fingerprints}}
    modify(state,report)
    put('state.json',JSON.stringify(state))
    return {kind:'formal',task_id:task,items:[],task_summary:{kind:'formal',task_id:task,
    review_status:'independent_reviewed',review_ref:base+'state.json',deliverables:[base+'report.md'],
    evidence:[...files].map(([ref,{sha256}])=>({ref,sha256}))},
    originals:[...files].map(([ref,{base64}])=>({ref,base64}))}
  }
  assert.deepEqual(verifyDeliveryEvidence(scope,prepare(usageHash,true)).adopted,[id])
  assert.deepEqual(verifyDeliveryEvidence(scope,prepare('f'.repeat(64),true)).adopted,[])
  for (const change of [
    s=>{s.report_review.status='failed'},
    s=>{s.report_review.reviewer=''},
    s=>{s.report_review.report=base+'../T1/report.md'},
    (s,key)=>{s.report[key]='0'.repeat(64)},
    (s,key)=>{s.report_review.fingerprints[key]='0'.repeat(64)},
    s=>{s.report[base+'report.md']='0'.repeat(64)},
    s=>{s.report_review.fingerprints[base+'report.md']='0'.repeat(64)},
  ]) assert.throws(()=>verifyDeliveryEvidence(scope,prepare(usageHash,true,change)),/正式报告与归档审核状态不符/)
  const request=prepare(usageHash)
  assert.deepEqual(verifiedAdoptedMemoryIds(usage,'studio'),[id])
  assert.deepEqual(verifiedAdoptedMemoryIds(usage,'studio',true),[id,archive])
  assert.deepEqual(verifyDeliveryEvidence(scope,request).adopted,[id])
  assert.deepEqual(verifyDeliveryEvidence(scope,prepare()).adopted,[])
  assert.deepEqual(verifyDeliveryEvidence(scope,prepare('f'.repeat(64))).adopted,[])
  assert.deepEqual(verifyDeliveryEvidence(scope,{...request,originals:request.originals.filter(
    row=>row.ref!==base+usagePath)}).adopted,[])
  const visibleDb=new MemoryDatabase(new DatabaseSync(':memory:'))
  const hiddenDb=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>{visibleDb.close();hiddenDb.close()})
  const receipt={receipt_id:'fixture',kind:'formal',task_id:task,task_summary:request.task_summary}
  const service=database=>({database,workflow:()=>receipt,resolve:()=>({}),
    layered:()=>({pages:database===visibleDb ? [{id}] : []}),
    sourceArchive:{deliveryDocument:()=>({}),saveDatabase:()=>{}}})
  receiveLocalDelivery(service(visibleDb),scope,request)
  receiveLocalDelivery(service(visibleDb),scope,request)
  receiveLocalDelivery(service(hiddenDb),scope,request)
  assert.equal(weightFor(service(visibleDb),id).uses,1)
  assert.equal(weightFor(service(hiddenDb),id).uses,0)
  request.originals.find(row=>row.ref===base+usagePath).base64=Buffer.from('篡改的使用记录').toString('base64')
  assert.throws(()=>verifyDeliveryEvidence(scope,request),/摘要/)
})

test('同一验收任务同一记忆只计一次，取消手动标记保留验收计数',t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const service={database}
  const receipt={kind:'formal',task_id:'T1',task_summary:{review_status:'independent_reviewed'}}
  recordAcceptedMemoryUsage(service,scope,receipt,[id,id])
  recordAcceptedMemoryUsage(service,scope,receipt,[id])
  recordAcceptedMemoryUsage(service,scope,{...receipt,task_id:'T2'},[id])
  recordAcceptedMemoryUsage(service,scope,{...receipt,task_id:'Z1',kind:'calculation'},[id])
  assert.equal(weightFor(service,id).uses,2)
  assert.equal(setMemoryWeight(service,id,{helpful:true},'本人').uses,3)
  assert.equal(setMemoryWeight(service,id,{helpful:false},'本人').uses,2)
})

test('团队回传数据库标识仍按当前范围规范化，同 UUID 不跨工作空间',()=>{
  const uuid='00000000-0000-4000-a000-000000000001'
  const own=JSON.stringify(['studio',uuid]), foreign=JSON.stringify(['other',uuid])
  const rows=[own,foreign,uuid].map(value=>'| '+value+' | 范围 | 主题 | 链接 | 依据 | 采用 | 标记 |')
  assert.deepEqual(verifiedAdoptedMemoryIds('## 已发布知识的使用\n'+rows.join('\n'),'studio'),
    [id,'business:'+JSON.stringify(['personal','personal/'+uuid])])
})
