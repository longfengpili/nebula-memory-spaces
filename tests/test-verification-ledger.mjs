import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {issueProof,registerRequirement,readProof,checkAdoption} from '../lib/wiki/verification-ledger.mjs'

test('核验回执绑定结论、身份、范围、任务与版本',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'verification-'))
  const database=MemoryDatabase.prepare(root),service={database}
  t.after(()=>{database.close();fs.rmSync(root,{recursive:true,force:true})})
  const put=body=>database.putMemory({id:'test',owner_level:'personal',entry_type:'memory',status:'published',title:'指标',body})
  put('原文')
  const input={query:'核对原文',task_id:'a'}
  const result={hits:[{path:'personal/test'}],evidence:{answer:'结论',status:'sufficient',citations:[{path:'personal/test',quote:'原文'}]}}
  input.requirement_id=database.transaction(()=>registerRequirement(service,input,result))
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
  assert.equal(database.db.prepare('select count(*) n from verification_receipts').get().n,1)
  put('新正文')
  assert.equal(readProof(service,get).status,'stale')
  assert.throws(()=>check())
})
