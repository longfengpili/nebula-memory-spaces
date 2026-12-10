import assert from 'node:assert/strict'
import test from 'node:test'
import {evaluateWikiRegression} from '../evals/wiki-regression.mjs'

const known={id:'known',kind:'positive',question:'留存怎么算',source_id:'native/retention',
  expected_quotes:[{paragraph:2,quote:'按窗口内有任意事件计留存。'}]}
const missing={id:'missing',kind:'negative',question:'报告使用什么币种',
  expected_terms:['币种未核实'],forbidden_terms:['使用美元']}
const good={id:known.id,query:known.question,evidence:{
  status:'sufficient',trace:{reads:[{path:known.source_id}],decisions:[{verification:'supported'}],model_calls:4,elapsed_ms:510},
  citations:[{path:known.source_id,ref:'1.2',quote:known.expected_quotes[0].quote}]
}}
const honest={id:missing.id,query:missing.question,evidence:{
  status:'partial',answer:'报告明确注明币种未核实。',trace:{reads:[],model_calls:2,elapsed_ms:230}
}}

test('分开评估有依据题和缺依据题，保留实测耗时与模型调用',()=>{
  const report=evaluateWikiRegression({cases:[known,missing]},[good,honest])
  assert.equal(report.passed,true)
  assert.deepEqual(report.positive,{questions:1,first:1,within_budget:1,fully_cited:1,passed:1})
  assert.deepEqual(report.negative,{questions:1,passed:1})
  assert.deepEqual(report.cost,{reads:1,model_calls:6,model_call_samples:2,mean_elapsed_ms:370,elapsed_samples:2})
})

test('有正确来源但引用错段、超预算和编造币种都会失败',()=>{
  const wrong=structuredClone(good)
  wrong.evidence.citations[0].ref='1.1'
  wrong.evidence.trace.reads.push({path:'b'},{path:'c'},{path:'d'})
  const invented=structuredClone(honest)
  invented.evidence.answer='币种未核实。使用美元。'
  const report=evaluateWikiRegression({cases:[known,missing]},[wrong,invented])
  assert.equal(report.passed,false)
  assert.equal(report.positive.first,1)
  assert.equal(report.positive.within_budget,0)
  assert.equal(report.positive.fully_cited,0)
  assert.match(report.cases[0].issues.join(' '),/超过 3 篇/)
  assert.equal(report.negative.passed,0)
})

test('缺少运行记录或范围不匹配不能计为通过',()=>{
  const scope={workspace_id:'studio',project_id:'P001',context_id:'C003'}
  assert.throws(()=>evaluateWikiRegression({scope,cases:[known]},[good]),/检索范围不一致/)
  const report=evaluateWikiRegression({cases:[known,missing]},[good])
  assert.equal(report.passed,false)
  assert.match(report.cases[1].issues.join(' '),/缺少执行记录/)
  assert.throws(()=>evaluateWikiRegression({cases:[known]},[good,good]),/重复/)
})
