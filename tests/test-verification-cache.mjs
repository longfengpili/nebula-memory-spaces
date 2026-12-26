import test from 'node:test'
import assert from 'node:assert/strict'
import {verificationCache} from '../lib/wiki/verification-request.mjs'

function fixture(t) {
  let now=1000
  t.mock.method(Date,'now',()=>now)
  const service={}
  const pages=new Map([['a',{id:'a',version:1}]])
  function request(task='task',model='first') {
    const args={task_id:task,query:'指标',source_ids:['a']}
    return verificationCache(service,'member',args,{},pages,{settings:()=>({model})})
  }
  return {request,advance(ms){ now+=ms }}
}

function evidence() {
  return {
    status:'sufficient',citations:[{id:'a'}],
    trace:{reads:[{path:'a'}],model_calls:1,model_steps:[{result:'ok'}],elapsed_ms:25}
  }
}

test('缺少身份、任务或明确来源时不创建缓存，也不读取模型配置',t=>{
  const settings=t.mock.fn()
  const args={task_id:'task',query:'指标',source_ids:['a']}
  const request=(identity,input)=>verificationCache({},identity,input,{},new Map(),{settings})
  assert.equal(request(undefined,args),undefined)
  assert.equal(request('member',{...args,task_id:''}),undefined)
  assert.equal(request('member',{...args,source_ids:[]}),undefined)
  assert.equal(settings.mock.callCount(),0)
})

test('从请求创建起计时，命中不续期，恰好 120 秒失效',t=>{
  const {request,advance}=fixture(t)
  const pending=request()
  advance(25)
  pending.save(evidence())
  advance(119999-25)
  assert.ok(request().get())
  advance(1)
  assert.equal(request().get(),undefined)
})

test('保留 64 项，第 65 项清退最早写入的项，即使刚刚命中',t=>{
  const {request}=fixture(t)
  for (let i=1;i<=64;i++) request(String(i)).save(evidence())
  assert.ok(request('1').get())
  request('65').save(evidence())
  assert.equal(request('1').get(),undefined)
  for (let i=2;i<=65;i++) assert.ok(request(String(i)).get())
})

test('任务和模型配置分别隔离，相同配置可跨模型实例复用',t=>{
  const {request}=fixture(t)
  request().save(evidence())
  assert.equal(request('other').get(),undefined)
  assert.equal(request('task','second').get(),undefined)
  assert.ok(request().get())
})

test('证据不足、核验失败或任一读取来自文件时不缓存',t=>{
  const {request}=fixture(t)
  for (const status of ['insufficient','partial','incomplete','failed']) {
    request().save({...evidence(),status})
    assert.equal(request().get(),undefined)
  }
  const result=evidence()
  result.trace.reads.push({path:'b',source_file:{index:1}})
  request().save(result)
  assert.equal(request().get(),undefined)
})

test('写入和每次复用都深复制，复用仅重置本次调用统计并标记命中',t=>{
  const {request}=fixture(t)
  const original=evidence()
  request().save(original)
  original.citations[0].id='changed'
  original.trace.reads[0].path='changed'

  const expected=evidence()
  Object.assign(expected.trace,{reused:true,model_calls:0,model_steps:[],elapsed_ms:0})
  const hit=request().get()
  assert.deepEqual(hit,expected)
  hit.citations[0].id='edited'
  hit.trace.reads[0].path='edited'
  assert.deepEqual(request().get(),expected)
  assert.deepEqual(original.trace.model_steps,[{result:'ok'}])
})
