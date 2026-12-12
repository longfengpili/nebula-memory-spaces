import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryRelations, latestSourceAnchors } from '../lib/relations/memory-relations.mjs'

test('明确引用自动关联，内容相似的候选遵循空间，确认后持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-relations-'))
  try {
    const relations = new MemoryRelations(dir)
    const project = { level:'project', workspace_id:'a', project_id:'p' }
    const memories = [
      { ...project, id:'new', title:'SecretPageTile 关卡漏斗复盘', text:'SecretPageTile 使用 user_level。\n[原件](/memories?memory=origin)' },
      { ...project, id:'old', title:'SecretPageTile 关卡漏斗口径', text:'SecretPageTile 使用 user_level。' },
      { ...project, id:'generic', title:'留存漏斗', text:'漏斗' },
      { ...project, id:'other', workspace_id:'b', title:'SecretPageTile 关卡漏斗口径', text:'SecretPageTile 使用 user_level。' },
      { ...project, id:'origin', title:'指定旧报告', text:'' }
    ]
    const edges = relations.edges(memories)
    assert.deepEqual(edges.map(({ from, to, type }) => [from, to, type]), [['new', 'origin', 'reference']])
    const suggestions = relations.suggestions(memories, 'new', edges)
    assert.deepEqual(suggestions.map(item => item.id), ['old'])
    assert.match(suggestions[0].reason, /user_level|secretpagetile/i)
    relations.confirm(memories, { from:'new', to:'old', type:'difference' })
    relations.confirm(memories, { from:'new', to:'old', type:'difference' })
    assert.throws(() => relations.confirm(memories, { from:'new', to:'missing', type:'reference' }))
    assert.equal(new MemoryRelations(dir).edges(memories).filter(edge => edge.type === 'difference').length, 1)
    assert.equal(relations.suggestions(memories, 'new', relations.edges(memories)).length, 0)
  } finally {
    fs.rmSync(dir, { recursive:true, force:true })
  }
})

test('原件取最新确认的非原件关联，保留明确自动来源作为后备', () => {
  const items = [
    {id:'file', level:'source'}, {id:'orig', level:'personal_knowledge', source_kind:'registered_source'},
    {id:'orphan', level:'source'}, {id:'profile', level:'ordinary', kind:'profile'}, {id:'wiki', level:'personal_knowledge'}
  ]
  const edges = [
    {from:'file', to:'wiki', type:'source', confirmed_at:'2026-11-28T09:00:00Z'},
    {from:'profile', to:'file', type:'source', confirmed_at:'2026-11-28T10:00:00Z'},
    {from:'wiki', to:'orig', type:'reference', automatic:true},
    {from:'file', to:'orphan', type:'source', confirmed_at:'2026-11-28T11:00:00Z'},
    {from:'missing', to:'orphan', type:'source', confirmed_at:'2026-11-28T12:00:00Z'}
  ]
  assert.deepEqual(latestSourceAnchors(items, edges), { file:'profile', orig:'wiki' })
})

test('关联理由随确认保存，也可补填、编辑和清空', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-relation-reasons-'))
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }))
  const relations = new MemoryRelations(dir)
  const memories = [{id:'a'}, {id:'b'}, {id:'c'}]
  const old = relations.confirm(memories, { from:'a', to:'b', type:'difference' })
  const created = relations.confirm(memories, { from:'b', to:'c', type:'related', reason:'  使用同一批样本  ' })
  relations.annotate(relations.edges(memories), { from:'b', to:'a', reason:'过滤条件不同' })
  const store = new MemoryRelations(dir)
  assert.deepEqual(store.edges(memories), [
    { ...old, reason:'过滤条件不同' },
    { ...created, from:'b', to:'c', type:'related', reason:'使用同一批样本' }
  ])
  relations.confirm(memories, { from:'b', to:'c', type:'related' })
  assert.equal(store.edges(memories)[1].reason, '使用同一批样本')
  relations.annotate(relations.edges(memories), { from:'b', to:'c', reason:' ' })
  assert.equal(store.edges(memories)[1].reason, undefined)
  assert.throws(() => relations.annotate(relations.edges(memories), { from:'a', to:'c', reason:'不存在' }))
  assert.throws(() => relations.confirm(memories, { from:'a', to:'b', type:'difference', reason:42 }))
})

test('自动关联可以补填理由并保留自动引用属性', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-relation-reasons-'))
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }))
  const relations = new MemoryRelations(dir)
  const memories = [{id:'a', reference_ids:['b']}, {id:'b'}]
  const [edge] = relations.edges(memories)
  relations.annotate([edge], { from:'b', to:'a', reason:'引用了计算说明' })
  assert.deepEqual(new MemoryRelations(dir).edges(memories), [{ ...edge, reason:'引用了计算说明' }])
  assert.deepEqual(relations.edges([{id:'a'}, {id:'b'}]), [])
})

test('星图直接关联的理由在图关系反向读取时仍然可见', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-relation-reasons-'))
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }))
  const relations = new MemoryRelations(dir)
  relations.annotate(relations.graphRelations([['a', 'b']]), { from:'a', to:'b', reason:'同一主题' })
  assert.deepEqual(new MemoryRelations(dir).graphRelations([['b', 'a']]), [
    {from:'b', to:'a', type:'related', automatic:true, reason:'同一主题'}
  ])
  assert.deepEqual(relations.edges([{id:'a'}, {id:'b'}]), [])
})
