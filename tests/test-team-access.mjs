import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { TeamAccess, allowsTeamAccess, tokenHash } from '../lib/team/team-access.mjs'
import { TeamGateway } from '../lib/team/team-access-gateway.mjs'
import { randomBytes } from 'node:crypto'

test('成员凭据可跨重启核验及撤销，清单和磁盘不含明文令牌', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-team-'))
  const file = path.join(dir, 'credentials.sqlite3')
  let access = new TeamAccess(file)
  const scope = {layer:'project', workspace_id:'alpha', project_id:'one'}
  const input = {actor_id:'sam', actor_name:'Sam', client:'agent', grants:[{...scope, permissions:['read_memory']}]}
  const {token, credential} = access.issue(input)
  access.close()
  assert.equal(fs.readFileSync(file).includes(Buffer.from(token)), false)
  access = new TeamAccess(file)
  t.after(() => {
    access.close()
    fs.rmSync(dir, {recursive:true, force:true})
  })
  const principal = access.authenticate(token)
  assert.equal(principal.actor_id, 'sam')
  assert.equal(allowsTeamAccess(principal, 'read_memory', scope), true)
  assert.equal(allowsTeamAccess(principal, 'read_memory', {...scope, workspace_id:'beta'}), false)
  assert.equal(allowsTeamAccess(principal, 'write_memory', scope), false)
  assert.equal(JSON.stringify(access.list()).includes(token), false)
  assert.throws(() => access.issue({...input, grants:[{...scope, permissions:['root']}]}))
  const revised = access.update(credential.id, [{...scope, permissions:['read_profile']}])
  assert.equal(revised.actor_id, 'sam')
  assert.equal(allowsTeamAccess(access.authenticate(token), 'read_memory', scope), false)
  assert.equal(allowsTeamAccess(access.authenticate(token), 'read_profile', scope), true)
  assert.equal(access.revoke(credential.id), true)
  assert.equal(access.update(credential.id, input.grants), null)
  assert.equal(access.authenticate(token), null)
})

test('HTTP 网关核验管理员会话、请求来源、成员撤销及旧入口', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-gate-'))
  const token = randomBytes(24).toString('hex')
  const gate = new TeamGateway(path.join(dir, 'memory'), {}, {NEBULA_ADMIN_TOKEN:token})
  const server = http.createServer(async (req, res) => {
    if (!await gate.handle(req, res, new URL(req.url, 'http://localhost'))) {
      if (req.url==='/api/runtime/events') {
        res.writeHead(200,{'content-type':'text/event-stream'})
        res.write('data: ready\n\n')
      } else res.end('legacy')
    }
  })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    gate.close()
    fs.rmSync(dir, {recursive:true, force:true})
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const login = origin => fetch(base + '/api/team/login', {method:'POST',
    headers:{origin, 'content-type':'application/json'}, body:JSON.stringify({token})})
  assert.equal((await fetch(base + '/api/runtime/state')).status, 401)
  assert.equal((await login('https://example.invalid')).status, 403)
  const logged = await login(base)
  assert.equal(logged.status, 200)
  const cookie = logged.headers.get('set-cookie').split(';')[0]
  assert.match(logged.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/)
  const headers = {cookie, origin:base, 'content-type':'application/json'}
  const grantsUrl = base + '/api/team/grants'
  assert.equal((await fetch(grantsUrl, {method:'POST', headers:{cookie}})).status, 403)
  const issued = await fetch(grantsUrl, {method:'POST', headers, body:JSON.stringify({
    actor_id:'one', actor_name:'一号', client:'agent', client_type:'mcp', grants:[{layer:'personal', permissions:['read_profile']}]
  })})
  assert.equal(issued.status, 201)
  assert.match(issued.headers.get('content-disposition'), /nebula-access\.nebula/)
  const activation = await issued.json()
  assert.deepEqual(Object.keys(activation).sort(), ['version','key_id','ciphertext','server_url'].sort())
  assert.equal(activation.version, 2)
  assert.equal(activation.server_url, base)
  const activate = (body, origin=base) => fetch(base + '/api/team/activate', {
    method:'POST', headers:{'content-type':'application/json', origin}, body:JSON.stringify(body)
  })
  assert.equal((await activate(activation, 'https://example.invalid')).status, 403)
  assert.equal((await activate({...activation, client_type:'api'})).status, 401)
  assert.equal((await activate({...activation, activation_code:'X'.repeat(43)})).status, 401)
  const preview = file => fetch(base + '/api/team/activation-preview', {method:'POST', headers, body:JSON.stringify(file)})
  const identity = await (await preview(activation)).json()
  assert.deepEqual(Object.keys(identity).sort(), ['client_type','credential_id'])
  assert.equal(identity.client_type, 'mcp')
  assert.equal((await activate({version:1, ...identity, activation_code:'X'.repeat(43)})).status, 401)
  const attempts = await Promise.all([activate(activation), activate(activation)])
  assert.deepEqual(attempts.map(r=>r.status).sort(), [200,401])
  const member = await attempts.find(r=>r.ok).json()
  assert.deepEqual(Object.keys(member), ['token'])
  assert.equal((await activate(activation)).status, 401)
  const list = await (await fetch(grantsUrl, {headers})).json()
  assert.equal(list.items[0].status, 'active')
  assert.deepEqual(await (await preview(activation)).json(), identity)
  assert.equal(list.items[0].expires_at - list.items[0].issued_at, 1800000)
  assert.ok(list.items[0].activated_at >= list.items[0].issued_at)
  assert.equal(JSON.stringify(list).includes(member.token), false)
  const memberHeaders = {authorization:'Bearer ' + member.token}
  for (const route of ['/api/runtime/state', '/api/team/grants', '/memory-settings']) {
    assert.equal((await fetch(base + route, {headers:memberHeaders})).status, 403)
  }
  assert.equal((await fetch(base + '/api/runtime/state', {headers:{cookie}})).status, 200)
  const reissue = body => fetch(grantsUrl + '/' + identity.credential_id + '/reissue', {method:'POST', headers, body:JSON.stringify(body)})
  assert.equal((await reissue({expected_status:'active'})).status, 409)
  assert.equal((await reissue({expected_status:'pending', confirm_disconnect:true})).status, 409)
  assert.equal((await reissue({expected_status:'active', confirm_disconnect:true, valid_minutes:0})).status, 400)
  assert.equal((await preview(activation)).status, 200)
  const renewed = await reissue({expected_status:'active', confirm_disconnect:true, valid_minutes:55})
  assert.equal(renewed.status, 201)
  const replacement = await renewed.json()
  const next = await (await preview(replacement)).json()
  assert.notEqual(next.credential_id, identity.credential_id)
  assert.equal((await preview(activation)).status, 401)
  assert.equal((await fetch(grantsUrl + '/' + next.credential_id, {method:'DELETE', headers})).status, 200)
  assert.equal((await fetch(grantsUrl, {headers:memberHeaders})).status, 401)
  const stream=await fetch(base+'/api/runtime/events',{headers:{cookie}})
  const reader=stream.body.getReader()
  assert.equal((await reader.read()).done,false)
  assert.equal((await fetch(base + '/api/team/logout', {method:'POST', headers})).status, 200)
  assert.equal((await reader.read()).done,true)
  assert.equal((await fetch(grantsUrl, {headers:{cookie}})).status, 401)
})

test('启动迁移保留旧凭据，待激活文件可撤销、到期且磁盘仅保存摘要', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-activate-'))
  const file = path.join(dir, 'credentials.sqlite3')
  const legacy = new DatabaseSync(file)
  legacy.exec('CREATE TABLE credentials (id TEXT PRIMARY KEY, digest BLOB UNIQUE NOT NULL, record TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)')
  const token = randomBytes(32).toString('base64url')
  legacy.prepare('INSERT INTO credentials (id,digest,record) VALUES (?,?,?)').run('old', tokenHash(token), JSON.stringify({id:'old'}))
  legacy.close()
  let access = new TeamAccess(file)
  t.after(() => {access.close(); fs.rmSync(dir, {recursive:true, force:true})})
  assert.equal(access.authenticate(token).id, 'old')
  assert.equal(access.list()[0].status, 'active')
  const input = {actor_id:'sam', actor_name:'Sam', client:'桌面接入', client_type:'data-agent',
    grants:[{layer:'personal',permissions:['read_memory']}]}
  assert.throws(()=>access.issueActivation({...input, client_type:'invalid'}, 'https://example.org'))
  const config = access.issueActivation(input, 'https://example.org')
  assert.equal(access.list()[0].status, 'pending')
  const origin = 'https://example.org'
  const id = access.preview(config, origin).credential_id
  access.close()
  access = new TeamAccess(file)
  assert.equal(access.preview(config, origin).credential_id, id)
  assert.equal(access.preview(config, origin + '.invalid'), null)
  assert.equal(access.preview({...config, server_url:origin + '.invalid'}, origin + '.invalid'), null)
  assert.equal(access.preview({...config, ciphertext:config.ciphertext.slice(1)}, origin), null)
  assert.equal(access.preview({...config, key_id:'other'}, origin), null)
  const other = new TeamAccess(path.join(dir,'other.sqlite3'))
  try { assert.equal(other.preview(config, origin), null) } finally { other.close() }
  assert.equal(access.revoke(id), true)
  assert.equal(access.activate(config, origin), null)
  const second = access.issueActivation({...input, client_type:'api'}, 'https://example.org')
  assert.equal(access.list()[0].status, 'pending')
  t.mock.timers.enable({apis:['Date'], now:Date.now()})
  t.mock.timers.tick(1800001)
  assert.equal(access.list()[0].status, 'expired')
  assert.equal(access.activate(second, origin), null)
  assert.equal(access.preview(second, origin), null)
  const expired = access.list()[0]
  const fresh = access.reissue(expired.id, {expected_status:'expired', valid_minutes:1}, origin).envelope
  const pending = access.list()[0]
  assert.equal(pending.expires_at - pending.issued_at, 60000)
  const next = access.reissue(pending.id, {expected_status:'pending', valid_minutes:525600}, origin).envelope
  assert.equal(access.activate(fresh, origin), null)
  const last = access.preview(next, origin)
  const revised = [{layer:'personal', permissions:['read_profile']}]
  access.update(last.credential_id, revised)
  const {token:active} = access.activate(next, origin)
  t.mock.timers.tick(525600 * 60000 + 1)
  assert.deepEqual(access.preview(next, origin), last)
  assert.deepEqual(access.authenticate(active).grants, revised)
  assert.equal(access.activate(next, origin), null)
  for (const value of [null, 0, '30', 1.5, 525601]) assert.throws(() => access.issueActivation({...input, valid_minutes:value}, origin))
})
