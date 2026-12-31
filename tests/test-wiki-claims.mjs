import test from 'node:test'
import assert from 'node:assert/strict'
import {parseClaims,assessClaims} from '../lib/wiki/claims.mjs'
const a={id:'C1',text:'定义',required:true,cites:['1.1'],depends_on:[]}
const b={...a,id:'C2',text:'计算',depends_on:['C1']}
const ok={id:a.id,required:true,status:'verified',gap:''}
const refs=new Set(a.cites)
test('逐项核验拒绝伪造段号、重复、循环和漏审',()=>{
  for(const rows of [[b],[a,a],[{...a,cites:['3.1']}],[{...a,required:false}]])
    assert.throws(()=>parseClaims(rows,refs))
  assert.throws(()=>assessClaims([a,b],[ok,ok],1))
  const result=assessClaims(parseClaims([a,b],refs),[{...ok,status:'missing'},{...ok,id:b.id}],1)
  assert.deepEqual(result.map(c=>c.status),['missing','missing'])
})

import {claimOutcome} from '../lib/wiki/claims.mjs'
test('局部拒绝不删除已核验项，必要项缺失不能通过，冲突取消依赖',()=>{
  const draft={citations:[{ref:'1.1'},{ref:'2.1'}]}
  const items=[{...a,status:'verified'},{...b,cites:['2.1'],status:'missing',gap:'未定义'}]
  const r=claimOutcome(draft,{supported:true,items},null,1)
  assert.equal(r.status,'partial')
  assert.equal(r.answer,a.text)
  assert.deepEqual(r.citations,[{ref:'1.1'}])
  assert.equal(claimOutcome(draft,{supported:true,items:[items[0],{...items[1],required:false}]},null,1).status,'sufficient')
  assert.equal(claimOutcome(draft,{supported:true,items:[items[0]]},r,2).status,'partial')
  const conflict=claimOutcome(draft,{supported:true,items:[{...a,status:'conflict'},{...b,status:'verified'}]},r,2)
  assert.deepEqual(conflict.citations,[])
})
