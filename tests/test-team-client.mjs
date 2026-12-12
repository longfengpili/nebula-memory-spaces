import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { resolveTeamClient, teamApiRequest } from '../lib/team-client.mjs'

async function fixture(t, type) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nebula-client-')))
  t.after(() => rm(home, { recursive:true, force:true }))
  const dir = path.join(home, '.nebula-memory', 'connections')
  await mkdir(dir, { recursive:true })
  const calls = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    calls.push({ route:req.url, auth:req.headers.authorization, body:body && JSON.parse(body) })
    if (req.url === '/api/team/activation-preview') res.end(JSON.stringify({client_type:type, credential_id:config.credential_id}))
    else if (req.url === '/api/team/activate') res.end(JSON.stringify({token:'fixture-bearer'}))
    else if (req.url === '/api/team/identity' && req.headers.authorization === 'Bearer fixture-bearer') {
      res.end(JSON.stringify({client_type:type, credential_id:config.credential_id, actor_id:'member1',
        actor_name:'Member', client:'client1', grants:[]}))
    } else if (req.headers.authorization === 'Bearer fixture-bearer') res.end(JSON.stringify({ok:true}))
    else { res.writeHead(401); res.end('{}') }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const config = { version:1, client_type:type, server_url:'http://127.0.0.1:' + server.address().port,
    credential_id:randomUUID() }
  const digest = createHash('sha256').update(config.server_url + '\n' + config.credential_id).digest('hex')
  config.credential_ref = 'NebulaMemory/' + type + '/' + digest
  const file = path.join(dir, type + '.json')
  await writeFile(file, JSON.stringify(config))
  return { home, file, config, calls }
}

test('已安装连接只从凭据库读取，篡改文件或旧明文配置均被拒绝', async t => {
  const {home, file, config, calls} = await fixture(t, 'mcp')
  const options = {home, env:{}, vault:{read:key => key === config.credential_ref ? 'fixture-bearer' : null}}
  assert.equal((await resolveTeamClient('mcp', options)).token, 'fixture-bearer')
  for (const change of [{server_url:'https://example.invalid'}, {credential_id:'other'}, {client_type:'api'},
    {activation_code:'fixture-once', credential_ref:undefined}]) {
    await writeFile(file, JSON.stringify({...config, ...change}))
    await assert.rejects(resolveTeamClient('mcp', options))
  }
  await writeFile(file, JSON.stringify(config))
  await assert.rejects(resolveTeamClient('mcp', {...options, vault:{read:() => null}}), /缺少/)
  assert.equal(calls.length, 0)
})

test('缺失配置保留本机入口，异常配置或不可用的凭据库拒绝接入', async t => {
  const { home, file, calls } = await fixture(t, 'api')
  assert.equal(await resolveTeamClient('mcp', { home, env:{} }), null)
  await assert.rejects(resolveTeamClient('api', { home, env:{}, vault:{ read:() => { throw Error('vault unavailable') } } }), /vault unavailable/)
  assert.equal(calls.length, 0)
  await writeFile(file, 'broken')
  await assert.rejects(resolveTeamClient('api', { home, env:{} }), /无法读取/)
  await assert.rejects(teamApiRequest('../outside'), /路径/)
})

test('真实客户端入口使用当前系统用户凭据，第二次调用无需激活码', { skip:!['win32','darwin'].includes(process.platform) }, async t => {
  for (const type of ['mcp', 'api']) {
    const { home, file, config, calls } = await fixture(t, type)
    const env = { ...process.env, HOME:home, USERPROFILE:home }
    delete env.NEBULA_TEAM_URL
    delete env.NEBULA_TEAM_TOKEN
    const hash = createHash('sha256').update(config.server_url + '\n' + config.credential_id).digest('hex')
    const target = 'NebulaMemory/' + type + '/' + hash
    t.after(async () => {
      const run = promisify(execFile)
      if (process.platform === 'darwin') {
        await run('/usr/bin/security', ['delete-generic-password', '-s', 'NebulaMemory', '-a', target]).catch(() => {})
      } else {
        await run('cmdkey.exe', ['/delete:' + target], { windowsHide:true }).catch(() => {})
      }
    })
    async function invokeClient() {
      const args = type === 'mcp' ? ['bin/nebula.mjs','mcp'] : ['--input-type=module', '-e',
        "import { teamApiRequest } from './lib/team-client.mjs'; console.log(JSON.stringify(await teamApiRequest('stats')))"]
      const child = spawn(process.execPath, args, { env, windowsHide:true, cwd:new URL('../', import.meta.url) })
      let output = '', errors = ''
      child.stdout.on('data', chunk => { output += chunk })
      child.stderr.on('data', chunk => { errors += chunk })
      const done = once(child, 'close')
      child.stdin.end(type === 'mcp' ? JSON.stringify({ id:1, method:'tools/call', params:{ name:'get_memory_stats', arguments:{} } }) + '\n' : '')
      const [code] = await done
      assert.equal(code, 0, errors)
      assert.doesNotMatch(output + errors, /fixture-bearer|fixture-once/)
      const result = JSON.parse(output)
      assert.equal(type === 'mcp' ? JSON.parse(result.result.content[0].text).ok : result.ok, true)
    }
    const issued = path.join(home, 'issued.json')
    await writeFile(issued, JSON.stringify({version:2, server_url:config.server_url, key_id:'key', ciphertext:'sealed'}))
    await promisify(execFile)(process.execPath, ['scripts/team-connect.mjs', '--input', issued,
      '--trust-origin', config.server_url], {env, cwd:new URL('../', import.meta.url), windowsHide:true})
    await Promise.all([invokeClient(), invokeClient()])
    await invokeClient()
    assert.equal(calls.filter(c => c.route === '/api/team/activate').length, 1)
    assert.equal(calls.filter(c => c.route === '/api/team/stats').length, 3)
    assert.equal(JSON.parse(await readFile(file, 'utf8')).credential_ref, target)
  }
})
