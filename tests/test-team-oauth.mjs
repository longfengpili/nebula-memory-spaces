import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {randomBytes, createHash} from 'node:crypto'
import {TeamAccess} from '../lib/team/team-access.mjs'
import {TeamOAuth} from '../lib/team/team-oauth.mjs'

test('PKCE、客户端、资源、类型与一次性交换绑定，授权变更立即生效', t => {
  const dir = mkdtempSync(path.join(tmpdir(),'team-oauth-'))
  const access = new TeamAccess(path.join(dir,'auth.db'))
  t.after(()=>{access.close(); rmSync(dir,{recursive:true,force:true})})
  const oauth = new TeamOAuth(access)
  const origin = 'https://team.example'
  const resource = origin + '/mcp'
  const redirect_uri = 'http://127.0.0.1:49999/callback'
  const meta = {redirect_uris:[redirect_uri], token_endpoint_auth_method:'none'}
  const {client_id} = oauth.register(meta)
  const other = oauth.register(meta).client_id
  assert.throws(()=>oauth.register({...meta,redirect_uris:['http://remote.example/cb']}))
  const code_verifier = randomBytes(32).toString('base64url')
  const code_challenge = createHash('sha256').update(code_verifier).digest('base64url')
  const request = {client_id, redirect_uri, resource, code_challenge, code_challenge_method:'S256',response_type:'code',state:'opaque'}
  assert.throws(()=>oauth.begin({...request,redirect_uri:redirect_uri+'/other'},origin))
  const flow = oauth.begin(request,origin)
  const input = {actor_id:'one',actor_name:'成员',client:'codex',grants:[{layer:'personal',permissions:['read_memory']}]}
  const wrong = access.issueActivation({...input,client_type:'api'},origin)
  assert.throws(()=>oauth.preview(flow,wrong,origin))
  assert.ok(access.activate(wrong,origin))
  const envelope = access.issueActivation({...input,client_type:'mcp'},origin)
  assert.equal(oauth.preview(flow,envelope,origin).actor_id,'one')
  const code = oauth.approve(flow,origin)
  const exchange = {grant_type:'authorization_code',client_id,redirect_uri,resource,code_verifier,code}
  for(const patch of [{client_id:other},{resource:origin+'/other'},{code_verifier:'x'.repeat(43)}]) {
    assert.throws(()=>oauth.exchange({...exchange,...patch},origin))
  }
  assert.equal(access.list().find(x=>x.client_type==='mcp').status,'pending')
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const expiredFlow = oauth.begin(request,origin)
  oauth.preview(expiredFlow,envelope,origin)
  const oldCode = oauth.approve(expiredFlow,origin)
  t.mock.timers.tick(60001)
  assert.throws(()=>oauth.exchange({...exchange,code:oldCode},origin))
  assert.throws(()=>oauth.exchange(exchange,origin))
  const freshFlow = oauth.begin(request,origin)
  oauth.preview(freshFlow,envelope,origin)
  exchange.code = oauth.approve(freshFlow,origin)
  const result = oauth.exchange(exchange,origin)
  assert.throws(()=>oauth.exchange(exchange,origin))
  assert.equal(access.authenticate(result.access_token),null)
  assert.equal(oauth.authenticate(result.access_token,origin+'.invalid'),null)
  const id = oauth.authenticate(result.access_token,origin).id
  access.update(id,[{layer:'personal',permissions:['read_profile']}])
  assert.deepEqual(oauth.authenticate(result.access_token,origin).grants[0].permissions,['read_profile'])
  const refresh = {grant_type:'refresh_token',client_id,resource,refresh_token:result.refresh_token}
  t.mock.timers.tick(3600001)
  assert.equal(oauth.authenticate(result.access_token,origin),null)
  assert.throws(()=>oauth.exchange({...refresh,client_id:other},origin))
  const renewed = oauth.exchange(refresh,origin)
  assert.throws(()=>oauth.exchange(refresh,origin))
  access.revoke(id)
  assert.equal(oauth.authenticate(renewed.access_token,origin),null)
  assert.throws(()=>oauth.exchange({...refresh,refresh_token:renewed.refresh_token},origin))
})
