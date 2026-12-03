import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import http from 'node:http'
import { once } from 'node:events'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { importTeamConnection } from '../lib/team-client.mjs'

async function fixture(t, type = 'api') {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nebula-import-')))
  t.after(() => rm(home, {recursive:true, force:true}))
  const input = path.join(home, 'issued.json')
  const spec = {version:2, server_url:'https://example.org', key_id:'test-key', ciphertext:'sealed-1'}
  await writeFile(input, JSON.stringify(spec))
  const file = path.join(home, '.nebula-memory', 'connections', type + '.json')
  const tokens = new Map()
  const calls = []
  const identity = {credential_id:'id1', actor_id:'member1', actor_name:'团队成员', client:'client1', client_type:type,
    grants:[{layer:'workspace', workspace_id:'ws', workspace_name:'工作区', permissions:['read']}]}
  const preview = {client_type:type, credential_id:"id1"}
  const options = {home, trustOrigin:spec.server_url, env:{}, vault:{read:k => tokens.get(k), write:(k,v) => tokens.set(k,v)},
    async fetcher(url, req) {
      calls.push(new URL(url).pathname)
      if (req.method === 'POST') {
        assert.deepEqual(JSON.parse(req.body), spec)
        assert.equal(req.redirect, 'error')
      }
      if (calls.at(-1) === '/api/team/activation-preview') return Response.json(preview)
      if (calls.at(-1) === '/api/team/activate') return Response.json({token:'test-secret'})
      assert.equal(req.headers.authorization, 'Bearer test-secret')
      return Response.json({...identity, extra:'test-secret'})
    }}
  return {input, options, spec, file, tokens, calls, identity, preview}
}

for (const type of ['data-agent', 'api', 'mcp']) {
  test(type + ' 导入、身份确认和重复使用', async t => {
    const {input, options, spec, file, calls} = await fixture(t, type)
    const result = await importTeamConnection(input, options)
    assert.equal(result.actor_name, '团队成员')
    assert.doesNotMatch(JSON.stringify(result), /test-secret|activation-once/)
    const digest = createHash('sha256').update(type === 'data-agent' ?
      '["https://example.org", "data-agent", "id1"]' : spec.server_url + '\nid1').digest('hex')
    assert.deepEqual(JSON.parse(await readFile(file)), {version:1, server_url:spec.server_url, client_type:type,
      credential_id:'id1', credential_ref:'NebulaMemory/' + type + '/' + digest})
    await importTeamConnection(input, {...options, trustOrigin:undefined})
    assert.deepEqual(calls, ['/api/team/activation-preview','/api/team/activate','/api/team/identity',
      '/api/team/activation-preview','/api/team/identity'])
  })
}

test('拒绝环境覆盖、误替换和身份不一致，保留既有文件', async t => {
  const {input, options, spec, file, calls, identity, preview} = await fixture(t)
  await assert.rejects(importTeamConnection(input, {...options, env:{NEBULA_TEAM_URL:''}}))
  assert.equal(calls.length, 0)
  await importTeamConnection(input, options)
  const old = await readFile(file, 'utf8')
  preview.credential_id = 'id2'
  for (const replaceId of [undefined, 'unrelated']) {
    await assert.rejects(importTeamConnection(input, {...options, replaceId}), err =>
      ['https://example.org', 'api', 'id1', 'id2'].every(value => err.message.includes(value)))
  }
  assert.equal(calls.filter(x => x === '/api/team/activate').length, 1)
  await assert.rejects(importTeamConnection(input, {...options, replaceId:'id1'}))
  assert.equal(await readFile(file, 'utf8'), old)
  identity.credential_id = 'id2'
  await importTeamConnection(input, {...options, replaceId:'id1'})
  assert.equal(JSON.parse(await readFile(file)).credential_id, 'id2')
})

test('当前系统用户通过命令行实际导入 data-agent 文件', {skip:!['win32','darwin'].includes(process.platform)}, async t => {
  const {input, options, spec, identity, file} = await fixture(t, 'data-agent')
  const server = http.createServer((req, res) => {
    if (req.url === '/api/team/activation-preview') res.end(JSON.stringify({client_type:'data-agent', credential_id:identity.credential_id}))
    else if (req.url === '/api/team/activate') res.end(JSON.stringify({token:'native-test-token'}))
    else if (req.url === '/api/team/identity' && req.headers.authorization === 'Bearer native-test-token') res.end(JSON.stringify(identity))
    else { res.writeHead(401); res.end() }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  spec.server_url = 'http://127.0.0.1:' + server.address().port
  identity.credential_id = randomUUID()
  await writeFile(input, JSON.stringify(spec))
  const material = '["' + spec.server_url + '", "data-agent", "' + identity.credential_id + '"]'
  const ref = 'NebulaMemory/data-agent/' + createHash('sha256').update(material).digest('hex')
  const run = promisify(execFile)
  t.after(() => process.platform === 'darwin' ?
    run('/usr/bin/security', ['delete-generic-password', '-s', 'NebulaMemory', '-a', ref]).catch(() => {}) :
    run('cmdkey.exe', ['/delete:' + ref], {windowsHide:true}).catch(() => {}))
  const env = {...process.env, HOME:options.home, USERPROFILE:options.home}
  delete env.NEBULA_TEAM_TOKEN
  delete env.NEBULA_TEAM_URL
  const {stdout, stderr} = await run(process.execPath, ['scripts/team-connect.mjs', '--input', input, '--trust-origin', spec.server_url],
    {cwd:new URL('../', import.meta.url), windowsHide:true, env})
  assert.doesNotMatch(stdout + stderr, /native-test-token|activation-once/)
  assert.deepEqual(JSON.parse(stdout), identity)
  assert.equal(JSON.parse(await readFile(file)).credential_ref, ref)
})

test('并发替换锁在取凭据前生效', async t => {
  const {input, options} = await fixture(t)
  let started, resume
  const reading = new Promise(resolve => { started = resolve })
  const pause = new Promise(resolve => { resume = resolve })
  const first = importTeamConnection(input, {...options, vault:{...options.vault, async read() { started(); await pause }}})
  await reading
  try { await assert.rejects(importTeamConnection(input, options), /锁|并行|正在/) }
  finally { resume(); await first }
})

test('未知服务源和明文签发文件在联网前被拒绝', async t => {
  const {input, options, spec, calls} = await fixture(t)
  for (const trustOrigin of [undefined, 'https://other.example.org', spec.server_url + '/']) {
    await assert.rejects(importTeamConnection(input, {...options, trustOrigin}), /地址|trust-origin/)
  }
  for (const invalid of [{...spec, activation_code:'secret'}, {version:1, server_url:spec.server_url,
    client_type:'api', credential_id:'id', activation_code:'secret'}]) {
    await writeFile(input, JSON.stringify(invalid))
    await assert.rejects(importTeamConnection(input, options), /密封/)
  }
  assert.deepEqual(calls, [])
})
