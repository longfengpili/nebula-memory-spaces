import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildLexicalIndex, LexicalIndexCache } from '../lib/recall/project-lexical.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { recallProject } from '../lib/recall/project-recall.mjs'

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

test('词法缓存按字节逐出旧语料，超预算的单组仍按完整语料计算',()=>{
  const small = [note('a','校核分母','口径和分母')]
  const other = [note('b','校核分母','另一条口径和分母')]
  const large = [note('c','校核分母','口径和分母'.repeat(1000)),...small]
  const search = (index,pages)=>index.search('校核分母',new Set(pages),{bm25f:true})
  const measure = new LexicalIndexCache()
  measure.index('a',small)
  measure.index('b',other)
  const budget = measure.usage().corpusBytes - 1
  const cache = new LexicalIndexCache({corpusBytes:budget})
  cache.index('a',small)
  cache.index('b',other)
  assert.equal(cache.usage().corpora,1)
  assert(cache.usage().corpusBytes <= budget)
  assert.deepEqual(search(cache.index('large',large),large),search(buildLexicalIndex(large),large))
  assert.equal(cache.usage().corpora,1)
  assert.deepEqual(search(cache.index('a',small),small),search(buildLexicalIndex(small),small))
  assert.equal(cache.usage().corpora,1)
})

test('弱命中补查只在合格范围内召回样本量方法',()=>{
  const query='两个实验组对比均值，试验前要收集哪些参数？'
  const permitted=note('permitted','两组均值比较样本量估算','用两组均值比较样本量估算', { level:'personal' })
  const excluded=note('other','两组均值比较样本量估算','用两组均值比较样本量估算')
  const index=buildLexicalIndex([permitted,excluded])
  const result=recallProject(index,[permitted],[permitted,excluded],{query},[],[],{weakRetry:true})
  assert.deepEqual(result.hits.map(hit=>hit.page.path),['permitted'])
  assert.match(result.hits[0].reason,/弱命中补查.*样本量/)
  assert.deepEqual(result.analysis.weak_retry.queries,['样本量估算'])
  assert.equal(result.analysis.weak_retry.added,1)
  const exact=recallProject(index,[permitted],[permitted],{query:'S000031/v002'},[],[],{weakRetry:true})
  assert.equal(exact.hits.length,0)
  assert.equal(exact.analysis,undefined)
})

test('补查第二个词能提升原命中，拒绝无均值条件和范围外的候选',()=>{
  const query='两组均值差异检验需要哪些参数'
  const target=note('target','连续型指标两组均值实验的样本量输入','均值差异可用于检验，样本量参数包括标准差和效应量')
  const proportion=note('proportion','两组比例实验的样本量输入','二项分布')
  const outside=note('outside','均值试验样本量输入','另一项目')
  const index=buildLexicalIndex([target,proportion,outside])
  assert.equal(index.search(query,new Set([target]))[0]?.quality,2)
  const result=recallProject(index,[target,proportion],[target,proportion,outside],{query},[],undefined,{weakRetry:true})
  assert.deepEqual(result.analysis.weak_retry, {
    query:'样本量输入',queries:['样本量估算','样本量输入'],
    reason:'弱命中补查：两组均值比较 · 样本量输入', returned:1,added:0
  })
  assert.deepEqual(result.hits.map(hit=>[hit.page.path,hit.quality]),[['target',4]])
})

test('业务日期检索含边界日，历史口径仍可查，缺依据的结果单列',()=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-recall-tuning-'))
  const service = new ProjectMemory(root)
  const old=note('old','漏斗口径','上一版定义', { superseded_by:'new', versions:['v1'],
    validity:{ from:'2026-08-01', to:'2026-10-01', evidence:'会议记录 A' } })
  const current=note('new','漏斗口径','现行定义', { versions:['v2'],
    validity:{ from:'2026-10-01', to:null, evidence:'会议记录 B' } })
  const unknown=note('unknown','漏斗口径','尚未登记生效时间')
  const invalid=note('invalid','漏斗口径','缺少依据', { validity:{from:'2026-09-01'} })
  const pages=[old,current,unknown,invalid]
  const lookup=input=>service.searchPages({query:'漏斗口径',...input},
    {scope:{},pages,native:true,relationEdges:[]},{pages,review:[]})
  assert.deepEqual(lookup({as_of:'2026-09-30'}).hits.map(hit=>hit.path),['old'])
  const boundary=lookup({query:'2026年10月1日生效的漏斗口径'})
  assert.deepEqual(boundary.hits.map(hit=>hit.path),['new'])
  assert.match(boundary.recall.time[0].reason,/2026-10-01.*会议记录 B/)
  assert.deepEqual(boundary.validity_unverified.map(hit=>hit.path).sort(),['invalid','unknown'])
  assert.deepEqual(lookup({as_of:'2026-10-02',version:'v1'}).hits,[])
  assert.deepEqual(lookup({version:'v1'}).hits.map(hit=>hit.path),['old'])
  assert.throws(()=>lookup({as_of:'2026-02-30'}),/业务日期/)
})

test('关系扩散按意图和边类型选择最强路径，保持两跳与范围边界',()=>{
  const pages=[note('seed','专用统计口径',''),
    ...['generic','update','middle','second','outside','third'].map(path=>note(path,path,'归档文档'))]
  const candidates=pages.filter(page=>page.path!=='outside')
  const edges=[
    ['seed','generic','related'], ['seed','update','update'], ['seed','middle','source'],
    ['seed','second','related'], ['middle','second','reference'], ['second','third','related'],
    ['seed','outside','update'], ['outside','third','source']
  ]
  const index=buildLexicalIndex(pages)
  const lookup=query=>recallProject(index,candidates,pages,{query},edges).hits
  const standard=lookup('专用统计口径')
  assert(standard.findIndex(hit=>hit.page.path==='middle')<standard.findIndex(hit=>hit.page.path==='update'))
  const comparison=lookup('专用统计口径版本差异')
  assert(comparison.findIndex(hit=>hit.page.path==='update')<comparison.findIndex(hit=>hit.page.path==='middle'))
  const second=standard.find(hit=>hit.page.path==='second')
  assert.deepEqual(second.graph_path,['seed','middle','second'])
  assert.deepEqual(second.graph_edges,['source','reference'])
  assert(!standard.some(hit=>hit.page.path==='outside'))
  assert.deepEqual(standard.find(hit=>hit.page.path==='third').graph_path,['seed','second','third'])
})
