import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import tokens from '../memory/tokenize.cjs'
import { captureReceiptSchema } from './capture-receipts.mjs'
import { MemoryRecords, recordSchema, personalProfileRevisionSchema } from './memory-records.mjs'
import { RelationMaintenance } from './relation-maintenance.mjs'
import { listenForArchiveChanges } from './relation-events.mjs'
import { trackBackupChanges } from './backup-snapshot.mjs'
import { MemoryRevisions, memoryRevisionSchema, manualRevisionSchema } from './memory-revisions.mjs'
import { promotionSchema } from './promotion-recommendations.mjs'
import { profileRecommendationSchema } from './profile-recommendations.mjs'
import { ProfileStorage, profileSchema } from './profile-storage.mjs'

export const formalUpdatedAt = Symbol('formalUpdatedAt')

export const memoryDatabaseFile = root => path.join(root, 'nebula.sqlite3')

export const memorySchemaVersion = 3

const relationAiChangeSchema = `
  CREATE TABLE IF NOT EXISTS relation_ai_changes (
    entry_id TEXT PRIMARY KEY REFERENCES memory_entries(entry_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL, committed_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS relation_ai_archive_changes(
    entry_id TEXT PRIMARY KEY,event_id TEXT NOT NULL,committed_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS relation_ai_archive_changes_event ON relation_ai_archive_changes(event_id,committed_at);
  CREATE INDEX IF NOT EXISTS relation_ai_changes_event ON relation_ai_changes(event_id,committed_at);
`

const schemas = `
  CREATE TABLE IF NOT EXISTS memory_entries (
    entry_id TEXT NOT NULL PRIMARY KEY,
    record_id TEXT NOT NULL CHECK (length(record_id) > 0),
    owner_level TEXT NOT NULL CHECK (owner_level IN ('personal', 'workspace', 'project')),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('profile', 'memory')),
    workspace_id TEXT REFERENCES workspaces(workspace_id),
    project_id TEXT,
    context_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    updated_at TEXT,
    attributes TEXT NOT NULL CHECK (json_valid(attributes)),
    CHECK (
      (owner_level = 'personal' AND workspace_id IS NULL AND project_id IS NULL AND context_id IS NULL) OR
      (owner_level = 'workspace' AND workspace_id IS NOT NULL AND project_id IS NULL AND context_id IS NULL) OR
      (owner_level = 'project' AND workspace_id IS NOT NULL AND project_id IS NOT NULL)
    )
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS memories_record_in_workspace ON memory_entries (workspace_id,record_id)
    WHERE workspace_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS memories_record_personal ON memory_entries (record_id)
    WHERE workspace_id IS NULL;
  CREATE INDEX IF NOT EXISTS memories_updated ON memory_entries (updated_at DESC, entry_id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_scope_updated ON memory_entries (workspace_id, project_id, updated_at DESC, entry_id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_workspace_updated ON memory_entries (workspace_id, updated_at DESC, entry_id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_project ON memory_entries (workspace_id, project_id, context_id);
  CREATE INDEX IF NOT EXISTS memories_workspace_level ON memory_entries (workspace_id,owner_level);
  CREATE INDEX IF NOT EXISTS memories_workspace_status ON memory_entries (workspace_id,status);
  CREATE INDEX IF NOT EXISTS memories_personal_updated ON memory_entries (owner_level, updated_at DESC, entry_id)
    WHERE status = 'published';
  ${relationAiChangeSchema}
  ${memoryRevisionSchema}
  ${profileRecommendationSchema}
  ${promotionSchema}
  ${manualRevisionSchema}
  ${captureReceiptSchema}
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_terms USING fts5(title, aliases, body, content='',
    contentless_delete=1, tokenize = "unicode61 tokenchars '._+#/-'");

`

function restoreRecord({ record, title, body, updated_at }) {
  return Object.defineProperty({ ...record, title, definition:body },formalUpdatedAt,{ value:updated_at })
}

function decode(row) {
  if (!row) return undefined
  const { attributes, entry_id, ...fields } = row
  return { ...JSON.parse(attributes), ...fields, id:entry_id }
}

export class MemoryDatabase {
  constructor(connection) {
    this.db = connection
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    const { user_version } = this.db.prepare('PRAGMA user_version').get()
    const table = name=>this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
    if (user_version === 0 && (table('memory_entries') || table('configuration_records'))) {
      throw new Error('发现旧版星域 SQLite 库，请先运行 scripts/upgrade-memory-sqlite.mjs 迁移到新目录')
    }
    if (![0,2,memorySchemaVersion].includes(user_version)) {
      throw new Error('星域 SQLite 结构版本不受支持：' + user_version)
    }
    this.recordStore = new MemoryRecords(this.db)
    this.profiles = new ProfileStorage(this.db,this.recordStore)
    if (!user_version) {
      this.transaction(()=>{
        this.db.exec(recordSchema + schemas + profileSchema)
        this.db.exec('PRAGMA user_version = ' + memorySchemaVersion)
      })
    } else if (!table('memory_terms')) {
      this.transaction(()=>{
        this.db.exec(schemas)
        this.rebuildTextIndex()
      })
    }
    if (user_version === 2) this.transaction(()=>{
      if (this.db.prepare('PRAGMA user_version').get().user_version !== 2) return
      this.migrateProfiles(table('personal_profile_revisions'))
    })
    if (user_version) this.db.exec(relationAiChangeSchema + memoryRevisionSchema + profileRecommendationSchema + promotionSchema + manualRevisionSchema + captureReceiptSchema)
    this.revisions = new MemoryRevisions(this.db)
  }

  migrateProfiles(hasHistory) {
    this.db.exec(profileSchema)
    this.db.exec(`
      INSERT INTO profiles (origin,entry_id,record_id,owner_level,workspace_id,project_id,context_id,
        title,body,status,updated_at,attributes)
      SELECT 'text',entry_id,record_id,owner_level,workspace_id,project_id,context_id,
        title,body,status,updated_at,attributes FROM memory_entries WHERE entry_type='profile'
    `)
    if (hasHistory) this.db.exec('ALTER TABLE personal_profile_revisions RENAME TO legacy_profile_revisions')
    this.db.exec(personalProfileRevisionSchema)
    if (hasHistory) this.db.exec(`
      INSERT INTO personal_profile_revisions SELECT profile_id,revision_key,value FROM legacy_profile_revisions;
      DROP TABLE legacy_profile_revisions;
    `)
    const selections = this.db.prepare('SELECT scope_key,entry_ref,value FROM profile_selections').all()
    for (const {scope_key,entry_ref,value} of selections) {
      this.profiles.write('profile_selections',scope_key,entry_ref,JSON.parse(value),true)
    }
    this.db.exec('DROP TABLE profile_selections')
    const annotations = this.db.prepare('SELECT workspace_id,context_ref,value FROM context_annotations').all()
    for (const {workspace_id,context_ref,value} of annotations) {
      this.profiles.write('context_annotations',workspace_id,context_ref,JSON.parse(value),true)
    }
    this.db.exec(`
      DELETE FROM memory_terms WHERE rowid IN (SELECT rowid FROM memory_entries WHERE entry_type='profile');
      DELETE FROM memory_entries WHERE entry_type='profile';
      PRAGMA user_version = ${memorySchemaVersion};
    `)
    trackBackupChanges(this.db)
    this.db.exec('UPDATE backup_revision SET revision=lower(hex(randomblob(16))) WHERE id=1')
    if (this.db.prepare('PRAGMA foreign_key_check').get()) throw new Error('画像迁移后外键校验失败')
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
    const words = value=>tokens.tokenize(value).join(' ')
    this.db.prepare('INSERT OR REPLACE INTO memory_terms (rowid,title,aliases,body) VALUES (?,?,?,?)')
      .run(rowid,words(title),words([record?.concept_key,record?.scope].filter(Boolean).join(' ')),words(body))
  }

  textCandidates(queries, workspace) {
    const words = new Set(queries.flatMap(query=>tokens.tokenize(query)))
    if (!words.size) return new Set()
    const expression = [...words].slice(0,256).map(word=>'"'+word.replaceAll('"','""')+'"').join(' OR ')
    if (words.size > 256) return null
    const request = workspace ? ' AND (m.workspace_id = ? OR m.workspace_id IS NULL)' : ''
    return new Set(this.db.prepare('SELECT m.entry_id AS id FROM memory_terms JOIN memory_entries m ON m.rowid=memory_terms.rowid WHERE memory_terms MATCH ?'+request)
      .all(...(workspace ? [expression,workspace] : [expression])).map(row=>row.id))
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

  transaction(run) {
    if (this.db.isTransaction) return run()
    this.db.exec('BEGIN IMMEDIATE')
    const changes = this.relationMaintenance ? { entries:new Set(), archives:new Set() } : null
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

  memoriesInWorkspace(workspace) {
    return this.db.prepare("SELECT * FROM memory_entries WHERE workspace_id = ? AND entry_type = 'memory' ORDER BY rowid")
      .all(workspace).map(decode)
  }

  recordsInProject(workspace, project, context, projectWide) {
    const matchContext = projectWide ? '' : ' AND context_id = ?'
    return this.db.prepare('SELECT * FROM memory_entries WHERE entry_type=? AND workspace_id=? AND project_id=?'+matchContext+' ORDER BY rowid')
      .all('memory',...(projectWide ? [workspace,project] : [workspace,project,context])).map(decode).map(restoreRecord)
  }

  workspaceLevelEntries(workspace) {
    return this.db.prepare("SELECT * FROM memory_entries WHERE workspace_id=? AND owner_level='workspace' AND entry_type='memory'").all(workspace)
      .map(decode).map(restoreRecord)
  }

  supersededIds(workspace) {
    return this.db.prepare("SELECT record_id AS id FROM memory_entries WHERE workspace_id=? AND status='superseded'")
      .all(workspace).map(row=>row.id)
  }

  entriesById(ids) {
    const items = []
    const keys = [...ids]
    for (let i=0;i<keys.length;i+=512) {
      const batch = keys.slice(i,i+512)
      const slots = batch.map(()=>'?').join(',')
      items.push(...this.db.prepare('SELECT * FROM catalog_entries WHERE status=? AND entry_id IN ('+slots+')')
        .all('published',...batch).map(decode))
    }
    return items
  }

  businessProfileEntries({workspace_id,project_id,context_id}) {
    const rows = this.db.prepare("SELECT * FROM authored_profiles WHERE status='published' " +
      "AND workspace_id=? AND project_id IS ? AND context_id IS ? ORDER BY updated_at DESC, entry_id")
    return rows.all(workspace_id,project_id ?? null,context_id ?? null).map(decode)
  }

  personalEntries(type) {
    const table = type === 'profile' ? 'authored_profiles' : 'memory_entries'
    return this.db.prepare('SELECT * FROM '+table+' WHERE owner_level = ? AND entry_type = ? ORDER BY entry_id')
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

  business(workspace) {
    const state = this.businessMetadata(workspace)
    const items = this.memoriesInWorkspace(workspace).map(restoreRecord)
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
    return this.personalEntries('memory').filter(row=>row.record)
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
