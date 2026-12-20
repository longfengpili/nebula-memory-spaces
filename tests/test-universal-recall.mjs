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
