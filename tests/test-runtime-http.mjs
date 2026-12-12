import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('运行状态、设置、SSE、引擎与上游探测使用各自的接口', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-runtime-http-'))
  const previous=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=root
  t.after(()=>{
    if (previous===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  t.mock.method(os,'homedir',()=>root)
  const deploy=path.join(root,'worker'),shared=path.join(root,'.nebula-memory-runtime')
  fs.mkdirSync(shared,{recursive:true})
  fs.mkdirSync(path.join(deploy,'maintenance'),{recursive:true})
  fs.writeFileSync(path.join(shared,'config.json'),JSON.stringify({hindsight:{directory:deploy}}))
  for (const name of ['maintenance/worker-window.ps1','run-hindsight.ps1','run-hindsight.vbs']) {
    fs.writeFileSync(path.join(deploy,name),'')
  }
  const scheduleFile=path.join(deploy,'worker-window.json')
  const schedule={schedulerEnabled:false,mode:'auto',on:'23:00',off:'08:00',autoThreshold:12,externalSetting:42}
  fs.writeFileSync(scheduleFile,JSON.stringify(schedule))
  const {MemoryNebulaServer}=await import('../lib/runtime/index.mjs')
  const {runtimeRoutes}=await import('../lib/runtime/runtime-http-routes.mjs')
  const calls=[],triggers=[]
  const upstream=http.createServer((req,res)=>{
    calls.push([req.method,req.url,req.headers.authorization])
    const fixture={
      '/health':{database:'connected'},'/version':{api_version:'fixture'},
      '/v1/default/banks':[{bank_id:'test',fact_count:1}],
      '/v1/default/banks/test/memories/dry-run-extract':{usage:{total_tokens:1}}
    }
    res.writeHead(Object.hasOwn(fixture,req.url)?200:404,{'content-type':'application/json'})
    res.end(JSON.stringify(fixture[req.url] ?? {}))
  })
  upstream.listen(0,'127.0.0.1')
  await once(upstream,'listening')
  const upstreamUrl='http://127.0.0.1:'+upstream.address().port
  const cfg={hindsightUrl:upstreamUrl,hindsightKey:'test',personalProfileStore:true}
  const instance=Object.assign(Object.create(MemoryNebulaServer.prototype),{
    cfg,clients:new Set(),recentQueries:['fixture'],engine:{local:{mem:{compact:async()=>({compacted:true})}},
      consolidate:async()=>({consolidated:true})},
    currentState:async()=>({version:'fixture',mode:'local',hindsightAvailable:false,layers:{}}),
    _triggerWorker:mode=>triggers.push(mode),
    readWorkerRuntime:async()=>({active:false}),readQuotaStatus:async()=>({remaining:123}),
    observe:async input=>input
  })
  const server=http.createServer((req,res)=>instance.handle(req,res).catch(error=>{
    res.writeHead(500);res.end(error.message)
  }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close();upstream.closeAllConnections();upstream.close()})
  const base='http://127.0.0.1:'+server.address().port
  const request=(resource,method='GET',body,headers={})=>fetch(base+resource,{method,headers:{
    ...(body===undefined ? {} : {'content-type':'application/json'}),...headers
  },...(body===undefined ? {} : {body:JSON.stringify(body)})})
  for (const resource of ['/healthz','/api/runtime/version','/api/runtime/state','/api/runtime/engine',
    '/api/runtime/worker','/api/runtime/quota','/api/runtime/queries','/api/settings/worker']) {
    assert.equal((await request(resource)).status,200,resource)
  }
  const events=await request('/api/runtime/events')
  assert.match(events.headers.get('content-type'),/text\/event-stream/)
  const reader=events.body.getReader(), decoder=new TextDecoder()
  let hello=''
  while (!hello.includes('"type":"hello"')) {
    const {done,value}=await reader.read()
    if (done) break
    hello+=decoder.decode(value,{stream:true})
  }
  await reader.cancel()
  assert.match(hello,/"type":"hello"/)
  const worker=body=>request('/api/settings/worker','PATCH',body)
  const stored=()=>JSON.parse(fs.readFileSync(scheduleFile,'utf8'))
  assert.equal((await request('/api/settings/worker','PATCH',{on:'22:00'},{origin:'http://other.invalid'})).status,403)
  assert.deepEqual(stored(),schedule)
  assert.deepEqual(triggers,[])
  const updated=await (await worker({on:'22:00'})).json()
  assert.equal(updated.ok,true)
  assert.deepEqual(stored(),{...schedule,on:'22:00'})
  assert.equal(updated.settings.available,true)
  assert.deepEqual(triggers,[])
  for (const bad of [{schedulerEnabled:'false'},{mode:'invalid'},{on:'24:00'},{off:'12:60'},
    {autoThreshold:0},{autoThreshold:2.5},{autoThreshold:null},{extra:true},[],null]) {
    assert.equal((await worker(bad)).status,400)
  }
  assert.deepEqual(stored(),{...schedule,on:'22:00'})
  assert.deepEqual(triggers,[])
  assert.equal((await worker({schedulerEnabled:true})).status,200)
  assert.equal((await worker({schedulerEnabled:true})).status,200)
  assert.equal((await worker({mode:'manual'})).status,200)
  assert.equal((await worker({schedulerEnabled:false})).status,200)
  assert.deepEqual(triggers,['Auto','Auto','Off'])
  assert.equal(stored().externalSetting,42)
  const settings=await (await request('/api/settings/connections')).json()
  assert.equal(settings.hasKey,true);assert.equal(settings.keyHint,'***')
  assert.equal((await request('/api/settings/connections','PATCH',{})).status,200)
  assert.equal((await request('/api/settings/connections','PATCH',{}, {origin:'http://other.invalid'})).status,403)
  assert.equal((await request('/api/integrations/hindsight/probes','POST',{}, {origin:'http://other.invalid'})).status,403)
  const probe=await (await request('/api/integrations/hindsight/probes','POST',{hindsightKey:'temporary-fixture'})).json()
  assert.equal(probe.ok,true)
  assert.deepEqual(calls.map(([method,endpoint])=>method+' '+endpoint).sort(),[
    'GET /health','GET /v1/default/banks','GET /version','POST /v1/default/banks/test/memories/dry-run-extract'
  ])
  assert(calls.every(row=>row[2]==='Bearer temporary-fixture'))
  assert.equal(cfg.hindsightKey,'test')
  for (const [resource,method] of [['/api/integrations/hindsight/probes','GET'],
    ['/api/settings/worker','POST'],['/api/settings/connections','POST'],['/api/engine/compactions','GET']]) {
    const denied=await request(resource,method)
    assert.equal(denied.status,405)
    assert.equal(denied.headers.get('allow'),runtimeRoutes[resource].join(', '))
  }
  assert.equal((await request('/api/engine/compactions','POST')).status,200)
  for (const resource of ['/api/engine/observations','/api/engine/consolidations']) {
    assert.equal((await request(resource,'POST',{})).status,410)
  }
  cfg.personalProfileStore=false
  assert.deepEqual(await (await request('/api/engine/observations','POST',{text:'fixture'})).json(),{text:'fixture'})
  assert.deepEqual(await (await request('/api/engine/consolidations','POST')).json(),{consolidated:true})
  for (const retired of ['/version','/state','/engine-status','/events','/worker-status','/quota-status','/queries',
    '/worker-settings','/connection-settings','/hindsight-probe','/compact','/observe','/consolidate']) {
    assert.equal((await request(retired)).status,404,retired)
  }
})
