import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'

const [mode, run, endpoint] = process.argv.slice(2)
assert.match(run,/^[a-f0-9-]{36}$/)
const origin = new URL(endpoint).origin
const headers = {'content-type':'application/json',accept:'application/json, text/event-stream'}
const json = (body, extra={})=>({method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)})
const rpc = (id,method,params)=>({jsonrpc:'2.0',id,method,params})
const init = rpc(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Docker client B',version:'1'}})
const privateState = '/state/remote-' + run + '.json'
if(mode==='revoked'){
  const saved=JSON.parse(fs.readFileSync(privateState,'utf8'))
  const denied=await fetch(endpoint,json(init,{authorization:'Bearer '+saved.token}))
  assert.equal(denied.status,401)
  console.log('revoked access token rejected over HTTPS (401)')
} else {
  assert.equal(mode,'connect')
  const challenge=await fetch(endpoint,json(init))
  assert.equal(challenge.status,401)
  const resourceUrl=/resource_metadata="([^"]+)"/.exec(challenge.headers.get('www-authenticate'))[1]
  assert.equal(new URL(resourceUrl).origin,origin)
  const resource=await (await fetch(resourceUrl)).json()
  assert.equal(resource.resource,endpoint)
  assert.equal(resource.authorization_servers[0],origin)
  const meta=await (await fetch(origin+'/.well-known/oauth-authorization-server')).json()
  for(const key of ['registration_endpoint','authorization_endpoint','token_endpoint']) assert.equal(new URL(meta[key]).origin,origin)
  const redirect_uri='http://127.0.0.1:49812/callback'
  const registered=await fetch(meta.registration_endpoint,json({
    client_name:'Docker client B',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'
  }))
  assert.equal(registered.status,201)
  const {client_id}=await registered.json()
  const code_verifier=randomBytes(32).toString('base64url')
  const state=randomBytes(16).toString('base64url')
  const request=new URLSearchParams({response_type:'code',client_id,redirect_uri,resource:endpoint,
    state,scope:resource.scopes_supported[0],code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(code_verifier).digest('base64url')})
  const page=await fetch(meta.authorization_endpoint+'?'+request)
  assert.equal(page.status,200)
  const cookie=page.headers.get('set-cookie').split(';')[0]
  const flow=cookie.slice(cookie.indexOf('=')+1)
  const envelope=JSON.parse(fs.readFileSync('/fixture/remote-'+run+'.nebula','utf8'))
  const preview=await fetch(origin+'/oauth/preview',json({flow,envelope},{cookie,origin}))
  assert.equal(preview.status,200)
  const member=await preview.json()
  assert.equal(member.actor_id,'remote-'+run)
  const {workspace_id,project_id}=member.grants[0]
  const approved=await fetch(origin+'/oauth/approve',json({flow},{cookie,origin}))
  assert.equal(approved.status,200)
  const callback=new URL((await approved.json()).redirect)
  assert.equal(callback.origin+callback.pathname,redirect_uri)
  assert.equal(callback.searchParams.get('state'),state)
  const exchanged=await fetch(meta.token_endpoint,{method:'POST',body:new URLSearchParams({client_id,redirect_uri,
    grant_type:'authorization_code',code:callback.searchParams.get('code'),code_verifier,resource:endpoint})})
  assert.equal(exchanged.status,200)
  const {access_token}=await exchanged.json()
  const authorize={authorization:'Bearer '+access_token,'mcp-protocol-version':'2025-11-25'}
  const handshake=await fetch(endpoint,json(init,authorize))
  assert.equal((await handshake.json()).result.protocolVersion,'2025-11-25')
  assert.equal((await fetch(endpoint,json({jsonrpc:'2.0',method:'notifications/initialized'},authorize))).status,202)
  const list=await fetch(endpoint,json(rpc(2,'tools/list'),authorize))
  assert.ok((await list.json()).result.tools.some(t=>t.name==='search_memories'))
  const lookup=await fetch(endpoint,json(rpc(3,'tools/call',{name:'search_memories',arguments:{
    scope:'project',workspace_id,project_id,query:'DockerTeamPhaseTwoSignal'}}),authorize))
  const found=JSON.parse((await lookup.json()).result.content[0].text)
  assert.ok(found.hits.some(hit=>JSON.stringify(hit).includes('DockerTeamPhaseTwoSignal')))
  fs.writeFileSync(privateState,JSON.stringify({token:access_token}),{mode:0o600,flag:'wx'})
  console.log('HTTPS discovery, DCR, consent, PKCE, MCP initialization and authorized project search OK')
}
