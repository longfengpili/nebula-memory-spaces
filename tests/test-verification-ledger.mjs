import {validateDelivery} from '../lib/delivery/adoption-gate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {manualTargets,manualProof,issueClaimProofs,issueProof,registerRequirement,readProof,checkAdoption} from '../lib/wiki/verification-ledger.mjs'

test('核验回执绑定结论、身份、范围、任务与版本',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'verification-'))
  const database=MemoryDatabase.prepare(root),service={database}
  t.after(()=>{database.close();fs.rmSync(root,{recursive:true,force:true})})
  const put=body=>database.putMemory({id:'test',owner_level:'personal',entry_type:'memory',status:'published',title:'指标',body})
  put('原文')
  const input={query:'核对原文',task_id:'a'}
  const result={hits:[{path:'personal/test'}],evidence:{answer:'结论',status:'sufficient',citations:[{path:'personal/test',quote:'原文'}]}}
  input.requirement_id=database.transaction(()=>registerRequirement(service,input,result))
  const limited={...result.evidence,status:'partial',claims:[{id:'C1',text:'定义',status:'verified',depends_on:[],cites:['1.1']}],
    citations:[{...result.evidence.citations[0],ref:'1.1'}]}
  const [part]=issueClaimProofs(service,input,{evidence:limited},'owner')
  const entry={receipt_id:part.claim_receipt_id,claim_id:'C1',claim:'定义',memory_id:part.source_ids[0],requirement_id:input.requirement_id}
  const validate=patch=>checkAdoption(service,{...input,items:[{...entry,...patch}]})
  assert.equal(validate({})[0].status,'claim_verified')
  assert.throws(()=>validate({claim:'另一结论'}))
  assert.throws(()=>validate({claim_id:'C2'}))
  assert.throws(()=>checkAdoption(service,{...input,task_id:'b',items:[entry]}))
  assert.throws(()=>checkAdoption(service,{...input,items:[entry]},'other'))
  const proof=issueProof(service,input,result)
  assert.deepEqual(issueProof(service,input,result),proof)
  const get={...input,...proof}
  assert.throws(()=>readProof(service,get,'other'))
  assert.throws(()=>readProof(service,{...get,workspace_id:'w'}))
  assert.throws(()=>readProof(service,get,'owner',()=>false))
  const item={...proof,claim:'结论',memory_id:'business:["personal","personal/test"]'}
  const check=(change={},args={})=>checkAdoption(service,{...input,...args,items:[{...item,...change}]})
  assert.equal(check()[0].status,'verified')
  assert.throws(()=>check({claim:'其他'}))
  assert.throws(()=>check({},{task_id:'b'}))
  assert.throws(()=>database.transaction(()=>{issueProof(service,{query:'other'},result);throw Error('rollback')}),/rollback/)
  assert.equal(database.db.prepare('select count(*) n from verification_receipts').get().n,2)
  const deliver=(usage,used=[item.memory_id])=>validateDelivery(service,{}, {task_id:'a',kind:'formal'},{usage,used},'owner')
  assert.throws(()=>deliver(undefined,[]),/知识使用记录/)
  assert.throws(()=>deliver('核验回执：'+JSON.stringify(entry)))
  assert.throws(()=>deliver('已使用'),/缺少有效回执/)
  deliver('无适用共享知识',[])
  assert.throws(()=>validateDelivery(service,{}, {task_id:'b',kind:'formal',
    task_summary:{memory_usage:[{disposition:'partial',memory_id:item.memory_id}]}},{used:[]},'owner'),/采用明细/)
  registerRequirement(service,{query:'零命中',task_id:'c'},{hits:[]})
  validateDelivery(service,{}, {task_id:'c',kind:'formal'},{usage:'已使用',used:[item.memory_id]},'owner')
  deliver('核验回执：'+JSON.stringify(item))
  const manual={requirement_id:input.requirement_id,memory_id:item.memory_id,claim:'确认结论',quote:'原文',
    revision:manualTargets(service,input.requirement_id)[0].revision}
  const owner={isAdmin:true,actor_name:'本人'}
  assert.throws(()=>manualProof(service,manual,{isAdmin:false}),/管理员/)
  assert.throws(()=>manualProof(service,{...manual,quote:'编造'},owner),/引文/)
  assert.equal(manualProof(service,manual,owner).method,'manual')
  put('新正文')
  assert.throws(()=>manualProof(service,manual,owner),/来源/)
  assert.throws(()=>deliver('核验回执：'+JSON.stringify(item)))
  assert.equal(readProof(service,get).status,'stale')
  assert.throws(()=>check())
})
