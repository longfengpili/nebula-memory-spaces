import { test } from 'node:test'
import {background,aiFeatures} from '../lib/inspection/ai-policy.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { InspectionModel } from '../lib/inspection/inspection-model.mjs'

async function fixture(t, handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-model-test-'))
  const dataRoot = path.join(root, 'data')
  fs.mkdirSync(dataRoot)
  const requests = []
  const server = createServer(async (req,res)=>{
    let raw=''
    for await (const chunk of req) raw+=chunk
    requests.push({body:JSON.parse(raw),headers:req.headers})
    if (handler) return handler(res,requests)
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({choices:[{message:{content:'{"skip":true}'}}]}))
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(async ()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    fs.rmSync(root,{recursive:true,force:true})
  })
  const claims=[],finishes=[]
  const options = {dataRoot,secretRoot:path.join(root,'keys'),
    claim:input=>{
      claims.push(input)
      return {id:'test',task:'recommend_profile',scope:{workspace_id:'w',project_id:'p'},
        source:{title:'口径',body:'原文摘录',file_path:'PRIVATE_PATH'},lease:'private-lease'}
    },finish:input=>{finishes.push(input);return {status:input.retry?'pending':'done'}}}
  const runner=new InspectionModel(options)
  const config={model:'test-model',base_url:'http://127.0.0.1:'+server.address().port+'/v1'}
  return {root,dataRoot,requests,claims,finishes,runner,config,options}
}

test('configuration, credential privacy, fixed probe and separate opt-in',async t=>{
  const {runner,config,requests,dataRoot,options}=await fixture(t)
  assert.equal(runner.settings().enabled,false)
  assert.throws(()=>runner.configure({base_url:'http://example.org/v1'}))
  runner.configure({...config,api_key:'secret-model-test'})
  assert.equal(runner.configure({api_key:''}).has_key,true)
  assert.equal((await runner.run()).status,'disabled')
  assert.equal((await runner.probe()).ok,true)
  assert.equal(requests[0].headers.authorization,'Bearer secret-model-test')
  assert.doesNotMatch(JSON.stringify(requests[0].body),/原文摘录|private-lease/)
  assert.ok(!fs.readFileSync(path.join(dataRoot,'nebula.sqlite3')).includes('secret-model-test'))
  assert.doesNotMatch(JSON.stringify(runner.settings()),/secret-model-test/)
  assert.equal(new InspectionModel(options).settings().model,'test-model')
  runner.configure({base_url:'https://example.org/v1',api_key:'new-secret',enabled:true})
  const restored=new InspectionModel({...options,secretRoot:path.join(dataRoot,'..','other-machine')})
  assert.match(restored.status().paused_reason,/凭据|API Key/)
  assert.equal((await restored.run()).status,'paused')
  runner.configure({base_url:'https://other.example.org/v1'})
  assert.equal(runner.settings().has_key,false)
  assert.throws(()=>runner.configure({enabled:true}))
})

test('daily budget, enabled capabilities, minimal request and persisted outcomes',async t=>{
  const {runner,config,options,requests,finishes,claims}=await fixture(t)
  runner.configure({...config,enabled:true,daily_limit:1,relations:false,project_upgrades:false})
  assert.equal((await runner.run()).status,'skipped')
  assert.deepEqual(claims[0].capabilities,['recommend_profile'])
  assert.ok(claims[0].since>0)
  assert.deepEqual(finishes[0],{id:'test',lease:'private-lease',result:{skip:true}})
  assert.doesNotMatch(JSON.stringify(requests[0].body),/PRIVATE_PATH|private-lease/)
  assert.match(JSON.stringify(requests[0].body),/原文摘录/)
  const again=new InspectionModel(options)
  assert.equal((await again.run()).status,'budget')
  assert.equal(requests.length,1)
  assert.equal(again.status().counts.skipped,1)
  assert.equal(again.status().recent[0].executor,'builtin')
})

test('默认不限额，模型调用照常计数，有限额度可设到 9999',async t=>{
  const {runner,config,options,requests}=await fixture(t)
  assert.equal(runner.settings().daily_limit,0)
  assert.equal(runner.configure({daily_limit:9999}).daily_limit,9999)
  for (const value of [-1,1.5,10000]) {
    assert.throws(()=>runner.configure({daily_limit:value}),/0 至 9999/)
  }
  runner.configure({...config,enabled:true,capture_comparison:true})
  assert.equal(new InspectionModel(options).settings().daily_limit,9999)
  runner.configure({daily_limit:0})
  const scope={workspace_id:'w',project_id:'p'}
  assert.equal((await runner.run()).status,'skipped')
  assert.equal((await runner.directoryBatch({id:'directory',task:'project_directory',scope,sources:[]})).status,'ok')
  assert.equal((await runner.recallEvidence({id:'recall',task:'recall_judge',scope,instruction:'核验',input:[]})).status,'ok')
  assert.equal((await runner.compareCapture({id:'capture',task:'capture_comparison',scope,candidate:{id:'a'},endpoints:[]})).status,'ok')
  assert.equal(requests.length,4)
  const restored=new InspectionModel(options)
  assert.equal(restored.settings().daily_limit,0)
  assert.equal(restored.status().remaining,null)
  assert.equal(restored.status().daily_calls,4)
})

test('401 pauses requests, retry receipt and connection probe resumes',async t=>{
  const {runner,config,finishes,requests}=await fixture(t,(res,seen)=>{
    if(seen.length===1){res.statusCode=401;res.end('secret-error');return}
    res.end(JSON.stringify({choices:[{message:{content:'{"skip":true}'}}]}))
  })
  runner.configure({...config,enabled:true})
  assert.equal((await runner.run()).status,'failed')
  assert.equal(finishes[0].retry,true)
  assert.equal((await runner.run()).status,'paused')
  assert.doesNotMatch(JSON.stringify(runner.status()),/secret-error/)
  await runner.probe()
  assert.equal((await runner.run()).status,'skipped')
  assert.equal(requests.length,3)
})

test('upgrade prompt requests source authority and excludes internal metadata',async t=>{
  const {config,options,requests}=await fixture(t)
  const model=new InspectionModel({...options,claim:()=>({task:'promote_workspace',id:'p',lease:'l',
    scope:{workspace_id:'w',project_id:'p'},target_layer:'workspace',sources:[{id:'a',project_id:'p',body:'原文',secret:'hidden-marker'}],
    existing_targets:[],projects:[{id:'p',name:'甲'}]})})
  model.configure({...config,enabled:true})
  await model.run()
  const instructions=JSON.parse(requests[0].body.messages.at(-1).content)
  assert.match(instructions.instruction,/authority_quote/)
  assert.match(instructions.instruction,/conflict/)
  assert.doesNotMatch(JSON.stringify(instructions),/hidden-marker/)
})

test('out-of-scope jobs are never sent to the model',async t=>{
  const {runner,config,requests}=await fixture(t)
  runner.configure({...config,enabled:true,scopes:{all:false,personal:true,workspaces:[],projects:[]}})
  await runner.run()
  assert.equal(requests.length,0)
})

test('concurrent executions share a lease and stop waits for the active operation',async t=>{
  let received
  const waiting=new Promise(resolve=>{received=resolve})
  const {runner,config,options}=await fixture(t,()=>received())
  runner.configure({...config,enabled:true})
  const job=runner.run()
  await waiting
  assert.equal((await new InspectionModel(options).run()).status,'busy')
  await runner.stop()
  await job
  assert.equal((await runner.run()).status,'paused')
  runner.resume()
})

test('capture comparison is opt-in, checks every source, and shares the daily budget',async t=>{
  const {runner,config,requests,claims}=await fixture(t)
  const job={task:'capture_comparison',id:'one',scope:{workspace_id:'w',project_id:'p'},
    candidate:{id:'candidate',title:'输入',body:'候选正文',file_path:'SECRET_PATH'},
    endpoints:[{id:'existing',workspace_id:'w',title:'已有空间口径',body:'已有正文'}]}
  assert.equal((await runner.compareCapture(job)).status,'disabled')
  assert.equal(requests.length,0)
  assert.throws(()=>runner.configure({capture_comparison:true}))
  runner.configure({...config,capture_comparison:true,daily_limit:1,
    scopes:{all:false,personal:false,workspaces:[],projects:[{workspace_id:'w',project_id:'p'}]}})
  assert.equal((await runner.compareCapture(job)).status,'out_of_scope')
  assert.equal(requests.length,0)
  runner.configure({scopes:{all:false,personal:false,workspaces:['w'],projects:[]}})
  assert.equal((await runner.compareCapture(job)).status,'ok')
  assert.equal((await runner.compareCapture(job)).status,'budget')
  assert.equal(requests.length,1)
  assert.equal(runner.status().daily_calls,1)
  assert.equal(runner.status().recent[0].status,'compared')
  assert.equal(claims.length,0)
  const message=JSON.parse(requests[0].body.messages.at(-1).content)
  assert.equal(message.candidate.body,'候选正文')
  assert.equal(message.endpoints[0].body,'已有正文')
  assert.doesNotMatch(JSON.stringify(message),/SECRET_PATH/)
})

test('configuration status gates both built-in features with the same credential rules',async t=>{
  const {runner,config}=await fixture(t)
  assert.equal(runner.settings().model_configured,false)
  assert.throws(()=>runner.configure({enabled:true}))
  assert.throws(()=>runner.configure({capture_comparison:true}))
  assert.equal(runner.configure(config).model_configured,true)
  const remote={...config,base_url:'https://example.invalid/v1'}
  assert.equal(runner.configure(remote).model_configured,false)
  const activated=runner.configure({api_key:'fixture',enabled:true,capture_comparison:true})
  assert.equal(activated.model_configured,true)
  const cleared=runner.configure({clear_key:true})
  assert.equal(cleared.model_configured,false)
  assert.equal(cleared.enabled,false)
  assert.equal(cleared.capture_comparison,false)
})

test('今日用量按完整日期和调用来源统计，来源筛选先于记录截取',async t=>{
  const {runner,config,requests}=await fixture(t)
  runner.configure({...config,daily_limit:500})
  assert.equal((await runner.run()).status,'disabled')
  assert.equal((await runner.run({manual:true})).status,'skipped')
  assert.equal(requests.length,1)
  const at=Date.now(), localDay=new Date(at)
  localDay.setHours(0,0,0,0)
  runner.db(db=>{
    const add=db.prepare("INSERT INTO inspection_model_runs(at,job_id,task,model,status) VALUES(?,'test',?,'test',?)")
    for(let i=0;i<40;i++) add.run(at,'directory_inspect','evaluated')
    add.run(at,'project_directory','drafted')
    add.run(at,'recall_verify','evaluated')
    add.run(at,'capture_comparison','compared')
    add.run(localDay.getTime()-1,'directory_inspect','failed')
  },true)
  const status=runner.status('memory')
  assert.equal(status.daily_calls,44)
  assert.equal(status.daily_limit,500)
  assert.deepEqual(status.daily_by_source,{memory:1,directory:41,recall:1,capture:1,other:0})
  assert.equal(status.recent.length,1)
  assert.equal(status.recent[0].source,'memory')
  assert.equal(status.counts.failed,0)
  assert.equal(runner.status('directory').recent.length,30)
})

test('目录自动核验走模型入口并计入目录调用',async t=>{
  const result={decisions:[{id:'candidate',supported:true,reason:'原文直接支持'}]}
  const {runner,config,requests}=await fixture(t,res=>{
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}))
  })
  runner.configure(config)
  const input=[{id:'candidate',body:'原文'}]
  const reply=await runner.recallEvidence({task:'directory_review',id:'review',scope:{},instruction:'核验',input})
  assert.equal(reply.status,'ok')
  assert.deepEqual(reply.reply,result)
  assert.deepEqual(requests[0].body.messages,[{role:'system',content:'核验'},{role:'user',content:JSON.stringify(input)}])
  runner.directoryValidationFailed(reply.record_id,'回执有误')
  const {recent,daily_by_source}=runner.status('directory')
  assert.equal(daily_by_source.directory,1)
  assert.equal(recent[0].status,'validation_failed')
})

test('模型策略区分授权、手动提取、后台预留和全局暂停',async t=>{
  const {runner,config,requests}=await fixture(t)
  assert.throws(()=>runner.configure({policy:{enhance:true}}))
  assert.throws(()=>runner.configure({policy:{limits:{foo:1}}}))
  const scopes={all:false,workspaces:['ok'],projects:[],personal:false}
  runner.configure({...config,scopes,daily_limit:2,policy:{reserve:1,enhance:true}})
  const job={task:'recall_describe',id:'test',scope:{workspace_id:'ok'},input:{}}
  let sent=0
  const onDispatch=()=>sent++
  assert.equal((await runner.recallEvidence({...job,scope:{}},onDispatch)).status,'out_of_scope')
  assert.equal(sent,0)
  assert.equal((await runner.recallEvidence(job,onDispatch)).status,'ok')
  assert.equal((await background.run('enhance',()=>runner.recallEvidence(job,onDispatch))).status,'budget')
  assert.equal(sent,1)
  runner.configure({policy:{background:false}})
  assert.equal((await background.run('wiki',()=>runner.directoryBatch({...job,task:'directory_wiki'}))).status,'paused')
  const info=aiFeatures(runner.settings(),runner.status(),{wiki:{},scope:job.scope,universal:true})
  assert.equal(info.enhance.reason,'paused')
  assert.ok(info.manual_description.effective)
  runner.configure({policy:{pause_all:true}})
  assert.equal((await runner.recallEvidence(job)).status,'paused')
  assert.equal((await runner.run({manual:true})).status,'paused')
  await assert.rejects(runner.probe())
  assert.equal(requests.length,1)
})
