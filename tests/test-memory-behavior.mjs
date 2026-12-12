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

test('MCP 阻止未迁移旧库的读写，保留旧命名空间及其原文', { timeout:10000 }, async t => {
  const { root, spaces } = setup(t)
  const memoryDir = path.join(root, 'memory')
  const namespaceDir = path.join(memoryDir, '__ns__', 'alternate')
  fs.mkdirSync(namespaceDir, { recursive:true })
  const ledger = path.join(namespaceDir, 'nodes.jsonl')
  const original = JSON.stringify({ id:'old', kind:'note', text:'可追溯的记忆', ts:Date.now() }) + '\n'
  fs.writeFileSync(ledger, original)
  const env = { ...process.env, HOME:root, USERPROFILE:root, NEBULA_OWNER_DIRECTORY:path.join(root,'owners'),
    NEBULA_DATA_DIR:memoryDir, NEBULA_SPACES_DIR:spaces, NEBULA_WORKSPACE_ID:'default' }
  for (const key of ['NEBULA_INSTANCE_ID','NEBULA_TEAM_URL','NEBULA_TEAM_TOKEN']) delete env[key]
  const child = spawn(process.execPath, ['bin/nebula.mjs','mcp'], {
    env,
    stdio:['pipe', 'pipe', 'inherit']
  })
  const exited = once(child, 'exit')
  const replies = createInterface({ input:child.stdout })[Symbol.asyncIterator]()
  async function call(name, arguments_) {
    child.stdin.write(JSON.stringify({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name, arguments:arguments_ } }) + '\n')
    return JSON.parse((await replies.next()).value)
  }
  try {
    assert.match((await call('search_memories', { query:'可追溯的记忆' })).error.message, /仍有记录.*迁移/)
    assert.match((await call('submit_memory', { scope:'personal', text:'新记录' })).error.message, /仍有记录.*迁移/)
    assert.match((await call('forget', { id:'old' })).error.message, /已停用/)
    assert.equal(fs.readFileSync(ledger, 'utf8'), original)
    assert.deepEqual(fs.readdirSync(namespaceDir), ['nodes.jsonl'])
  } finally {
    child.stdin.end()
    await exited
  }
})
