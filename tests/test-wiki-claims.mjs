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
