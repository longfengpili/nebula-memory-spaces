import test from 'node:test'
import assert from 'node:assert/strict'
import {verificationAdvice} from '../lib/wiki/verification.mjs'
test('建议分离核验、导航、澄清、直接采用与本地读证',()=>{
  for(const [query,hits,action] of [
    ['这个呢',[],'clarify'],['指标',[],'browse_wiki'],['字段',[{match_quality:1}],'browse_wiki'],
    ['核对原文',[{}],'verify'],['口径不一致',[{},{}],'verify'],['DAU',[{match_quality:3}],'use_results'],
    ['da.ads.x 核对原文',[{}],'read_sources'],['提交修改',[],'use_results'],['流程',[{}],'read_sources']
  ]){
    const advice=verificationAdvice({query},{hits})
    assert.equal(advice.next_action,action)
    assert.equal(advice.model_calls,0)
  }
  assert.equal(verificationAdvice({query:'核对原文',known_at:'2025-01-01'},{hits:[{}]}).reason,'historical')
})

import {checkInitiator,verificationCache,verificationRequest} from '../lib/wiki/verification-request.mjs'
test('自主请求需逐端授权，复用按身份和内容版本隔离',()=>{
  const args={initiator:'agent',task_id:'task',query:'x',reason:'decision',source_ids:['a']}
  for(const client of ['mcp','data-agent','api'])assert.throws(()=>checkInitiator(args,client))
  checkInitiator(args,'mcp',{mcp_verify:true})
  assert.throws(()=>checkInitiator(args,'api',{mcp_verify:true}))
  assert.throws(()=>verificationRequest({...args,source_ids:['a','b','c','d']}))
  const service={}
  const memo=(who,v)=>verificationCache(service,who,args,{},new Map([['a',{id:'a',version:v}]]))
  memo('a',1).save({status:'sufficient',trace:{reads:[]}})
  assert.ok(memo('a',1).get().trace.reused)
  assert.equal(memo('b',1).get(),undefined)
  assert.equal(memo('a',2).get(),undefined)
})

import {modelRequest} from '../lib/inspection/inspection-model-provider.mjs'
test('只记服务端返回的有效用量，缺失不填零',async()=>{
  for(const usage of [undefined,{prompt_tokens:-1,completion_tokens:1},{prompt_tokens:50,completion_tokens:4}]){
    let measured
    await modelRequest({settings:{base_url:'http://localhost',model:'fake'},
      job:{task:'recall_judge',instruction:'',input:{},onUsage:value=>{measured=value}},
      fetchImpl:async()=>new Response(JSON.stringify({usage,choices:[{message:{content:'{}'}}]}))})
    assert.deepEqual(measured,usage?.prompt_tokens===50?{input:50,output:4}:undefined)
  }
})
