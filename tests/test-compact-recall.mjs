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

test('精简 SQL 证据保留完整字段血缘、原件位置和候选',()=>{
  const source_file={archive_id:'source-archive:S000044:v002',index:0,name:'sample.sql',sha256:'a'.repeat(64)}
  const sql_lineage={target:{table:'casual.ads_sample',column:'total'},expression:'SUM(event_count)',
    sources:[{table:'casual.dws_sample',column:'event_count',evidence:'missing'}]}
  const evidence={status:'partial',answer:'已核对 ADS 字段表达式',gap:'存在多个 DWS 脚本',sql_lineage,
    citations:[{source_file,line_start:4,line_end:4,quote:'SUM(event_count)'}],
    candidates:[{source_file,line_start:8,line_end:8,field:'casual.dws_sample.event_count'}]}
  const compact=compactRecall({hits:[],evidence})
  assert.deepEqual(compact.evidence,evidence)
  assert.equal(compact.truncated,false)
})

test('精简 SQL 候选超预算时只保留完整候选并标注证据未完成',()=>{
  const candidate={source_file:{archive_id:'source-archive:S000044:v002',index:0,name:'sample.sql'}}
  const oversized={source_file:{...candidate.source_file,name:'路径'.repeat(6000)}}
  const evidence={status:'insufficient',answer:'答复',gap:'存在多个候选',citations:[],candidates:[candidate,oversized]}
  const compact=compactRecall({hits:[],evidence})
  assert.equal(compact.evidence.status,'incomplete')
  assert.equal(compact.evidence.reason,'response_budget')
  assert.equal(compact.evidence.answer,undefined)
  assert.deepEqual(compact.evidence.candidates,[candidate])
  assert.equal(compact.truncated,true)
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<=compactRecallLimit)
})

test('长标题和证据挤占预算时按排名保留命中标识',()=>{
  for (const [length,quoteLength] of [[129,0],[140,300],[5000,300]]) {
    const hits=Array.from({length:30},(_,i)=>({
      id:'h'+(i+1),score:30-i,title:'中'.repeat(i===29 ? 5 : length)
    }))
    const evidence=quoteLength ? {status:'sufficient',citations:[
      {quote:'证'.repeat(quoteLength),revision_id:'rev-2',source_request:{version:'2'}}
    ]} : undefined
    const compact=compactRecall({hits,evidence})
    assert.deepEqual(compact.hits.map(hit=>hit.id),hits.map(hit=>hit.id))
    assert.deepEqual(compact.evidence,evidence)
    assert.equal(compact.truncated,true)
    assert.ok(Buffer.byteLength(JSON.stringify(compact))<=compactRecallLimit)
  }
})

test('标题超限时保留整组版本字段，标识超限时停止追加',()=>{
  const version={revision_id:'rev-2',revision_number:2,versions:['1','2'],
    validity:{from:'2026-01-01'},source_request:{version:'2'}}
  const hits=[{id:'first',...version,title:'长'.repeat(5000)},
    {id:'大'.repeat(5000)},{id:'last'}]
  const compact=compactRecall({hits})
  assert.deepEqual(JSON.parse(JSON.stringify(compact.hits)),[{id:'first',...version}])
  assert.equal(compact.truncated,true)
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<=compactRecallLimit)
})

test('恰好达到字节上限的命中无需截断',()=>{
  const hit={id:'a',title:''}
  const base=compactRecall({hits:[hit]})
  hit.title='x'.repeat(compactRecallLimit-Buffer.byteLength(JSON.stringify(base)))
  const compact=compactRecall({hits:[hit]})
  assert.equal(Buffer.byteLength(JSON.stringify(compact)),compactRecallLimit)
  assert.equal(compact.truncated,false)
})

test('版本组超限时仅保留标识，没有 id 时使用路径',()=>{
  const hits=[{id:'a',revision_id:'rev-1',versions:['长'.repeat(5000)]},
    {path:'b',title:'长'.repeat(5000)}]
  const compact=compactRecall({hits})
  assert.deepEqual(JSON.parse(JSON.stringify(compact.hits)),[{id:'a'},{path:'b'}])
  assert.equal(compact.truncated,true)
})

test('证据状态超限时仍在预算内标明证据不完整',()=>{
  const compact=compactRecall({evidence:{status:'长'.repeat(5000)},hits:[]})
  assert.equal(compact.truncated,true)
  assert.equal(compact.evidence.status,'incomplete')
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<=compactRecallLimit)
})

test('核验建议按最终字节限额保留、降级或省略，不挤占完整引文与命中',()=>{
  const size=x=>Buffer.byteLength(JSON.stringify(x))
  const hit={id:'甲',revision_id:'rev',title:''}
  const evidence={status:'sufficient',citations:[{id:'甲',quote:'完整引文'}]}
  const advice={next_action:'verify',reason:'weak',level:'recommended',adoption_allowed:false}
  const result={hits:[hit],evidence,verification:{...advice,message:'中文🚀'}}
  const before=compactRecall(result)
  hit.title='x'.repeat(compactRecallLimit-size(before))
  const exact=compactRecall(result)
  assert.equal(size(exact),compactRecallLimit)
  assert.deepEqual(exact.verification,result.verification)
  assert.equal(exact.truncated,false)
  hit.title+='字'
  const reduced=compactRecall(result)
  assert.deepEqual(reduced.verification,advice)
  assert.equal(reduced.truncated,true)
  hit.title+='x'.repeat(compactRecallLimit-size(compactRecall({hits:[hit],evidence})))
  const omitted=compactRecall(result)
  assert.equal(omitted.verification,undefined)
  assert.equal(omitted.truncated,true)
  for(const response of [reduced,omitted]){
    assert.ok(size(response)<=compactRecallLimit)
    assert.equal(response.hits[0].revision_id,'rev')
    assert.deepEqual(response.evidence.citations,evidence.citations)
  }
})

test('精简预算始终保留争议、强制核验及治理不可用信号',()=>{
  const hits=[{id:'top',revision_id:'v1',title:'x'.repeat(12100)}]
  const evidence={status:'sufficient',citations:[{id:'top',quote:'完整证据'}]}
  for (const [level,reason] of [['disputed','conflict'],['required','requested'],['none','unavailable']]) {
    const safety={next_action:'review',level,reason,adoption_allowed:false}
    const compact=compactRecall({hits,evidence,verification:{...safety,message:'大'.repeat(6000)}})
    assert.deepEqual(compact.verification,safety)
    assert.equal(compact.hits[0].revision_id,'v1')
    assert.deepEqual(compact.evidence.citations,evidence.citations)
    assert.ok(Buffer.byteLength(JSON.stringify(compact))<=compactRecallLimit)
  }
})
