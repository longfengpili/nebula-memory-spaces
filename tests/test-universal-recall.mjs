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
  const fragment='需要考虑  并不是所有的用户都有end'
  assert.throws(()=>run(fragment),/请补充/)
  assert.equal(run(fragment,{query_context}).input.query,'日活 '+fragment)
  assert.equal(run('付费怎么算',{query_context}).input.query,'付费怎么算')
  for(const key of Object.keys(scope))assert.throws(()=>run('怎么核验',{query_context,[key]:'other'}))
  assert.throws(()=>run('怎么核验',{query_context},'bob'))
  assert.throws(()=>run('怎么核验',{query_context},'alice',1800000))
  assert.ok(!run('日活和付费').finish({hits:[{}]}).next_context)
  assert.ok(!first.finish({hits:[]}).next_context)
})

test('通用召回按 explain 控制排序解释，与追问继承开关无关',()=>{
  const hits=[{id:'b',score:9},{id:'a',score:5}]
  const ranked=hits.map(hit=>({...hit,ranking:{内容:hit.score}}))
  for(const inherit of [true,false]){
    for(const explain of [true,false,'false']){
      const args={query:'日活怎么算',explain}
      const {finish}=contextualize({},args,{universal:true,inherit},'alice')
      const result=finish({hits:structuredClone(ranked)})
      assert.deepEqual(result.hits,explain===true?ranked:hits,JSON.stringify({inherit,explain}))
      if(inherit)assert.ok(result.next_context)
      else assert.ok(!Object.hasOwn(result,'next_context'))
    }
  }
})

test('日活别名保留原问，按计算和排查区分，限定主题不缩成泛指标',()=>{
  for(const [query,task] of [
    ['日活跃用户数的计算公式','计算'],['日活用户数分母与去重','计算'],
    ['日活对不齐怎么排查','检查'],['每日活跃用户数怎么去重','计算'],
    ['日活数据不一致如何核验','检查'],['请问日活用户数如何统计','计算']
  ]){
    const plan=planRecall(query,{universal:true})
    assert.equal(plan.understanding.task,task)
    assert.deepEqual(plan.variants[0],understandQuery(query).variants[0])
    assert.ok(plan.variants.some(item=>item.text==='dau'),query)
    assert.ok(plan.variants.length<=3)
  }
  for(const query of ['日活分桶怎么算','首日活跃用户数','周日活动安排','日活用户数占比','日活与月活区别',
    '日活跃用户数 SQL 原件','money.dws_users_di 日活用户数','日活用户数 S000001']){
    assert.ok(!planRecall(query,{universal:true}).variants.some(v=>v.text==='dau'),query)
  }
  assert.deepEqual(planRecall('日活怎么算',{universal:true,understand:false}),understandQuery('日活怎么算'))
})

test('指标定义优先于衍生分组，同一套规则支持仅中文的正文',()=>{
  const pages=[
    ['日活分桶','粒度与计算口径：按天分桶。'],
    ['经营指标汇总','DAU 统计有有效事件的独立用户。'],
    ['日活核验步骤','核对双方 DAU。']
  ].map(([title,definition],i)=>({path:'p'+i,level:'company',title,definition,scope:'',concept_key:'p'+i}))
  function run(query,items){
    return recallProject(buildLexicalIndex(items),items,items,{query},[],items,{universal:true}).hits[0].page.path
  }
  assert.equal(run('日活怎么算',pages),'p1')
  assert.equal(run('日活分桶怎么算',pages),'p0')
  assert.equal(run('日活如何核验',pages),'p2')
  const chinese=pages.map(p=>({...p,definition:p.definition.replace('DAU','日活')}))
  assert.equal(run('日活怎么算',chinese),'p1')
  assert.equal(run('日活的计算公式',chinese),'p1')
})

test('多个英文名称都完整命中标题才给予标题权重',()=>{
  const pages=[
    ['项目清单','SDK 事件日志等级需要核对。'],
    ['Unity SDK 调用规范与日志等级','客户端事件处理。'],
    ['Unity SDKPlus 事件清单','SDK 也可记录日志等级。']
  ].map(([title,definition],i)=>({path:'p'+i,level:i?'company':'project',title,definition,scope:'',concept_key:'p'+i}))
  const result=recallProject(buildLexicalIndex(pages),pages,pages,{query:'Unity SDK 事件日志等级'},[],pages,{universal:true})
  assert.equal(result.hits[0].page.path,'p1')
  assert.ok(result.hits.some(h=>h.page.path==='p2'))
})

test('增强表达仅补充允许的候选，保护 SQL 标识，条件不单独召回',async()=>{
  const {addDescriptorHits,sourceKey}=await import('../lib/recall/universal-ranking.mjs')
  const page={path:'native/id'},denied={path:'native/other'}
  const scope={workspace_id:'w'}
  const descriptions=new Map([page,denied].map(p=>[sourceKey(p,'w'),{payload:{
    synonyms:['出勤人数','da.ads_cost.cost'],questions:['怎么核算到访人数'],conditions:['首日限定']}}]))
  const service={descriptors:{matches:(text,allowed)=>[...descriptions.keys()].filter(k=>allowed.has(k)),get:id=>descriptions.get(id)}}
  function run(query,existing=[]){
    addDescriptorHits(service,scope,planRecall(query,{universal:true}),[page],existing)
    return existing
  }
  const found=run('出勤人数')
  assert.equal(found.length,1)
  assert.equal(found[0].page,page)
  assert.match(found[0].reason,/同义表达/)
  assert.equal(run('出勤人数',found).length,1)
  assert.match(run('怎么核算到访人数')[0].reason,/常见问法/)
  for(const query of ['首日限定','da.ads_cost.cost','money.ads_cost.cost','出勤人数占比'])assert.deepEqual(run(query),[])
  assert.equal(sourceKey({id:'a',entry_type:'profile'}),'profile:a')
})
