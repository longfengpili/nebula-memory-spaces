import test from 'node:test'
import assert from 'node:assert/strict'
import {buildLexicalIndex} from '../lib/recall/project-lexical.mjs'
import {recallProject} from '../lib/recall/project-recall.mjs'
import {compactRecall} from '../lib/recall/compact-recall.mjs'

// Versioned synthetic corpus. Never read a production catalog.
const corpus = [
  ['east','east.order_di','订单汇总'], ['west','west.order_di','订单汇总'],
  ['active','daily.active_users','每日活跃用户'], ['ads','daily.ad_shows','广告展示次数']
]
const cases = [
  ['east.order_di',['east']], ['west.order_di',['west']],
  ['daily.active_users',['active']], ['daily.ad_shows',['ads']], ['订单汇总',['east','west']]
]
test('召回基准 v1，精确标识、双来源、排序及精简预算', t => {
  const pages = corpus.map(([path,title,definition])=>({level:'project',path,title,definition,
    concept_key:path,scope:'',versions:[],confirmed_at:'2026-01-01'}))
  const index=buildLexicalIndex(pages)
  const timings=[]
  let recall=0, precision=0, mrr=0, bytes=0
  for(const [query,expected] of cases){
    const start=performance.now()
    const hits=recallProject(index,pages,pages,{query},[['east','west','same']],pages,{universal:true})
      .hits.slice(0,2).map(({page})=>({id:page.path,title:page.title}))
    const compact=compactRecall({hits,next_context:'synthetic',
      evidence:{status:'sufficient',citations:hits.map(({id})=>({id})),answer:'sample'}})
    timings.push(performance.now()-start)
    bytes+=Buffer.byteLength(JSON.stringify(compact))
    assert.equal(compact.next_context,'synthetic')
    assert.deepEqual(compact.evidence.citations.map(c=>c.id),hits.map(h=>h.id))
    const ids=compact.hits.map(h=>h.id)
    const relevant=ids.filter(id=>expected.includes(id))
    const rank=ids.findIndex(id=>expected.includes(id))+1
    recall+=new Set(relevant).size/expected.length
    precision+=relevant.length/(ids.length||1)
    mrr+=rank ? 1/rank : 0
    assert.deepEqual([...ids].sort(),[...expected].sort(),query)
  }
  const n=cases.length
  t.diagnostic(JSON.stringify({version:1,k:2,recall:recall/n,precision:precision/n,mrr:mrr/n,
    meanMs:timings.reduce((a,b)=>a+b)/n,p95Ms:timings.sort((a,b)=>a-b)[Math.ceil(n*.95)-1],
    meanUtf8Bytes:bytes/n}))
  assert.equal(mrr/n,1)
})
