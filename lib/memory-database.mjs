import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import tokens from '../memory/tokenize.cjs'

export const formalUpdatedAt = Symbol('formalUpdatedAt')

export const memoryDatabaseFile = root => path.join(root, 'nebula.sqlite3')

const schemas = `
  CREATE TABLE IF NOT EXISTS memory_entries (
    id TEXT NOT NULL PRIMARY KEY,
    owner_level TEXT NOT NULL CHECK (owner_level IN ('personal', 'workspace', 'project')),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('profile', 'memory')),
    workspace_id TEXT REFERENCES workspace_registry(id),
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
  CREATE TABLE IF NOT EXISTS workspace_registry (
    id TEXT NOT NULL PRIMARY KEY
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memories_updated ON memory_entries (updated_at DESC, id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_scope_updated ON memory_entries (workspace_id, project_id, updated_at DESC, id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_workspace_updated ON memory_entries (workspace_id, updated_at DESC, id)
    WHERE status = 'published';
  CREATE INDEX IF NOT EXISTS memories_project ON memory_entries (workspace_id, project_id, context_id);
  CREATE INDEX IF NOT EXISTS memories_workspace_level ON memory_entries (workspace_id,owner_level);
  CREATE INDEX IF NOT EXISTS memories_workspace_status ON memory_entries (workspace_id,status);
  CREATE INDEX IF NOT EXISTS memories_personal_updated ON memory_entries (owner_level, updated_at DESC, id)
    WHERE status = 'published';
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_terms USING fts5(title, aliases, body, content='',
    contentless_delete=1, tokenize = "unicode61 tokenchars '._+#/-'");
  CREATE TABLE IF NOT EXISTS configuration_records (
    kind TEXT NOT NULL,
    owner TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY(kind, owner, key)
  ) STRICT, WITHOUT ROWID;
`

function restoreRecord({ record, title, body, updated_at }) {
  return Object.defineProperty({ ...record, title, definition:body },formalUpdatedAt,{ value:updated_at })
}

function decode(row) {
  if (!row) return undefined
  const { attributes, ...fields } = row
  return { ...JSON.parse(attributes), ...fields }
}

export class MemoryDatabase {
  constructor(connection) {
    this.db = connection
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    this.db.exec(schemas)
    if (!this.readRecord('internal','','index_ready')) this.rebuildTextIndex()
  }

  rebuildTextIndex() {
    return this.transaction(()=>{
      this.db.exec("INSERT INTO memory_terms(memory_terms) VALUES ('delete-all')")
      for (const row of this.db.prepare('SELECT rowid,title,body,attributes FROM memory_entries').iterate()) {
        this.indexText(row.rowid,row.title,row.body,JSON.parse(row.attributes).record)
      }
      this.writeRecord('internal','','index_ready',true)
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
    return new Set(this.db.prepare('SELECT m.id FROM memory_terms JOIN memory_entries m ON m.rowid=memory_terms.rowid WHERE memory_terms MATCH ?'+request)
      .all(...(workspace ? [expression,workspace] : [expression])).map(row=>row.id))
  }

  static open(root, { migration=false } = {}) {
    fs.mkdirSync(root, { recursive:true, mode:0o700 })
    const file = memoryDatabaseFile(root)
    if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error('星域数据库不能重定向')
    const exists = fs.existsSync(file)
    const database = new MemoryDatabase(new DatabaseSync(file))
    if (!migration && database.readRecord('migration','','pending')) {
      database.close()
      throw new Error('此数据目录的 SQLite 迁移尚未完成')
    }
    if (!exists && migration) database.writeRecord('migration','','pending',true)
    return database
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
    try {
      const result = run()
      if (result && typeof result.then === 'function') throw new TypeError('数据库事务须同步完成')
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  registerWorkspace(id) {
    this.db.prepare('INSERT INTO workspace_registry (id) VALUES (?) ON CONFLICT DO NOTHING').run(id)
  }

  putMemory(entry) {
    if (!this.db.isTransaction) return this.transaction(()=>this.putMemory(entry))
    const { id, owner_level, entry_type, workspace_id=null, project_id=null, context_id=null,
      title, body='', status, updated_at=null, ...attributes } = entry
    const result = this.db.prepare(`
      INSERT INTO memory_entries (id, owner_level, entry_type, workspace_id, project_id, context_id,
        title, body, status, updated_at, attributes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET owner_level=excluded.owner_level, entry_type=excluded.entry_type,
        workspace_id=excluded.workspace_id, project_id=excluded.project_id, context_id=excluded.context_id,
        title=excluded.title, body=excluded.body, status=excluded.status,
        updated_at=excluded.updated_at, attributes=excluded.attributes
      WHERE memory_entries.owner_level=excluded.owner_level
        AND memory_entries.entry_type=excluded.entry_type
        AND memory_entries.workspace_id IS excluded.workspace_id
        AND memory_entries.project_id IS excluded.project_id
        AND memory_entries.context_id IS excluded.context_id
    `).run(id, owner_level, entry_type, workspace_id, project_id, context_id,
      title, body, status, updated_at, JSON.stringify(attributes))
    if (!result.changes) throw new Error('记忆 ID 已被其他范围或类型占用')
    const rowid = this.db.prepare('SELECT rowid FROM memory_entries WHERE id=?').get(id).rowid
    this.indexText(rowid,title,body,attributes.record)
  }

  memory(id) {
    return decode(this.db.prepare('SELECT * FROM memory_entries WHERE id = ?').get(id))
  }

  memoriesInWorkspace(workspace) {
    return this.db.prepare('SELECT * FROM memory_entries WHERE workspace_id = ? ORDER BY rowid')
      .all(workspace).map(decode)
  }

  recordsInProject(workspace, project, context, projectWide) {
    const matchContext = projectWide ? '' : ' AND context_id = ?'
    return this.db.prepare('SELECT * FROM memory_entries WHERE workspace_id=? AND project_id=?'+matchContext+' ORDER BY rowid')
      .all(...(projectWide ? [workspace,project] : [workspace,project,context])).map(decode).map(restoreRecord)
  }

  workspaceLevelEntries(workspace) {
    return this.db.prepare("SELECT * FROM memory_entries WHERE workspace_id=? AND owner_level='workspace'").all(workspace)
      .map(decode).map(restoreRecord)
  }

  supersededIds(workspace) {
    return this.db.prepare("SELECT json_extract(attributes,'$.record.id') AS id FROM memory_entries WHERE workspace_id=? AND status='superseded'")
      .all(workspace).map(row=>row.id)
  }

  entriesById(ids) {
    const items = []
    const keys = [...ids]
    for (let i=0;i<keys.length;i+=512) {
      const batch = keys.slice(i,i+512)
      const slots = batch.map(()=>'?').join(',')
      items.push(...this.db.prepare('SELECT * FROM memory_entries WHERE status=? AND id IN ('+slots+')')
        .all('published',...batch).map(decode))
    }
    return items
  }

  personalEntries(type) {
    return this.db.prepare('SELECT * FROM memory_entries WHERE owner_level = ? AND entry_type = ? ORDER BY id')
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
      SELECT id, owner_level, entry_type, workspace_id, project_id, title, updated_at,
        json_extract(attributes, '$.record.id') AS record_id
      FROM memory_entries WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC, id LIMIT ?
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
      const removeTerm = this.db.prepare('DELETE FROM memory_terms WHERE rowid = (SELECT rowid FROM memory_entries WHERE id=?)')
      const remove = this.db.prepare('DELETE FROM memory_entries WHERE id = ?')
      for (const id of catalog.keys()) {
        removeTerm.run(id)
        remove.run(id)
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
    const conflict = replace ? 'ON CONFLICT (kind, owner, key) DO UPDATE SET value = excluded.value' : ''
    this.db.prepare('INSERT INTO configuration_records VALUES (?, ?, ?, ?) ' + conflict)
      .run(kind, owner, key, JSON.stringify(value))
  }

  readRecord(kind, owner, key) {
    const row = this.db.prepare('SELECT value FROM configuration_records WHERE kind=? AND owner=? AND key=?')
      .get(kind, owner, key)
    return row ? JSON.parse(row.value) : undefined
  }

  records(kind, owner) {
    return this.db.prepare('SELECT key, value FROM configuration_records WHERE kind=? AND owner=? ORDER BY key')
      .all(kind, owner).map(({ key, value })=>[key, JSON.parse(value)])
  }

  recordKeys(kind, owner) {
    return this.db.prepare('SELECT key FROM configuration_records WHERE kind=? AND owner=?').all(kind,owner)
      .map(row=>row.key)
  }

  deleteRecord(kind, owner, key) {
    return this.db.prepare('DELETE FROM configuration_records WHERE kind=? AND owner=? AND key=?')
      .run(kind, owner, key).changes > 0
  }
}
