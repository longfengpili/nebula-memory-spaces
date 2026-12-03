import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { readLegacyMemory } from '../scripts/lib/read-legacy-nebula.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function fixture(t) {
  const temp = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temp, 'nebula-migration-reader-'))
  t.after(() => {
    if (path.dirname(fs.realpathSync(root)) === temp &&
        path.basename(root).startsWith('nebula-migration-reader-')) {
      fs.rmSync(root, { recursive:true, force:true })
    }
  })
  const write = (relative, bytes) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive:true })
    fs.writeFileSync(file, bytes)
  }
  const json = (relative, record) => write(relative, JSON.stringify(record))
  const jsonl = (relative, records) => write(relative, records.map(row => JSON.stringify(row)).join('\n') + '\n')
  return { root, write, json, jsonl }
}

function archive({ write, json }, id, files, other={}) {
  const folder = 'source-archive/' + id + '/v001/'
  const manifest = { id, version:'v001', title:'资料', saved_at:'2026-10-01T00:00:00Z', ...other,
    files:files.map(([name, content], index) => ({
      index, name, size:Buffer.byteLength(content), sha256:digest(content)
    })) }
  json(folder + 'manifest.json', manifest)
  files.forEach(([, content], index) => write(folder + index, content))
  return manifest
}

test('extracts source material, formal text and live profiles without modifying the source', t => {
  const data = fixture(t)
  const { root, write, json, jsonl } = data
  const document = '---\ntitle: 现行条款\n---\n\n# 确认的正文\n适用定义。'
  const transcript = '## 用户 · 2026-10-01T09:00:00Z\n请核对。\n## 助手 · 2026-10-01T09:01:00Z\n已核对。'
  const summary = '## 总结\n交付时核对源表。'
  const wiki = archive(data, 'S000001', [['知识.md', document], ['原件.csv', 'field,value\nx,1\n']],
    { legacy:{ kind:'published_wiki', reading_name:'知识.md' } })
  archive(data, 'S000002', [['聊天.md', transcript]])
  write('source-archive/S000002/v001/chat-summary.md', summary)
  archive(data, 'S000003', [['未整理聊天.md', transcript]])
  archive(data, 'S000004', [['原件.md', '普通原件正文']])

  const a = { id:'a', kind:'profile', text:'先给结论', ts:1790812800000 }
  const b = { id:'b', kind:'profile', text:'交付日期齐全', ts:1790899200000 }
  jsonl('ordinary/personal-profile/nodes.jsonl', [
    { ...a, text:'旧名' }, a, b,
    { ...b, id:'gone', deleted:true }, { ...b, id:'archived', archived:true },
    { ...b, id:'other', kind:'fact' }
  ])
  jsonl('ordinary/personal-profile/edges.jsonl', [
    { a:'a', b:'b', w:0.8, kind:'semantic' }, { a:'b', b:'other' },
    { a:'gone', b:'a', deleted:true }
  ])
  jsonl('ordinary/default/nodes.jsonl', [{ ...b, id:'retired' }])
  jsonl('ordinary/mcp/__ns__/example/nodes.jsonl', [{ ...b, id:'old-mcp' }])
  json('workspaces/team.json', { workspace_id:'team', storage:'native' })
  json('bindings/team/P001_C001.json', { project_id:'P001', context_id:'C001' })
  json('metadata/profiles/personal/profile.json', { id:'a', enabled:false })
  json('metadata/team/P001_C001/annotation.json', { path:'native/m1', versions:['v2'] })
  json('business-memory/team.json', { items:[
    { id:'m1', status:'confirmed', definition:'已发布正文' },
    { id:'m2', status:'pending', definition:'冲突候选' }
  ] })
  json('memory-relations.json', { edges:[{ from:'a', to:'m1' }] })
  json('settings/memory-behavior.json', { auto_reinforce:false })
  jsonl('search-history/query.jsonl', [{ id:'query-x', query:'搜索内容' }])
  const before = fs.readFileSync(path.join(root,'source-archive/S000001/v001/0'))

  const result = readLegacyMemory(root)
  assert.deepEqual(result.profiles.map(row=>row.id), ['a','b'])
  assert.equal(result.profiles[0].text, a.text)
  assert.equal(result.profiles[0].updatedAt, '2026-10-01T00:00:00.000Z')
  assert.equal(result.profiles[0].legacyId, 'ordinary:' + digest(path.join(root,'ordinary','default')) + ':a')
  assert.deepEqual(result.profileEdges.map(edge=>[edge.a,edge.b]), [['a','b']])
  assert.deepEqual(result.retiredLibraries, [
    { name:'default', activeNodes:1,unmapped:1 }, { name:'mcp/__ns__/example', activeNodes:1,unmapped:1 }
  ])
  assert.equal(result.sources.length,4)
  const byId = Object.fromEntries(result.sources.map(source=>[source.manifest.id,source]))
  assert.deepEqual(byId.S000001.manifest,wiki)
  assert.equal(byId.S000001.files[1].path,path.join(root,'source-archive','S000001','v001','1'))
  assert.deepEqual(byId.S000001.document,{ text:'# 确认的正文\n适用定义。',format:'markdown' })
  assert.equal(byId.S000002.summary,summary)
  assert.deepEqual(byId.S000002.document,{ text:summary,format:'markdown' })
  assert.equal(byId.S000003.document,null)
  assert.equal(byId.S000004.document,null)
  assert.deepEqual(fs.readFileSync(path.join(root,'source-archive/S000001/v001/0')),before)
  const values = Object.fromEntries(result.records.map(record=>[record.path,record.value]))
  assert.equal(values['business-memory/team.json'].items[1].status,'pending')
  assert.equal(values['metadata/profiles/personal/profile.json'].enabled,false)
  assert.equal(values['bindings/team/P001_C001.json'].context_id,'C001')
  assert.equal(values['metadata/team/P001_C001/annotation.json'].versions[0],'v2')
  assert.equal(values['memory-relations.json'].edges[0].to,'m1')
  assert.equal(values['settings/memory-behavior.json'].auto_reinforce,false)
  assert.equal(values['search-history/query.jsonl'][0].query,'搜索内容')
})

test('fails closed when original contents mismatch their recorded digest', t => {
  const data = fixture(t)
  archive(data, 'S001001', [['资料.txt','good']])
  data.write('source-archive/S001001/v001/0','badd')
  assert.throws(()=>readLegacyMemory(data.root),/SHA-256/)
})

test('retains history records from the prior per-query layout', t => {
  const data = fixture(t)
  const id = 'query-' + 'a'.repeat(64)
  data.json('search-history/' + id + '.json', { query:'之前的搜索' })
  const result = readLegacyMemory(data.root)
  assert.deepEqual(result.records, [
    { path:'search-history/query.jsonl', value:[{ query:'之前的搜索',id }] }
  ])
})
