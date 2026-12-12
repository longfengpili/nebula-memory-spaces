import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relationCandidateId } from '../lib/relations/relation-inspection.mjs'
import { adviceSnapshot, buildAdviceCandidate, readAdviceQuotes, revalidateAdvicePair } from '../lib/relations/relation-ai-advice.mjs'

const scope = { workspace_id:'studio',project_id:'P000001',context_id:'C001' }
const endpoints = [
  { id:'project:a',revision:'a-1',body:'首日取新增用户。次日另行统计。' },
  { id:'project:b',revision:'b-1',body:'每日取活跃用户。排除测试账号。' }
]

test('同项目新增匹配的快照同时绑定范围、端点修订和已有关系', ()=>{
  const snapshot = adviceSnapshot(scope,endpoints,null)
  const read = (pairScope, nodes=endpoints, existing=null)=>{
    const current = { endpoints:nodes,existing,snapshot:adviceSnapshot(pairScope,nodes,existing) }
    return ()=>current
  }
  const job = { task:'match_new',snapshot }
  const available = ()=>true
  assert.deepEqual(revalidateAdvicePair(job,available,read(scope)),read(scope)())
  assert.equal(revalidateAdvicePair(job,available,read({...scope,context_id:'C002'})),null)
  assert.equal(revalidateAdvicePair(job,available,read(scope,[{...endpoints[0],revision:'a-2'},endpoints[1]])),null)
  assert.equal(revalidateAdvicePair(job,available,read(scope,endpoints,{from:endpoints[0].id,to:endpoints[1].id,type:'related'})),null)
  assert.equal(revalidateAdvicePair(job,()=>false,()=>assert.fail('不可用范围不应再读端点')),null)
  assert.equal(revalidateAdvicePair(job,available,()=>{ throw new Error('项目范围内的记忆不可用') }),null)
  assert.throws(()=>revalidateAdvicePair(job,available,()=>{ throw new Error('暂时无法读取存储') }),/无法读取存储/)
})

test('连续原文按端点核对，候选保留原有修订、证据和去重标识', ()=>{
  const input = { ...scope,task:'match_new',action:'add',type:'difference' }
  const excerpts = readAdviceQuotes(endpoints,{ from:' 新增用户 ',to:'活跃用户。排除' })
  assert.throws(()=>readAdviceQuotes(endpoints,{from:'新增用户。另行',to:'活跃用户'}),/对应记忆原文/)
  assert.throws(()=>readAdviceQuotes(endpoints,{from:'活跃用户',to:'新增用户'}),/对应记忆原文/)
  const candidate = buildAdviceCandidate(input,endpoints,null,undefined,'分母口径不同',excerpts)
  assert.deepEqual(candidate.revisions,{from:'a-1',to:'b-1'})
  assert.deepEqual(candidate.ai,{task:'match_new',action:'add',reason:'分母口径不同',
    context_id:scope.context_id,quotes:{from:'新增用户',to:'活跃用户。排除'}})
  assert.equal(candidate.evidence,'巡检 Agent 提交了待核对的 AI 建议')
  assert.equal(candidate.id,relationCandidateId(candidate))
})
