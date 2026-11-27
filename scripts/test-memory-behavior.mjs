import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { LocalBackend } from '../lib/engine.mjs'

const DAY = 86_400_000

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-behavior-'))
  const spaces = path.join(root, 'spaces')
  const settings = path.join(spaces, 'settings', 'memory-behavior.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return {
    root, spaces,
    configure(auto_strengthen, auto_forget, auto_forget_paused_at) {
      fs.writeFileSync(settings, JSON.stringify({ auto_strengthen, auto_forget, auto_forget_paused_at }))
    },
  }
}

test('本地四臂召回跟随设置，关闭自动强化不写访问和连接', async (t) => {
  const { root, spaces, configure } = setup(t)
  const prior = process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR = spaces
  const local = new LocalBackend({ cfg: { dataDir: path.join(root, 'memory') }, log() {} })
  try {
    await local.init()
    const old = Date.now() - DAY
    const one = await local.remember({ text: '透明鳞片已测量', kind: 'fact', ts: old, stability: 300 })
    const two = await local.remember({ text: '青色鳞片已复核', kind: 'fact', ts: old, stability: 300 })
    const ordinary = await local.recallFragments('鳞片', { topK: 6, trackAccess: false })
    assert.ok(ordinary.stats.arms.activation > 0)

    configure(false, true)
    const quiet = await local.recallFragments('鳞片', { topK: 6 })
    assert.equal(quiet.stats.arms.activation, ordinary.stats.arms.activation)
    assert.ok(quiet.picked.some(hit => hit.id === one.id))
    assert.equal(quiet.hebbian.pairs, 0)
    assert.equal(local.mem.nodes.get(one.id).access, 0)
    assert.equal(local.mem.nodes.get(two.id).access, 0)

    configure(true, true)
    const learning = await local.recallFragments('鳞片', { topK: 6 })
    assert.ok(learning.stats.arms.activation > 0)
    assert.ok(learning.hebbian.pairs > 0)
    assert.ok(local.mem.nodes.get(one.id).access > 0)
  } finally {
    await local.close()
    if (prior === undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR = prior
  }
})

test('关闭自动遗忘暂停分数衰减和维护归档，允许手动忘记', async (t) => {
  const { root, spaces, configure } = setup(t)
  const prior = process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR = spaces
  const local = new LocalBackend({ cfg: { dataDir: path.join(root, 'memory') }, log() {} })
  try {
    await local.init()
    const now = Date.now()
    const active = await local.remember({ text: '可逆老记忆', ts: now - DAY * 130, importance: 0.4 })
    const second = await local.remember({ text: '可逆小记忆', ts: now - DAY * 130, importance: 0.4 })
    await local.mem.link(active.id, second.id, 0.1, { kind: 'hebbian', lastFired: now - DAY * 130 })
    configure(true, false, now - DAY * 129)
    const node = local.mem.nodes.get(active.id)
    const score = async (when) => (await local.recallFragments('可逆老记忆', { now: when, trackAccess: false }))
      .picked.find(hit => hit.id === active.id)?.score

    const frozenScore = await score(now)
    assert.ok(frozenScore > 0.85)
    assert.equal(frozenScore, await score(now + 2 * DAY))
    const paused = await local.tick({ now })
    assert.equal(paused.archived, 0)
    assert.equal(paused.edgesDecayed, 0)
    assert.equal(node.dormant, false)
    assert.equal(node.importance, 0.4)

    configure(true, true)
    assert.equal((await local.tick({ now })).archived, 2)
    assert.equal(node.archived, true)
    configure(true, false, now)
    assert.equal((await local.mem.restore(active.id)).changed, true)
    assert.equal(node.archived, false)
    assert.equal(node.archivedAt, 0)
    configure(true, true)
    await local.tick({ now: Date.now() })
    assert.equal(node.archived, false)
    assert.equal(node.dormant, false)
    assert.equal((await local.forget(active.id)).ok, true)
    assert.equal((await local.mem.restore(active.id)).error, 'not_found')
    assert.equal(local.mem.nodes.has(active.id), false)
  } finally {
    await local.close()
    if (prior === undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR = prior
  }
})

test('MCP 默认库和命名空间读取最新设置并保留手动忘记', { timeout: 10000 }, async (t) => {
  const { root, spaces, configure } = setup(t)
  const memoryDir = path.join(root, 'memory')
  const scopes = [undefined, 'alternate']
  const now = Date.now()
  for (const ns of scopes) {
    const dir = ns ? path.join(memoryDir, '__ns__', ns) : memoryDir
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'nodes.jsonl'), JSON.stringify({
      id: 'old', kind: 'note', text: '可追溯的记忆', tags: [], ts: now - 60 * DAY,
      lastAccessAt: now - 60 * DAY, importance: 0.5, access: 0,
    }) + '\n' + JSON.stringify({
      id: 'archived', kind: 'note', text: '可复原的记忆', tags: [], ts: now - 130 * DAY,
      lastAccessAt: now - 130 * DAY, importance: 0.5, access: 0, archived: true, dormant: true,
    }) + '\n')
  }
  configure(false, false, now - 60 * DAY)
  const child = spawn(process.execPath, ['mcp-server.mjs'], {
    env: { ...process.env, NEBULA_DATA_DIR: memoryDir, NEBULA_SPACES_DIR: spaces, NEBULA_WORKSPACE_ID: 'default' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  lines.on('line', line => {
    const message = JSON.parse(line)
    const resolve = pending.get(message.id)
    pending.delete(message.id)
    resolve?.(message)
  })
  let id = 0
  async function call(name, args) {
    const input = { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }
    const response = await new Promise(resolve => {
      pending.set(id, resolve)
      child.stdin.write(JSON.stringify(input) + '\n')
    })
    assert.equal(response.error, undefined, JSON.stringify(response.error))
    return response.result.content[0].text
  }
  const score = async (namespace) => Number((await call('recall', { query: '可追溯的记忆', namespace }))
    .match(/score ([.\d]+)/)?.[1])
  try {
    for (const namespace of scopes) assert.equal(await score(namespace), 1)
    configure(false, true)
    for (const namespace of scopes) assert.ok(await score(namespace) < 0.2)
    configure(false, false, now)
    for (const namespace of scopes) {
      const args = { id: 'archived', namespace }
      assert.match(await call('recall', { query: '可复原的记忆', namespace }), /无匹配/)
      assert.equal(JSON.parse(await call('restore', args)).changed, true)
      assert.equal(JSON.parse(await call('restore', args)).changed, false)
      assert.match(await call('recall', { query: '可复原的记忆', namespace }), /可复原的记忆/)
      assert.equal(JSON.parse(await call('forget', { id: 'old', namespace })).ok, true)
    }
  } finally {
    child.stdin.end()
    await exited
  }

  for (const namespace of scopes) {
    const dir = namespace ? path.join(memoryDir, '__ns__', namespace) : memoryDir
    const restored = fs.readFileSync(path.join(dir, 'nodes.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).findLast(node => node.id === 'archived')
    assert.equal(restored.dormant, false)
    assert.notEqual(restored.archived, true)
    assert.ok(restored.lastAccessAt >= now)
  }
})
