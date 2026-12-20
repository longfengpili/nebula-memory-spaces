import test from 'node:test'
import assert from 'node:assert/strict'
import { planRecall } from '../lib/recall/universal-query.mjs'
import { understandQuery } from '../lib/recall/retrieval-query.mjs'

test('默认兼容，改写保留项目、人群、限定与原问',()=>{
  for(const query of ['DAU 如何核验','我喜欢什么样的界面','v2.3 进度','某产品 首日新增用户展示怎么算']){
    assert.deepEqual(planRecall(query),understandQuery(query))
    const result=planRecall(query,{universal:true})
    assert.ok(result.variants.length<=3)
    assert.deepEqual(result.variants[0],understandQuery(query).variants[0])
  }
  assert.equal(planRecall('首日新增用户展示怎么算',{universal:true}).understanding.subject,'首日新增用户展示')
  assert.equal(planRecall('界面设计有什么要求',{universal:true}).understanding.task,'偏好')
  assert.equal(planRecall('DAU 如何验证',{universal:true}).understanding.subject,'dau')
})
test('标识与来源不扩写',()=>{
  for(const query of ['da.example_di.a','money.example_di.a','S123456/v003','2026-01-01 对账步骤','次日留存怎么算']){
    assert.deepEqual(planRecall(query,{universal:true}).variants,understandQuery(query).variants)
  }
})

import {buildLexicalIndex} from '../lib/recall/project-lexical.mjs'
import {recallProject} from '../lib/recall/project-recall.mjs'
test('过滤精确标识的图邻居，明确要求最近收录时按日期',()=>{
  const pages=['east','west'].map((schema,i)=>({level:'project',path:schema,title:schema+'.order_di',
    concept_key:schema,scope:'',definition:'订单汇总',versions:[],confirmed_at:'2026-01-0'+(i+1)}))
  const search=(query,recent=false)=>recallProject(buildLexicalIndex(pages),pages,pages,{query,recent},
    [['east','west','same']],pages,{universal:true}).hits
  assert.deepEqual(search('east.order_di').map(hit=>hit.page.path),['east'])
  assert.equal(search('订单汇总',true)[0].page.path,'west')
  assert.ok(search('订单汇总')[0].ranking.内容>0)
})

import { contextualize } from '../lib/recall/query-context.mjs'
test('上下文绑定成员授权、项目、目录、任务和页签，过期、多主题、无命中不继承',()=>{
  const service={},settings={universal:true}
  const scope={workspace_id:'a',project_id:'p',context_id:'c',task_id:'t',session_id:'s'}
  const run=(query,changes={},who='alice',at=0)=>contextualize(service,{...scope,query,...changes},settings,who,at)
  const first=run('日活怎么算')
  const query_context=first.finish({hits:[{}]}).next_context
  assert.equal(run('怎么核验',{query_context}).input.query,'日活 怎么核验')
  assert.equal(run('付费怎么算',{query_context}).input.query,'付费怎么算')
  for(const key of Object.keys(scope))assert.throws(()=>run('怎么核验',{query_context,[key]:'other'}))
  assert.throws(()=>run('怎么核验',{query_context},'bob'))
  assert.throws(()=>run('怎么核验',{query_context},'alice',1800000))
  assert.ok(!run('日活和付费').finish({hits:[{}]}).next_context)
  assert.ok(!first.finish({hits:[]}).next_context)
})
