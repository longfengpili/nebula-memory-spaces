import test from 'node:test'
import assert from 'node:assert/strict'
import {compactRecall, compactRecallLimit} from '../lib/recall/compact-recall.mjs'

test('精简结果按实际 UTF-8 字节限额，保留完整引文及历史版本',()=>{
  const first={id:'证据一',quote:'一段包含中文与转义字符 " 的完整原文',revision_id:'rev-2',source_request:{version:'2'}}
  const second={id:'证据二',quote:'超长'.repeat(8000),revision_id:'rev-3'}
  const result={scope:{project_id:'demo'},hits:[{id:'证据一',title:'指标标题',definition:'全文'.repeat(10000)}],
    evidence:{status:'sufficient',answer:'按证据计算',citations:[first,second]}}
  const resultCompact=compactRecall(result)
  assert.equal(resultCompact.scope.project_id,'demo')
  assert.equal(resultCompact.hits[0].id,'证据一')
  assert.deepEqual(resultCompact.evidence.citations,[first])
  assert.equal(resultCompact.evidence.answer,undefined)
  assert.equal(resultCompact.evidence.status,'incomplete')
  assert.equal(resultCompact.truncated,true)
  assert.ok(Buffer.byteLength(JSON.stringify(resultCompact))<=compactRecallLimit)
})

test('预算内保留已验证结论，普通检索保持原结果形状',()=>{
  const result={hits:[],evidence:{status:'sufficient',answer:'答复',citations:[{id:'x',quote:'原文'}]}}
  assert.equal(compactRecall(result).evidence.answer,'答复')
  assert.equal(compactRecall({hits:[]}).evidence,undefined)
  assert.equal(compactRecall({hits:[]}).truncated,false)
})
