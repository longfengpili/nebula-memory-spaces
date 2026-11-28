import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SearchHistory, businessSearchSnapshot } from '../lib/search-history.mjs'

test('检索快照保留实际命中和分路记录，不存记忆正文', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const snapshot = businessSearchSnapshot({
    hits:[{ path:'native/first', title:'分母口径', definition:'不应落盘的正文', level:'project' }],
    profile:{ items:[{ path:'native/profile', title:'背景知识' }] },
    recall:{ lexical:[{ path:'native/first', reason:'标题命中' }], profile:[{ path:'native/profile', reason:'画像' }] }
  }, { workspace_id:'studio', project_id:'P1', context_id:'C1' })
  const row = history.record({ query:'关卡', client:'data-agent', operation:'search',
    scope:{ kind:'project', workspace_id:'studio', project_id:'P1' }, options:{ top_k:5 }, ...snapshot })
  const other = history.record({ query:'无命中', client:'web', operation:'global-recall',
    scope:{ kind:'all' }, hits:[] })
  assert.equal(history.list({ workspace_id:'studio' }).total, 1)
  assert.equal(history.list({ query:'无命中' }).items[0].status, 'miss')
  const reopened = new SearchHistory(root).get(row.id)
  assert.equal(reopened.recall.profile[0].title, '背景知识')
  assert.equal(reopened.hits[0].title, '分母口径')
  assert.ok(!JSON.stringify(reopened).includes('不应落盘的正文'))
  assert.throws(() => history.remove('../elsewhere'), /编号/)
  assert.equal(history.remove(other.id), true)
  assert.equal(history.clear(), 1)
})

test('历史最多保留最近九十天内的一千条', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-retention-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  fs.mkdirSync(history.root)
  const now = Date.now()
  const id = stamp => stamp + '-00000000-0000-0000-0000-000000000000'
  const expired = id(now - 91 * 24 * 60 * 60 * 1000)
  for (let offset = 0; offset < 1001; offset++) {
    const key = id(now - offset)
    fs.writeFileSync(history.file(key), JSON.stringify({ id:key, query:'记录', scope:{kind:'all'} }))
  }
  fs.writeFileSync(history.file(expired), '{}')
  const remaining = history.prune(now).map(row => row.id)
  assert.equal(remaining.length, 1000)
  assert.equal(remaining[0], id(now))
  assert.equal(fs.existsSync(history.file(expired)), false)
  assert.equal(fs.existsSync(history.file(id(now - 1000))), false)
})

test('首页只从有命中的真实检索历史提取去重问题', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-questions-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const record = (query, overrides = {}) => history.record({ query, client:'web',
    operation:'global-recall', scope:{kind:'all'}, hits:[{title:'召回结果'}], ...overrides })
  assert.deepEqual(history.recallQueries(), [])
  record('内置试题', { options:{ homepage_sample:true } })
  record('长'.repeat(2001))
  record('无命中', { hits:[] })
  record('部分来源不可用且无命中', { hits:[], unavailable:['项目'] })
  assert.deepEqual(history.recallQueries(), [])
  record('  真实查询  ')
  record('真实查询')
  record('同事提交的口径', { unavailable:['资料原件'] })
  assert.deepEqual(history.recallQueries().sort(), ['同事提交的口径', '真实查询'])
  record('真实查询', { hits:[] })
  assert.deepEqual(history.recallQueries(), ['同事提交的口径'])
})

test('重复检索更新旧编号和快照，并按最新检索时间排序和保留', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-repeat-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const now = Date.now()
  const legacyTime = now - 60 * 24 * 60 * 60 * 1000
  const entry = { query:'关卡', client:'web', operation:'search',
    scope:{kind:'directory', workspace_id:'studio', project_id:'P1', context_id:'C1', workspace:'原名称'},
    options:{mode:'hybrid', top_k:5}, hits:[{title:'旧结果'}], recall:{lexical:[{title:'旧明细'}]} }
  const legacy = {
    ...entry, id:legacyTime + '-00000000-0000-0000-0000-000000000000',
    at:new Date(legacyTime).toISOString()
  }
  fs.mkdirSync(history.root)
  fs.writeFileSync(history.file(legacy.id), JSON.stringify(legacy))
  const otherId = (now - 1000) + '-00000000-0000-0000-0000-000000000000'
  fs.writeFileSync(history.file(otherId), JSON.stringify({
    ...entry, id:otherId, at:new Date(now - 1000).toISOString(), query:'别的查询'
  }))

  const fresh = history.record({ ...entry, query:'  关卡  ', client:'cli',
    scope:{...entry.scope, workspace:'新名称'}, options:{top_k:5, mode:'hybrid'},
    hits:[{title:'新结果'}], recall:{graph:[{title:'新明细'}]} })
  assert.equal(fresh.id, legacy.id)
  assert.ok(Date.parse(fresh.at) > Date.parse(legacy.at))
  const reopened = new SearchHistory(root)
  assert.deepEqual(reopened.list().items.map(item => item.id), [legacy.id, otherId])
  assert.equal(reopened.list({from:new Date(now).toISOString()}).total, 1)
  assert.equal(reopened.get(legacy.id).hits[0].title, '新结果')
  assert.equal(reopened.get(legacy.id).recall.graph[0].title, '新明细')
  assert.deepEqual(reopened.get(legacy.id).recall.lexical, [])
  assert.equal(reopened.get(legacy.id).scope.workspace, '新名称')
  assert.equal(reopened.get(legacy.id).client, 'cli')
  assert.ok(reopened.prune(now + 40 * 24 * 60 * 60 * 1000).some(row => row.id === legacy.id))

  const project = reopened.record({...entry, scope:{kind:'project', workspace_id:'studio', project_id:'P1'}})
  const version = reopened.record({...entry, options:{...entry.options, version:'1.2'}})
  const directory = reopened.record({...entry, scope:{...entry.scope, context_id:'C2'}})
  assert.equal(new Set([legacy.id, project.id, version.id, directory.id]).size, 4)
  assert.equal(reopened.record({...entry, options:{top_k:5, version:'1.2', mode:'hybrid'}}).id, version.id)
  assert.equal(reopened.list().total, 5)
})
