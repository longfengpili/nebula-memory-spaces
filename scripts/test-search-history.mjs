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
  const remaining = history.prune(now)
  assert.equal(remaining.length, 1000)
  assert.equal(remaining[0], id(now))
  assert.equal(fs.existsSync(history.file(expired)), false)
  assert.equal(fs.existsSync(history.file(id(now - 1000))), false)
})
