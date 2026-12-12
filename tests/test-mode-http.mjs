import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { createModeHttp } from '../lib/runtime/mode-http.mjs'

const origin = 'https://nebula.example'
const proxy = {host:'nebula.example','x-forwarded-proto':'https'}
async function fixture(t, fields = {}) {
  const state = {mode:'setup', deployment:'cloud', managed:true, hasAdmin:false, pending:null, origin:null, ...fields}
  let restarted = 0
  const controller = {
    status:() => state,
    verifySetupCode:value => value === 'test setup code',
    verifyAdmin:value => value === 'test administrator',
    stage:({mode,origin}) => (state.pending = {id:'trial',mode,origin,expiresAt:Date.now() + 300000}),
    restart:() => { restarted++ },
    confirm:() => Object.assign(state,{mode:state.pending.mode,origin:state.pending.origin,pending:null})
  }
  const handle = createModeHttp(controller)
  const server = createServer(async (req,res) => {
    if (!await handle(req,res,new URL(req.url,'http://localhost'))) res.end('business handler')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const send = (path,method,headers,body) => new Promise((resolve,reject) => {
    const req = request({host:'127.0.0.1',port:server.address().port,path,method,headers},res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data',chunk => { text += chunk })
      res.on('end',() => resolve({status:res.statusCode,headers:new Headers(res.headers),text:() => text,json:() => JSON.parse(text)}))
    })
    req.on('error',reject)
    req.end(body)
  })
  const get = (path,headers = proxy) => send(path,'GET',headers)
  const post = (path,body,headers = {}) => send('/api/mode/' + path,'POST',
    {...proxy,origin,'content-type':'application/json',...headers},JSON.stringify(body))
  return {get,post,state,restarted:() => restarted}
}

test('初始化及试运行限制入口，确认后由网关认证', async t => {
  const {get,post,state,restarted} = await fixture(t)
  assert.equal((await get('/team-mode')).status,200)
  assert.equal((await get('/')).headers.get('location'),'/team-mode')
  const checkRestricted = async () => {
    for (const path of ['/api/runtime/events','/mcp','/api/team/identity','/api/team/login','/api/memories']) {
      assert.equal((await get(path)).status,403,path)
    }
    assert.deepEqual(await (await get('/healthz')).json(),{service:'dsh-nebula-memory',mode:state.mode})
  }
  await checkRestricted()
  const config = {mode:'standalone',origin,adminToken:'test administrator'}
  assert.equal((await post('stage',config)).status,401)
  assert.equal((await post('stage',{...config,setupCode:'test setup code'},{origin:'https://other.example'})).status,403)
  assert.equal((await post('stage',{...config,origin:'https://other.example',setupCode:'test setup code'})).status,403)
  assert.equal((await post('stage',{...config,setupCode:'test setup code'})).status,202)
  assert.equal(restarted(),1)
  Object.assign(state,{mode:'standalone',origin,hasAdmin:true})
  await checkRestricted()
  assert.equal((await post('confirm',{id:'trial'})).status,401)
  assert.equal((await post('login',{currentToken:'wrong'})).status,401)
  const login = await post('login',{currentToken:'test administrator'})
  assert.equal(login.status,200)
  const issued = login.headers.get('set-cookie')
  assert.match(issued,/HttpOnly; SameSite=Strict; Max-Age=300; Secure/)
  const cookie = issued.split(';')[0]
  assert.equal((await post('confirm',{id:'stale'},{cookie})).status,401)
  assert.equal((await post('confirm',{id:'trial'},{cookie})).status,200)
  assert.equal(await (await get('/api/memories')).text(),'business handler')
  assert.equal((await get('/api/memories',{})).status,403)
  assert.equal((await post('stage',{...config,mode:'team',setupCode:'test setup code'})).status,401)
})

test('试运行仅允许在候选来源登录与确认',async t => {
  const {get,post} = await fixture(t,{mode:'team',origin,hasAdmin:true,pending:{id:'trial',mode:'team',origin}})
  for (const headers of [{host:'wrong.example'}, {'x-forwarded-proto':'http'}, {origin:'http://nebula.example'}]) {
    assert.equal((await post('login',{currentToken:'test administrator'},headers)).status,403)
  }
  assert.equal((await get('/mcp')).status,403)
})

test('本机直连沿用工作台，带代理标记或外部 Host 的请求被拦截', async t => {
  const {get} = await fixture(t,{deployment:'local',mode:'standalone'})
  assert.equal(await (await get('/api/memories',{})).text(),'business handler')
  for (const headers of [{via:'proxy'},{'x-forwarded-host':'elsewhere.example'},{host:'elsewhere.example'},
    {'sec-fetch-site':'cross-site'}, {origin:'https://other.example'}]) {
    assert.equal((await get('/api/memories',headers)).status,403)
  }
})

test('初始化凭据的失败计数不能通过转发头重置', async t => {
  const {post} = await fixture(t)
  for (let i = 0; i < 10; i++) {
    const r = await post('stage',{setupCode:'wrong'},{'x-forwarded-for':'192.0.2.' + i})
    assert.equal(r.status,401)
  }
  const limited = await post('stage',{setupCode:'test setup code'})
  assert.equal(limited.status,429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
})

test('已确认的云团队只把正确 HTTPS 服务地址转给业务鉴权',async t => {
  const {get} = await fixture(t,{mode:'team',origin,hasAdmin:true})
  assert.equal(await (await get('/mcp')).text(),'business handler')
  assert.equal((await get('/mcp',{...proxy,host:'other.example'})).status,403)
  assert.equal((await get('/mcp',{host:'nebula.example'})).status,403)
})


test('并发认领只接受一次暂存', async t => {
  const {post} = await fixture(t)
  const input = {mode:'standalone',origin,adminToken:'test administrator',setupCode:'test setup code'}
  const results = await Promise.all([post('stage',input),post('stage',input)])
  assert.deepEqual(results.map(r => r.status).sort(),[202,409])
})

test('候选实例就绪前提示重试，过期后结束确认',async t => {
  const {post,state} = await fixture(t,{mode:'team',origin,hasAdmin:true,trialReady:false,
    pending:{id:'trial',mode:'team',origin,expiresAt:Date.now()+300000}})
  const starting = await post('login',{currentToken:'test administrator'})
  assert.equal(starting.status,503)
  assert.equal(starting.headers.get('retry-after'),'1')
  state.pending.expiresAt = Date.now()-1
  assert.equal((await post('confirm',{id:'trial'})).status,410)
})
