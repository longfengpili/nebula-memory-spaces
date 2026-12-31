import test from 'node:test'
import assert from 'node:assert/strict'
import {guardCapture,memoryIntent} from '../lib/decisions/intent.mjs'

test('临时要求、偏好和禁止保存不能混入正式交付',()=>{
  for(const [value,expected] of [['这次报告不用图表','task'],['以后周报写三条','preference'],['不要保存地址','private']]){
    assert.equal(memoryIntent(value),expected)
    assert.throws(()=>guardCapture({definition:value}))
  }
  guardCapture({definition:'指标按本次登录时间分组'})
})

import {usagePolicy,selectContext} from '../lib/decisions/context.mjs'
test('条件和按需画像只在已有权限内选择，保留冲突',()=>{
  const g={personal:[{id:'a',usage_policy:{key:'layout'}},{id:'rule'}],conflicts:[1],
    workspace:[{id:'b',usage_policy:usagePolicy({mode:'conditional',domains:['design'],key:'layout'})}],
    project:[{id:'c',usage_policy:{mode:'on_demand',key:'layout'}}]}
  const r=selectContext(g,{domains:['design'],requested:['other']})
  assert.deepEqual(r.personal,[{id:'rule'}])
  assert.deepEqual(r.workspace,g.workspace)
  assert.deepEqual(r.conflicts,[1])
  assert.deepEqual(selectContext(g,{domains:['design'],requested:['c']}).workspace,[])
  assert.throws(()=>usagePolicy({mode:'conditional',domains:[]}))
})

import {usageTrace} from '../lib/decisions/context.mjs'
test('候选、精简返回、阅读、输入与任务回执分别取证',()=>{
  const row={hits:[{id:'a'},{id:'b'}],replay:{compact:true,returned:{hits:[{id:'b'}]}}}
  assert.equal(usageTrace(row).task_matches,null)
  row.evidence={trace:{reads:[{id:'a'}],model_steps:[{sent:false,document_numbers:[1]}]}}
  assert.equal(usageTrace(row).model_documents,null)
  row.evidence.trace.model_steps.push({sent:true,document_numbers:[1]})
  assert.deepEqual(usageTrace(row,['a','b']).task_matches,['b'])
  assert.equal(usageTrace(row).model_documents,1)
})
