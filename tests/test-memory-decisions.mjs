import test from 'node:test'
import assert from 'node:assert/strict'
import {guardCapture,memoryIntent} from '../lib/decisions/intent.mjs'

test('临时要求、偏好和禁止保存不能混入正式交付',()=>{
  for(const [value,expected] of [['这次报告不用图表','task'],['以后周报写三条','preference'],['不要保存地址','private']]){
    assert.equal(memoryIntent(value),expected)
    assert.throws(()=>guardCapture({definition:value}))
  }
  guardCapture({definition:'指标按本次登录时间分组'})
})
