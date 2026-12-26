import {ledgerSchema} from './wiki/verification-ledger.mjs'
import { inspectMemorySchema, initializeMemorySchema, migrateProfileSchema } from './memory-schema.mjs'
export { memorySchemaVersion } from './memory-schema.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from './node-sqlite.mjs'
import { randomUUID } from 'node:crypto'
import { indexMemoryText, textCandidates } from './recall/memory-text-index.mjs'
import { MemoryRecords } from './storage/memory-records.mjs'
import { RelationMaintenance } from './relations/relation-maintenance.mjs'
import { listenForArchiveChanges } from './relations/relation-events.mjs'
import { trackBackupChanges } from './backup/backup-snapshot.mjs'
import { MemoryRevisions } from './reviews/memory-revisions.mjs'
import { ProfileStorage } from './profiles/profile-storage.mjs'

export const formalUpdatedAt = Symbol('formalUpdatedAt')

export const memoryDatabaseFile = root => path.join(root, 'nebula.sqlite3')

function restoreRecord({ record, title, body, updated_at }) {
  return Object.defineProperty({ ...record, title, definition:body },formalUpdatedAt,{ value:updated_at })
}

function decode(row) {
  if (!row) return undefined
  const { attributes, entry_id, ...fields } = row
  return { ...JSON.parse(attributes), ...fields, id:entry_id }
}

const memoryHeaders = 'entry_id, record_id, owner_level, entry_type, workspace_id, project_id, context_id, title, status, updated_at, attributes'

export class MemoryDatabase {
  constructor(connection) {
    this.db = connection
    const schema = inspectMemorySchema(this.db)
    this.recordStore = new MemoryRecords(this.db)
    this.profiles = new ProfileStorage(this.db,this.recordStore)
    initializeMemorySchema(this, schema)
    if (!this.db.isReadOnly) this.db.exec(ledgerSchema)
    this.revisions = new MemoryRevisions(this.db)
  }

  migrateProfiles(hasHistory) {
    migrateProfileSchema(this, hasHistory)
  }

  rebuildTextIndex() {
    return this.transaction(()=>{
      this.db.exec("INSERT INTO memory_terms(memory_terms) VALUES ('delete-all')")
      for (const row of this.db.prepare('SELECT rowid,title,body,attributes FROM memory_entries').iterate()) {
        this.indexText(row.rowid,row.title,row.body,JSON.parse(row.attributes).record)
      }
    })
  }

  indexText(rowid,title,body,record) {
    indexMemoryText(this.db,rowid,title,body,record)
  }

  textCandidates(queries, workspace, options) {
    return textCandidates(this.db,queries,workspace,options)
  }

  static open(root, { migration=false } = {}) {
    fs.mkdirSync(root, { recursive:true, mode:0o700 })
    const file = memoryDatabaseFile(root)
    if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error('星域数据库不能重定向')
    const exists = fs.existsSync(file)
    const connection = new DatabaseSync(file)
    try {
      const database = new MemoryDatabase(connection)
      if (!migration && database.readRecord('migration','','pending')) {
        throw new Error('此数据目录的 SQLite 迁移尚未完成')
      }
      if (!exists && migration) database.writeRecord('migration','','pending',true)
      if (!migration) {
        database.relationMaintenance = new RelationMaintenance(root,database)
        listenForArchiveChanges(connection,id=>database.notifyRelationChange('archives',id))
      }
      trackBackupChanges(connection)
      return database
    } catch (error) {
      connection.close()
      throw error
    }
  }

  static prepare(root) {
    if (!fs.existsSync(memoryDatabaseFile(root)) && ['ordinary','business-memory','source-archive','workspaces','bindings']
      .some(name=>fs.existsSync(path.join(root,name)))) {
      throw new Error('发现旧星域数据，请先运行 scripts/migrate-memory-sqlite.mjs 迁移到新目录')
    }
    return MemoryDatabase.open(root)
  }

  close() {
    this.db.close()
  }

  transaction(run, { readOnly = false } = {}) {
    if (this.db.isTransaction) return run()
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
    const changes = !readOnly && this.relationMaintenance ? { entries:new Set(), archives:new Set() } : null
    this.relationChanges = changes
    let result
    try {
      result = run()
      if (result && typeof result.then === 'function') throw new TypeError('数据库事务须同步完成')
      if (changes && (changes.entries.size || changes.archives.size)) this.trackAiChanges(changes.entries,changes.archives)
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.relationChanges = null
    }
    if (changes) this.inspectCommittedRelations({ entries:[...changes.entries],archives:[...changes.archives] })
    return result
  }

  dataVersion() {
    return this.db.prepare('PRAGMA data_version').get().data_version
  }

  trackAiChanges(entries,archives=[]) {
    const event = randomUUID()
    const at = Date.now()
    const put = this.db.prepare(`
      INSERT INTO relation_ai_changes(entry_id,event_id,committed_at)
      SELECT entry_id,?,? FROM memory_entries WHERE entry_id=? AND entry_type='memory' AND status='published'
      ON CONFLICT(entry_id) DO UPDATE SET event_id=excluded.event_id,committed_at=excluded.committed_at
    `)
    for (const id of entries) put.run(event,at,id)
    if (!archives.size && !archives.length) return
    const archiveEvent=this.db.prepare(`
      INSERT INTO relation_ai_archive_changes(entry_id,event_id,committed_at)
      SELECT ?,?,? FROM source_archives WHERE id=? AND version=? AND scope_json IS NULL
        AND id NOT LIKE 'D%' AND CASE WHEN json_valid(provenance_json) THEN json_extract(provenance_json,'$.kind') END='published_wiki'
      ON CONFLICT(entry_id) DO UPDATE SET event_id=excluded.event_id,committed_at=excluded.committed_at
    `)
    for (const key of archives) {
      const [,id,version]=key.split(':')
      archiveEvent.run(key,event,at,id,version)
    }
  }

  notifyRelationChange(kind,id) {
    if (!this.relationMaintenance) return
    if (this.relationChanges) this.relationChanges[kind].add(id)
    else if (!this.db.isTransaction) {
      if (kind==='archives') this.trackAiChanges([], [id])
      this.inspectCommittedRelations({entries:[],archives:[],[kind]:[id]})
    }
  }

  inspectCommittedRelations(changes) {
    try { this.relationMaintenance.committed(changes) }
    catch (error) {
      // Once the ledger can be reached again, the weekly audit can pick up this committed change.
      process.stderr.write('关系增量检查未记录，待下次巡检核对 (' + (error.code ?? error.name) + ')\n')
    }
  }

  registerWorkspace(id) {
    this.recordStore.registerWorkspace(id)
  }

  putMemory(entry) {
    if (!this.db.isTransaction) return this.transaction(()=>this.putMemory(entry))
    if (entry.entry_type === 'profile') {
      this.profiles.putAuthored(entry)
      this.notifyRelationChange('entries',entry.id)
      return
    }
    if (this.db.prepare('SELECT 1 FROM authored_profiles WHERE entry_id=?').get(entry.id)) {
      throw new Error('记忆 ID 已被其他范围或类型占用')
    }
    const previous = entry.entry_type==='memory' ? this.memory(entry.id) : undefined
    if (previous?.record?.manual_revision &&
        JSON.stringify(previous.record.manual_revision)===JSON.stringify(entry.record?.manual_revision) &&
        (previous.title!==entry.title || previous.body!==entry.body || previous.record.scope!==entry.record?.scope)) {
      const { manual_revision: _manualRevision, ...record } = entry.record
      entry = {...entry,record}
    }
    const { id, owner_level, entry_type, workspace_id=null, project_id=null, context_id=null,
      title, body='', status, updated_at=null, ...attributes } = entry
    if (previous?.retrieval_annotations) attributes.retrieval_annotations = previous.retrieval_annotations
    const recordId = owner_level === 'personal' ? id : attributes.record?.id ?? id
    const result = this.db.prepare(`
      INSERT INTO memory_entries (entry_id, record_id, owner_level, entry_type, workspace_id, project_id, context_id,
        title, body, status, updated_at, attributes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (entry_id) DO UPDATE SET owner_level=excluded.owner_level, entry_type=excluded.entry_type,
        workspace_id=excluded.workspace_id, project_id=excluded.project_id, context_id=excluded.context_id,
        title=excluded.title, body=excluded.body, status=excluded.status,
        updated_at=excluded.updated_at, attributes=excluded.attributes
      WHERE memory_entries.record_id=excluded.record_id
        AND memory_entries.owner_level=excluded.owner_level
        AND memory_entries.entry_type=excluded.entry_type
        AND memory_entries.workspace_id IS excluded.workspace_id
        AND memory_entries.project_id IS excluded.project_id
        AND memory_entries.context_id IS excluded.context_id
    `).run(id, recordId, owner_level, entry_type, workspace_id, project_id, context_id,
      title, body, status, updated_at, JSON.stringify(attributes))
    if (!result.changes) throw new Error('记忆 ID 已被其他范围或类型占用')
    this.revisions.record(entry,previous)
    const rowid = this.db.prepare('SELECT rowid FROM memory_entries WHERE entry_id=?').get(id).rowid
    this.indexText(rowid,title,body,attributes.record)
    this.notifyRelationChange('entries',id)
  }

  memoryRevisions(id, context, options) {
    return this.revisions.list(id, context, options)
  }

  memory(id) {
    return decode(this.db.prepare('SELECT * FROM catalog_entries WHERE entry_id = ?').get(id))
  }

  memoriesInWorkspace(workspace, { withBody = true } = {}) {
    const columns = withBody ? '*' : memoryHeaders
    return this.db.prepare("SELECT "+columns+" FROM memory_entries WHERE workspace_id = ? AND entry_type = 'memory' ORDER BY rowid")
      .all(workspace).map(decode)
  }

  workspaceBodies(workspace, records) {
    if (!records.length) return new Map()
    return new Map(this.db.prepare('SELECT record_id,body FROM memory_entries WHERE workspace_id=? ' +
      'AND record_id IN (SELECT value FROM json_each(?))').all(workspace,JSON.stringify(records))
      .map(({record_id,body})=>[record_id,body]))
  }

  recordsInProject(workspace, project, context, projectWide, { withBody = true } = {}) {
    const matchContext = projectWide ? '' : ' AND context_id = ?'
    const columns = withBody ? '*' : memoryHeaders
    return this.db.prepare('SELECT '+columns+' FROM memory_entries WHERE entry_type=? AND workspace_id=? AND project_id=?'+matchContext+' ORDER BY rowid')
      .all('memory',...(projectWide ? [workspace,project] : [workspace,project,context])).map(decode).map(restoreRecord)
  }

  workspaceLevelEntries(workspace, { withBody = true } = {}) {
    const columns = withBody ? '*' : memoryHeaders
    return this.db.prepare("SELECT "+columns+" FROM memory_entries " +
      "WHERE workspace_id=? AND owner_level='workspace' AND entry_type='memory' ORDER BY rowid").all(workspace)
      .map(decode).map(restoreRecord)
  }

  workspaceProjectSources(workspace, records) {
    if (!records.size) return []
    return this.db.prepare("SELECT "+memoryHeaders+" FROM memory_entries " +
      "WHERE workspace_id=? AND owner_level='project' AND entry_type='memory' " +
      'AND record_id IN (SELECT value FROM json_each(?))')
      .all(workspace,JSON.stringify([...records])).map(decode).map(restoreRecord)
  }

  supersededIds(workspace) {
    return this.db.prepare("SELECT record_id AS id FROM memory_entries WHERE workspace_id=? AND status='superseded'")
      .all(workspace).map(row=>row.id)
  }

  *#publishedCatalogBatches(ids, columns) {
    const keys = [...ids]
    for (let i=0;i<keys.length;i+=512) {
      const batch = keys.slice(i,i+512)
      const slots = batch.map(()=>'?').join(',')
      yield this.db.prepare('SELECT '+columns+' FROM catalog_entries WHERE status=? AND entry_id IN ('+slots+')')
        .all('published',...batch)
    }
  }

  entriesById(ids) {
    const items = []
    for (const batch of this.#publishedCatalogBatches(ids,'*')) items.push(...batch.map(decode))
    return items
  }

  entryIdsByWorkspace(ids) {
    const groups = new Map()
    for (const batch of this.#publishedCatalogBatches(ids,'workspace_id, entry_id')) {
      for (const {workspace_id,entry_id} of batch) {
        if (!groups.has(workspace_id)) groups.set(workspace_id,[])
        groups.get(workspace_id).push(entry_id)
      }
    }
    return groups
  }

  catalogProfiles(workspaceId) {
    return this.db.prepare("SELECT entry_id AS id,title,workspace_id,project_id,owner_level,entry_type,updated_at " +
      "FROM authored_profiles WHERE workspace_id=? AND status='published' ORDER BY entry_id").all(workspaceId)
  }

  businessProfileEntries({workspace_id,project_id,context_id}) {
    const rows = this.db.prepare("SELECT *,1+(SELECT count(*) FROM personal_profile_revisions WHERE profile_id=entry_id) AS revision_number FROM authored_profiles WHERE status='published' " +
      "AND workspace_id=? AND project_id IS ? AND context_id IS ? ORDER BY updated_at DESC, entry_id")
    return rows.all(workspace_id,project_id ?? null,context_id ?? null).map(decode)
  }

  personalEntries(type,{revisionNumbers=false} = {}) {
    const table = type === 'profile' ? 'authored_profiles' : 'memory_entries'
    const fields = revisionNumbers ? '*,1+(SELECT count(*) FROM personal_profile_revisions WHERE profile_id=entry_id) AS revision_number' : '*'
    return this.db.prepare('SELECT '+fields+' FROM '+table+' WHERE workspace_id IS NULL AND owner_level = ? AND entry_type = ? ORDER BY entry_id')
      .all('personal', type).map(decode)
  }

  latest({ owner_level, workspace_id, project_id, updated_after, limit=10 } = {}) {
    const conditions = ["status = 'published'"]
    const bindings = []
    for (const [column, value] of Object.entries({ owner_level, workspace_id, project_id })) {
      if (value == null) continue
      conditions.push(column + ' = ?')
      bindings.push(value)
    }
    if (updated_after != null) {
      conditions.push('updated_at >= ?')
      bindings.push(updated_after)
    }
    return this.db.prepare(`
      SELECT entry_id AS id, owner_level, entry_type, workspace_id, project_id, title, updated_at, record_id
      FROM catalog_entries WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC, entry_id LIMIT ?
    `).all(...bindings, limit).map(row=>({...row}))
  }


  businessMetadata(workspace) {
    return this.readRecord('workspace_state',workspace,'state') ?? { policies:{}, types:{}, links:[] }
  }

  business(workspace, options) {
    const state = this.businessMetadata(workspace)
    const items = this.memoriesInWorkspace(workspace,options).map(restoreRecord)
    return { ...state, items }
  }

  saveBusiness(workspace, state) {
    return this.transaction(()=>{
      this.registerWorkspace(workspace)
      const { items, ...metadata } = state
      const catalog = new Map(this.memoriesInWorkspace(workspace).map(row=>[row.id,row]))
      this.writeRecord('workspace_state', workspace, 'state', metadata)
      for (const { title, definition, ...record } of items) {
        const id = JSON.stringify([workspace, record.id])
        const previous = catalog.get(id)
        const owner_level = record.level === 'project' ? 'project' : 'workspace'
        const status = record.superseded_by ? 'superseded' : record.status === 'confirmed' ? 'published' : record.status ?? 'pending'
        const changed = previous && (previous.title !== title || previous.body !== definition ||
          previous.record.scope !== record.scope || previous.record.source_sha256 !== record.source_sha256 ||
          previous.status !== status)
        const updated_at = changed ? new Date().toISOString() : previous?.updated_at ??
          record.updated_at ?? record.confirmed_at ?? record.created_at ?? null
        if (previous && !changed && JSON.stringify(previous.record) === JSON.stringify(record)) {
          catalog.delete(id)
          continue
        }
        this.putMemory({ id, owner_level, entry_type:'memory', workspace_id:workspace,
          project_id:owner_level === 'project' ? record.project_id : null,
          context_id:owner_level === 'project' ? record.context_id : null,
          title, body:definition, status, updated_at, record })
        catalog.delete(id)
      }
      const removeTerm = this.db.prepare('DELETE FROM memory_terms WHERE rowid = (SELECT rowid FROM memory_entries WHERE entry_id=?)')
      const remove = this.db.prepare('DELETE FROM memory_entries WHERE entry_id = ?')
      for (const id of catalog.keys()) {
        removeTerm.run(id)
        remove.run(id)
        this.notifyRelationChange('entries',id)
      }
    })
  }

  putPersonalKnowledge(record) {
    const { title, definition, ...attributes } = record
    this.putMemory({ id:record.id, owner_level:'personal', entry_type:'memory', title,
      body:definition, status:'published', updated_at:record.confirmed_at ?? null, record:attributes })
  }

  personalKnowledge() {
    return this.personalEntries('memory').filter(row=>row.status==='published' && row.record)
      .map(restoreRecord)
  }

  writeRecord(kind, owner, key, value, replace=true) {
    if (kind !== 'context_annotations' && kind !== 'profile_selections') {
      return this.recordStore.write(kind,owner,key,value,replace)
    }
    return this.transaction(()=>{
      this.profiles.write(kind,owner,key,value,replace)
      if (kind === 'context_annotations' && typeof value?.path === 'string' && value.path.startsWith('native/')) {
        this.notifyRelationChange('entries',JSON.stringify([owner,value.path.slice('native/'.length)]))
      }
    })
  }

  readRecord(kind, owner, key) {
    if (kind === 'context_annotations' || kind === 'profile_selections') {
      return this.profiles.records(kind,owner).find(([id])=>id===key)?.[1]
    }
    return this.recordStore.read(kind, owner, key)
  }

  records(kind, owner) {
    if (kind === 'context_annotations' || kind === 'profile_selections') return this.profiles.records(kind,owner)
    return this.recordStore.list(kind, owner)
  }

  recordKeys(kind, owner) {
    if (kind === 'context_annotations' || kind === 'profile_selections') return this.profiles.records(kind,owner).map(([id])=>id)
    return this.recordStore.keys(kind, owner)
  }

  deleteRecord(kind, owner, key) {
    if (kind === 'context_annotations' || kind === 'profile_selections') {
      return this.transaction(()=>this.profiles.remove(kind,owner,key))
    }
    return this.recordStore.remove(kind, owner, key)
  }
}
