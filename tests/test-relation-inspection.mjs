import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { MemoryDatabase, memoryDatabaseFile } from '../lib/memory-database.mjs'
import { SourceArchive, deliverySourceId } from '../lib/storage/source-archive.mjs'
import { inspectRelations } from '../lib/relations/relation-inspection.mjs'

const id = (key, workspace = 'workspace-a') => 'business:' + JSON.stringify([workspace, 'native/' + key])
const entryId = (key, workspace = 'workspace-a') => JSON.stringify([workspace, key])
const archiveId = (key, version = 'v001') => 'source-archive:' + key + ':' + version

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'relation-inspection-'))
  const root = path.join(scratch, 'data')
  const database = MemoryDatabase.open(root)
  const archive = new SourceArchive(root, database.db)
  const original = path.join(root, 'fixture.md')
  fs.writeFileSync(original, 'original payload')
  t.after(() => {
    database.close()
    fs.rmSync(scratch, { recursive:true, force:true })
  })
  function add(key, options = {}) {
    const { workspace = 'workspace-a', project = 'project-a', context = 'context-a',
      title = key, body = 'A precisely stated calculation.', status = 'published', ...record } = options
    if (!database.readRecord('workspaces', '', workspace)) {
      database.writeRecord('workspaces', '', workspace, { workspace_id:workspace, name:workspace, storage:'native' })
    }
    const state = database.businessMetadata(workspace)
    database.writeRecord('workspace_state', workspace, 'state', { ...state, projects:{ ...state.projects, [project]:{} } })
    database.putMemory({
      id:entryId(key, workspace), owner_level:'project', entry_type:'memory',
      workspace_id:workspace, project_id:project, context_id:context, title, body, status,
      record:{ id:key, level:'project', status:status === 'published' ? 'confirmed' : status, ...record }
    })
  }
  function save(key, scope = { workspace_id:'workspace-a', project_id:'project-a', context_id:'context-a' }) {
    archive.save({ id:key, version:'v001', title:'An original', scope, files:[{ source:original, name:'fixture.md' }] })
    return path.join(root, 'sources', key, 'v001', '0')
  }
  function inspect(options) {
    const readonly = new DatabaseSync(memoryDatabaseFile(root), { readOnly:true })
    try { return inspectRelations(readonly, root, options) }
    finally { readonly.close() }
  }
  return { add, save, inspect, database, root }
}

test('distinguishes absent, out-of-scope, and hidden targets without disclosing them', t => {
  const { add, inspect, save } = fixture(t)
  const hidden = deliverySourceId({ workspace_id:'workspace-a', project_id:'project-a', context_id:'context-a' }, 'unconfirmed')
  save(hidden)
  add('known-missing', { body:'[missing](/memories?memory=does-not-exist)' })
  add('foreign-source', { workspace:'workspace-b', body:'foreign sentinel confidential body' })
  add('pending-entry', { status:'pending', body:'pending sentinel confidential body' })
  add('referrer', { body:`
  [other](/memories?memory=${encodeURIComponent(id('foreign-source', 'workspace-b'))})
  [pending](/memories?memory=${encodeURIComponent(id('pending-entry'))})
  [archive](/memories?memory=${encodeURIComponent(archiveId(hidden))})
  ` })
  const result = inspect({ workspaceId:'workspace-a', projectId:'project-a' })
  assert.equal(result.issues.filter(item => item.kind === 'reference-missing').length, 1)
  assert.equal(result.issues.filter(item => item.kind === 'reference-inaccessible').length, 3)
  const diagnostics = JSON.stringify(result.issues)
  assert.doesNotMatch(diagnostics, /foreign-source|pending-entry|unconfirmed|workspace-b/)
  assert.ok(!diagnostics.includes(hidden))
  assert.equal(result.nodes.get(id('referrer')).entry_id, entryId('referrer'))
})

test('settings redact endpoints from global audit issues shown in one project', t => {
  const { add, database } = fixture(t)
  add('a-local-record')
  add('foreign-secret-record',{ workspace:'workspace-b' })
  const relation = { from:id('a-local-record'),to:id('foreign-secret-record','workspace-b'),type:'related' }
  database.writeRecord('relations','','edges',[relation])
  const { relationMaintenance } = database
  const scope = { workspace_id:'workspace-a',project_id:'project-a' }
  assert.equal(relationMaintenance.manualAudit(scope).last_scan.issue_count,1)
  assert.equal(relationMaintenance.settings().last_scan,null)
  assert.equal(relationMaintenance.manualAudit().last_scan.issue_count,1)
  const scoped = relationMaintenance.settings(scope)
  assert.equal(scoped.last_scan.issue_count,1)
  assert.equal(scoped.last_scan.issues[0].kind,'edge-inaccessible')
  assert.doesNotMatch(JSON.stringify(scoped),/foreign-secret-record|workspace-b/)
})

test('checks archive registration, payload hashes and explicitly required archive links', t => {
  const { add, inspect, save, root } = fixture(t)
  const corrupt = save('S000001')
  const missing = save('S000002')
  fs.writeFileSync(corrupt, 'corrupt original')
  fs.unlinkSync(missing)
  save('S000003')
  fs.writeFileSync(path.join(root, 'sources', 'S000003', 'v001', 'unexpected'), 'extra payload')
  add('explicit', { archive_id:archiveId('S000004') })
  add('direct', { task_id:'project-import-direct', reference_original:true })
  add('no-archive', { task_id:'project-import-no-archive', reference_original:false })
  add('generic', { task_id:'ordinary-task' })
  const result = inspect()
  assert.deepEqual(result.issues.filter(issue => issue.kind.startsWith('original-')).map(issue => issue.kind).sort(),
    ['original-hash', 'original-invalid', 'original-missing'])
  assert.deepEqual(result.issues.filter(issue => issue.kind === 'source-missing').flatMap(issue => issue.entries).sort(),
    [id('direct'), id('explicit')].sort())
  const archiveOnly = inspect({ changes:{ entries:[], archives:[archiveId('S000002')] } })
  assert.deepEqual(archiveOnly.issues.map(issue => issue.kind), ['original-missing'])
  assert.equal(inspect({ checkFiles:false }).issues.filter(issue => issue.kind.startsWith('original-')).length, 0)
})

test('summarizes duplicate and broken stored edges and compares scoped concepts deterministically', t => {
  const { add, inspect, database } = fixture(t)
  const concept = { concept_key:'active_users', scope:'weekly scope', version:'v2' }
  add('base', concept)
  add('same', concept)
  add('delta', { ...concept, body:'A different precise calculation.' })
  add('other-version', { ...concept, version:'v1' })
  add('older-window', { ...concept, validity:{ from:'2020-01-01', to:'2021-01-01', evidence:'historical fixture' } })
  add('other-scope', { ...concept, scope:'monthly scope' })
  add('other-project', { ...concept, project:'project-b' })
  add('duplicates-a')
  add('duplicates-b')
  add('related-a', { title:'BraidedMetric viewer_monthly', body:'BraidedMetric viewer_monthly uses verified events.' })
  add('related-b', { title:'BraidedMetric viewer_monthly', body:'BraidedMetric viewer_monthly counts selected events.' })
  add('cross-context-related', { context:'context-b', title:'BraidedMetric viewer_monthly', body:'BraidedMetric viewer_monthly counts events.' })
  add('cross-context-concept', { ...concept, context:'context-b' })
  const edge = (from, to, type) => ({ from:id(from), to:id(to), type })
  const existing = { ...edge('base', 'delta', 'related'), confirmed_at:'2025-01-01T00:00:00Z', reason:'existing' }
  database.writeRecord('relations', '', 'edges', [
    existing,
    edge('duplicates-a', 'duplicates-b', 'same'),
    edge('duplicates-b', 'duplicates-a', 'related'),
    edge('base', 'missing', 'related')
  ])
  const result = inspect({ workspaceId:'workspace-a', projectId:'project-a' })
  const find = (from, to, type) => result.candidates.find(item =>
    item.type === type && [item.from, item.to].sort().join() === [id(from), id(to)].sort().join())
  assert.ok(find('base', 'same', 'same'))
  assert.deepEqual(find('base', 'delta', 'difference').existing, existing)
  assert.ok(!result.candidates.some(item => item.type === 'related'))
  const related = inspect({ changes:{ entries:[entryId('related-a')], archives:[] } }).candidates
  assert.ok(related.some(item => item.type === 'related' && [item.from, item.to].includes(id('related-b'))))
  assert.ok(!related.some(item => [item.from, item.to].includes(id('cross-context-related'))))
  assert.ok(!result.candidates.some(item => [item.from, item.to].some(node => node === id('other-project'))))
  assert.ok(!find('base', 'other-version', 'same'))
  assert.ok(!find('base', 'older-window', 'same'))
  assert.ok(!result.candidates.some(item => [item.from, item.to].includes(id('cross-context-related'))))
  assert.ok(result.issues.some(item => item.kind === 'same-identifier-scope-conflict' && item.entries.includes(id('cross-context-concept'))))
  assert.equal(result.issues.filter(item => item.kind === 'edge-duplicate').length, 1)
  assert.equal(result.issues.filter(item => item.kind === 'edge-dangling').length, 1)
  assert.ok(result.issues.some(item => item.kind === 'same-identifier-scope-conflict'))
  assert.equal(new Set(result.candidates.map(item => item.id)).size, result.candidates.length)
  assert.deepEqual(inspect({ workspaceId:'workspace-a', projectId:'project-a' }).candidates, result.candidates)
  const increment = inspect({ workspaceId:'workspace-a', projectId:'project-a', changes:{ entries:[entryId('same')], archives:[] } })
  assert.ok(increment.candidates.some(item => item.type === 'same'))
  assert.ok(increment.candidates.every(item => [item.from, item.to].includes(id('same'))))
  assert.ok(!increment.issues.some(item => ['edge-duplicate', 'edge-dangling'].includes(item.kind)))
  assert.deepEqual(inspect({ changes:{ entries:[], archives:[] } }).candidates, [])
  const previous = result.nodes.get(id('base')).revision
  add('base', { ...concept, note:'source identity changed' })
  assert.notEqual(inspect().nodes.get(id('base')).revision, previous)
})

test('conservatively withholds strong comparisons across unresolved version scope annotations', t => {
  const { add, inspect, database } = fixture(t)
  const concept = { concept_key:'versioned_metric', scope:'Weekly cohort' }
  add('versioned-a', concept)
  add('versioned-b', concept)
  const first = inspect()
  assert.ok(first.candidates.some(item => item.type === 'same'))
  const annotation = { path:'native/versioned-a', revision:'page-revision-fixture', versions:['v1'],
    validity:{ from:'2020-01-01', to:'2021-01-01', evidence:'historical fixture' } }
  const location = createHash('sha256').update(annotation.path).digest('hex')
  database.writeRecord('context_annotations', 'workspace-a', 'project-a_context-a/' + location, annotation)
  const next = inspect()
  assert.ok(!next.candidates.some(item => item.type === 'same'))
  assert.notEqual(next.nodes.get(id('versioned-a')).revision, first.nodes.get(id('versioned-a')).revision)
})

test('keeps explicit update direction, reports a missing successor and rejects cycles', t => {
  const { add, inspect } = fixture(t)
  for (const [old, next] of [['zz-old', 'middle'], ['middle', 'aa-new'], ['cycle-a', 'cycle-b'], ['cycle-b', 'cycle-a'], ['orphan', 'none']]) {
    add(old, { status:'superseded', superseded_by:next })
  }
  add('aa-new')
  const result = inspect()
  assert.deepEqual(result.candidates.filter(item => item.type === 'update').map(({ from, to }) => [from, to]).sort(), [
    [id('middle'), id('aa-new')], [id('zz-old'), id('middle')]
  ])
  assert.equal(result.issues.filter(item => item.kind === 'superseded-cycle').length, 1)
  assert.equal(result.issues.filter(item => item.kind === 'superseded-missing').length, 1)
  assert.equal(result.nodes.get(id('zz-old')).status, 'superseded')
})


test('requires canonical business confirmation before exposing delivery archives', t => {
  const { add, inspect, save, database } = fixture(t)
  const scope = { workspace_id:'workspace-a', project_id:'project-a', context_id:'context-a' }
  const pending = deliverySourceId(scope, 'pending-record')
  const historical = deliverySourceId(scope, 'historical-record')
  save(pending, scope)
  save(historical, scope)
  add('pending-record', { task_id:'pending-record' })
  add('historical-record', { status:'superseded', task_id:'historical-record', superseded_by:'current-record' })
  add('current-record')
  const setStatus = database.db.prepare("UPDATE memory_entries SET attributes=json_set(attributes, '$.record.status', ?) WHERE entry_id=?")
  setStatus.run('pending', entryId('pending-record'))
  setStatus.run('confirmed', entryId('historical-record'))
  const result = inspect()
  assert.equal(result.nodes.has(archiveId(pending)), false)
  assert.equal(result.nodes.has(archiveId(historical)), true)
  assert.ok(result.issues.some(issue => issue.kind === 'source-inaccessible' && issue.entries.includes(id('pending-record'))))
})

test('rechecks source identity, preserves explicit update candidates and limits proposal scope', t => {
  const { add, inspect, save, database } = fixture(t)
  save('S000005')
  const original = archiveId('S000005')
  const concept = { concept_key:'verified_metric', scope:'Weekly cohort' }
  add('linked', { ...concept, archive_id:original })
  add('matching', concept)
  add('past', { status:'superseded', superseded_by:'latest', reference_ids:[id('latest')] })
  add('latest')
  add('foreign-archive')
  save('S000006', { workspace_id:'workspace-a', project_id:'project-b', context_id:'context-a' })
  add('foreign-archive', { archive_id:archiveId('S000006') })
  for (const key of ['personal-a', 'personal-b']) {
    database.putPersonalKnowledge({ id:key, title:key, definition:'Identical personal knowledge', ...concept })
  }
  const first = inspect()
  assert.ok(first.candidates.some(item => item.type === 'update' && item.from === id('past')))
  assert.ok(first.candidates.every(item => item.workspace_id && item.project_id))
  assert.ok(first.issues.some(item => item.kind === 'source-inaccessible' && item.entries.includes(id('foreign-archive'))))
  const scoped = inspect({ workspaceId:'workspace-a', projectId:'project-a' })
  assert.ok(scoped.issues.some(item => item.kind === 'source-inaccessible' && item.entries.includes(id('foreign-archive'))))
  assert.equal(scoped.nodes.get(id('foreign-archive')).archive_id, null)
  const linked = first.nodes.get(id('linked'))
  assert.equal(linked.archive_id, original)
  assert.equal(linked.scope, concept.scope)
  assert.deepEqual(linked.versions, [])
  const prior = first.candidates.find(item => item.type === 'same')
  assert.ok(prior)
  database.db.prepare('UPDATE source_archives SET body=? WHERE id=?').run('Read-only source metadata fixture', 'S000005')
  const next = inspect({ changes:{ entries:[], archives:[original] } })
  assert.notEqual(next.nodes.get(id('linked')).revision, linked.revision)
  assert.notEqual(next.candidates.find(item => item.type === 'same')?.id, prior.id)
  assert.equal(next.candidates.filter(item => item.type === 'same').length, 1)
})
