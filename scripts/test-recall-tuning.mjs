
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLexicalIndex } from '../lib/project-lexical.mjs'
import { recallProject } from '../lib/project-recall.mjs'

const note = (path,title,definition,extra={})=>({ path,title,definition,scope:'',aliases:[],versions:[],
  level:'project',confirmed_at:'2026-09-01', ...extra })

test('BM25F adds an independent tie-break score and preserves the exact-match tier',()=>{
  const pages=[
    note('b','周报','校核分母。'+('校核分母和流水。'.repeat(25))),
    note('a','漏斗操作说明','校核分母'),
    note('exact','校核分母',''),
  ]
  const index=buildLexicalIndex(pages)
  const set=new Set(pages)
  const classic=index.search('校核分母',set)
  const trial=index.search('校核分母',set,{ bm25f:true })
  assert.equal(trial[0].page.path,'exact')
  const secondary=trial.filter(hit=>!hit.exact)
  assert(secondary.length>=2)
  for (const hit of secondary) {
    assert(Number.isFinite(hit.order_score)&&hit.order_score>0)
    assert.equal(hit.score,classic.find(item=>item.page===hit.page).score)
  }
})

test('弱命中补查只在合格范围内召回样本量方法',()=>{
  const query='两个实验组对比均值，试验前要收集哪些参数？'
  const permitted=note('permitted','两组均值比较样本量估算','用两组均值比较样本量估算', { level:'personal' })
  const excluded=note('other','两组均值比较样本量估算','用两组均值比较样本量估算')
  const index=buildLexicalIndex([permitted,excluded])
  const result=recallProject(index,[permitted],[permitted,excluded],{query},[],[],{weakRetry:true})
  assert.deepEqual(result.hits.map(hit=>hit.page.path),['permitted'])
  assert.match(result.hits[0].reason,/弱命中补查.*样本量/)
  assert(result.analysis.weak_retry)
  const exact=recallProject(index,[permitted],[permitted],{query:'S000031/v002'},[],[],{weakRetry:true})
  assert.equal(exact.hits.length,0)
  assert.equal(exact.analysis,undefined)
})
