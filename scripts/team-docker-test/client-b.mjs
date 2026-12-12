// 两阶段之间保持容器自身的 /state；它只保存这个测试成员的连接。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { importTeamConnection } from '../../lib/team-client.mjs'

const mode = process.argv[2]
const origin = process.env.TEST_ORIGIN
const tokenPath = '/state/token'
const recordPath = '/state/read.json'
const marker = 'DockerTeamPhaseTwoSignal'
process.umask(0o077)

async function credential() {
  if (mode !== 'online') return JSON.parse(fs.readFileSync('/state/identity.json', 'utf8'))
  const identity = await importTeamConnection('/fixture/access.nebula', {
    trustOrigin: origin,
    vault: {
      read: () => fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8') : null,
      write: (_, token) => fs.writeFileSync(tokenPath, token, { mode: 0o600 })
    }
  })
  assert.equal(identity.client_type, 'mcp')
  fs.writeFileSync('/state/identity.json', JSON.stringify(identity))
  return identity
}
const identity = await credential()
const token = fs.readFileSync(tokenPath, 'utf8')
const grant = identity.grants.find(row => row.layer === 'project')
assert.ok(grant)
const scope = { scope: 'project', workspace_id: grant.workspace_id, project_id: grant.project_id }

function tool(name, args, expectError = false) {
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
  const response = spawnSync(process.execPath, ['/nebula/bin/nebula.mjs','mcp'], {
    encoding: 'utf8', input: JSON.stringify(request) + '\n', timeout: 25000,
    env: { ...process.env, NEBULA_TEAM_URL: origin, NEBULA_TEAM_TOKEN: token }
  })
  assert.equal(response.status, 0, response.stderr)
  const msg = JSON.parse(response.stdout)
  assert.equal(msg.id, 1)
  if (expectError) {
    assert.match(JSON.stringify(msg.error ?? (msg.result?.isError && msg.result.content)), /HTTP 403/)
    return
  }
  assert.ok(!msg.error && !msg.result.isError, JSON.stringify(msg))
  return JSON.parse(msg.result.content[0].text)
}
async function history(id) {
  return fetch(new URL('/api/team/history?id=' + encodeURIComponent(id), origin), {
    headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000)
  })
}
if (mode === 'online' || mode === 'restored') {
  const profiles = tool('get_applicable_profiles', scope)
  assert.ok(profiles.items.some(i => i.layer === 'project' && i.title === 'DockerProjectProfile'), JSON.stringify(profiles))
  const matches = tool('search_memories', { ...scope, query: marker })
  const hit = matches.hits.find(i => JSON.stringify(i).includes(marker))
  assert.ok(hit)
  assert.ok(matches.history_id)
  const snapshot = await history(matches.history_id)
  assert.equal(snapshot.status, 200)
  assert.ok((await snapshot.json()).result.hits.some(i => i.id === hit.id))
  if (mode === 'online') fs.writeFileSync(recordPath, JSON.stringify({ id: hit.id, history: matches.history_id }))
  else assert.equal(hit.id, JSON.parse(fs.readFileSync(recordPath)).id)
  console.log(JSON.stringify({ mode, profile_count: profiles.items.length, entry_id: hit.id, history_http: 200 }))
} else {
  assert.equal(mode, 'restricted')
  tool('search_memories', { ...scope, query: marker }, true)
  const saved = JSON.parse(fs.readFileSync(recordPath))
  assert.equal((await history(saved.history)).status, 404)
  console.log(JSON.stringify({ current_search: 403, previous_history: 404 }))
}
