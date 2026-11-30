
export const personalProfileRevisionSchema = `
  CREATE TABLE IF NOT EXISTS personal_profile_revisions (
    profile_id TEXT NOT NULL REFERENCES memory_entries(entry_id),
    revision_key TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (profile_id,revision_key)
  ) STRICT, WITHOUT ROWID;
`

export const recordSchema = `
  ${personalProfileRevisionSchema}
  CREATE TABLE IF NOT EXISTS workspaces (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    name TEXT,
    data_agent_root TEXT,
    storage TEXT,
    last_search_at TEXT,
    attributes TEXT CHECK (attributes IS NULL OR json_valid(attributes))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS project_bindings (
    workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
    project_id TEXT NOT NULL,
    context_id TEXT NOT NULL,
    work_directory TEXT GENERATED ALWAYS AS (json_extract(value,'$.work_directory')) STORED NOT NULL,
    binding_owner TEXT GENERATED ALWAYS AS (json_extract(value,'$.owner')) STORED,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (workspace_id,project_id,context_id)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS search_history (
    id TEXT PRIMARY KEY NOT NULL,
    at TEXT GENERATED ALWAYS AS (json_extract(value,'$.at')) STORED,
    scope_kind TEXT GENERATED ALWAYS AS (json_extract(value,'$.scope.kind')) STORED,
    workspace_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.scope.workspace_id')) STORED,
    project_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.scope.project_id')) STORED,
    context_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.scope.context_id')) STORED,
    status TEXT GENERATED ALWAYS AS (json_extract(value,'$.status')) STORED,
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS search_history_time ON search_history(at);
  CREATE TABLE IF NOT EXISTS search_profile_snapshots (
    snapshot_key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_relations (
    position INTEGER PRIMARY KEY,
    from_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.from')) STORED NOT NULL,
    to_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.to')) STORED NOT NULL,
    relation_type TEXT GENERATED ALWAYS AS (json_extract(value,'$.type')) STORED NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS workspace_state (
    workspace_id TEXT PRIMARY KEY NOT NULL REFERENCES workspaces(workspace_id),
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS profile_selections (
    scope_key TEXT NOT NULL,
    entry_ref TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (scope_key,entry_ref)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS context_annotations (
    workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
    context_ref TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (workspace_id,context_ref)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS app_settings (
    kind TEXT NOT NULL CHECK (kind IN ('settings','recall-settings')),
    key TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (kind,key)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS migration_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT;
`

const workspaceColumns = {
  names:['name','name'],
  attachments:['data_agent_root','data_agent_root'],
  'workspace-search-activity':['last_search_at','last_search_at']
}

function decodeWorkspace(row) {
  if (row?.attributes == null) return undefined
  const { workspace_id, name, data_agent_root, storage, attributes } = row
  return {
    ...JSON.parse(attributes), workspace_id, name,
    ...(data_agent_root === null ? {} : { data_agent_root }),
    ...(storage === null ? {} : { storage })
  }
}

// Keep the existing record interface for JSON-directory imports and callers.
// Every supported kind resolves to a fixed schema. Unknown kinds cannot be written.
function recordLayout(kind, owner, key) {
  if (kind === 'workspace_state' && owner && (key === undefined || key === 'state')) {
    return ['workspace_state', "'state'", { workspace_id:owner }]
  }
  if (kind === 'personal_profile_revisions' && owner) return [kind,'revision_key',{ profile_id:owner, revision_key:key }]
  if (kind === 'profile_selections' && owner) return [kind,'entry_ref',{ scope_key:owner, entry_ref:key }]
  if (kind === 'context_annotations' && owner) return [kind,'context_ref',{ workspace_id:owner, context_ref:key }]
  if (!owner) {
    if (kind === 'search_history') return [kind,'id',{ id:key }]
    if (kind === 'search_profile_snapshots') return [kind,'snapshot_key',{ snapshot_key:key }]
    if (kind === 'settings' || kind === 'recall-settings') return ['app_settings','key',{ kind, key }]
    if (kind === 'migration') return ['migration_metadata','key',{ key }]
  }
  throw new Error('未识别 SQLite 记录类别或范围：' + kind)
}

function where(keys) {
  const filter = Object.entries(keys).filter(([, value])=>value !== undefined)
  return [filter.length ? ' WHERE ' + filter.map(([name])=>name+'=?').join(' AND ') : '', filter.map(([, value])=>value)]
}

export class MemoryRecords {
  constructor(db) {
    this.db = db
  }

  registerWorkspace(id) {
    this.db.prepare('INSERT INTO workspaces (workspace_id) VALUES (?) ON CONFLICT DO NOTHING').run(id)
  }

  workspace(id) {
    return decodeWorkspace(this.db.prepare('SELECT * FROM workspaces WHERE workspace_id=?').get(id))
  }

  write(kind, owner, key, value, replace) {
    if (kind === 'workspaces' && !owner) {
      const { workspace_id, name, data_agent_root=null, storage=null, ...attributes } = value
      if (workspace_id !== key) throw new Error('工作空间登记编号不一致')
      this.registerWorkspace(key)
      const result = this.db.prepare('UPDATE workspaces SET name=?,data_agent_root=?,storage=?,attributes=? ' +
        'WHERE workspace_id=?' + (replace ? '' : ' AND attributes IS NULL'))
        .run(name, data_agent_root, storage, JSON.stringify(attributes), key)
      if (!result.changes) throw new Error('工作空间已登记')
      return
    }
    if (Object.hasOwn(workspaceColumns, kind) && !owner) {
      const [column, field] = workspaceColumns[kind]
      if (typeof value[field] !== 'string' || !value[field] || Object.keys(value).length !== 1) {
        throw new Error('空间记录字段无效：' + kind)
      }
      if (kind === 'workspace-search-activity') this.registerWorkspace(key)
      const result = this.db.prepare('UPDATE workspaces SET '+column+'=? WHERE workspace_id=?' +
        (replace ? '' : ' AND '+column+' IS NULL')).run(value[field],key)
      if (!result.changes) throw new Error('空间记录缺失或重复：' + kind)
      return
    }
    if (kind === 'bindings' && owner) {
      const { project_id, context_id } = value
      if (!project_id || !context_id || key !== project_id+'_'+context_id) throw new Error('项目绑定编号不一致')
      const conflict = replace ? ' ON CONFLICT (workspace_id,project_id,context_id) DO UPDATE SET value=excluded.value' : ''
      this.db.prepare('INSERT INTO project_bindings (workspace_id,project_id,context_id,value) VALUES (?,?,?,?)'+conflict)
        .run(owner,project_id,context_id,JSON.stringify(value))
      return
    }
    if (kind === 'relations' && !owner && key === 'edges') {
      if (!Array.isArray(value)) throw new Error('知识关系须为列表')
      this.db.exec('SAVEPOINT write_memory_relations')
      try {
        if (replace) this.db.exec('DELETE FROM memory_relations')
        const insert = this.db.prepare('INSERT INTO memory_relations (position,value) VALUES (?,?)')
        for (const [position, edge] of value.entries()) insert.run(position,JSON.stringify(edge))
        this.db.exec('RELEASE write_memory_relations')
      } catch (error) {
        this.db.exec('ROLLBACK TO write_memory_relations; RELEASE write_memory_relations')
        throw error
      }
      return
    }
    const [table,, keys] = recordLayout(kind, owner, key)
    const columns = Object.keys(keys)
    const conflict = replace ? ' ON CONFLICT ('+columns.join(',')+') DO UPDATE SET value=excluded.value' : ''
    this.db.prepare('INSERT INTO '+table+' ('+[...columns,'value'].join(',')+') VALUES ('+
      Array(columns.length+1).fill('?').join(',')+')'+conflict).run(...Object.values(keys),JSON.stringify(value))
  }

  read(kind, owner, key) {
    if (typeof key !== 'string') throw new Error('读取 SQLite 记录须指定键')
    if (kind === 'workspaces' && !owner) return this.workspace(key)
    if (Object.hasOwn(workspaceColumns,kind) && !owner) {
      const [column, field] = workspaceColumns[kind]
      const value = this.db.prepare('SELECT '+column+' AS value FROM workspaces WHERE workspace_id=?').get(key)?.value
      return value == null ? undefined : { [field]:value }
    }
    if (kind === 'relations' && !owner && key === 'edges') {
      return this.db.prepare('SELECT value FROM memory_relations ORDER BY position').all().map(row=>JSON.parse(row.value))
    }
    if (kind === 'bindings' && owner) return this.list(kind,owner).find(([id])=>id === key)?.[1]
    const [table,, keys] = recordLayout(kind, owner, key)
    const [condition, params] = where(keys)
    const row = this.db.prepare('SELECT value FROM '+table+condition).get(...params)
    return row ? JSON.parse(row.value) : undefined
  }

  list(kind, owner) {
    if (kind === 'workspaces' && !owner) {
      return this.db.prepare('SELECT * FROM workspaces WHERE attributes IS NOT NULL ORDER BY workspace_id').all()
        .map(row=>[row.workspace_id,decodeWorkspace(row)])
    }
    if (kind === 'bindings' && owner) {
      return this.db.prepare("SELECT project_id||'_'||context_id AS key,value FROM project_bindings WHERE workspace_id=? ORDER BY key")
        .all(owner).map(({ key,value })=>[key,JSON.parse(value)])
    }
    const [table, id, keys] = recordLayout(kind, owner)
    const [condition, params] = where(keys)
    return this.db.prepare('SELECT '+id+' AS key,value FROM '+table+condition+' ORDER BY key')
      .all(...params).map(({ key,value })=>[key,JSON.parse(value)])
  }

  keys(kind, owner) {
    const [table, id, keys] = recordLayout(kind, owner)
    const [condition, params] = where(keys)
    return this.db.prepare('SELECT '+id+' AS key FROM '+table+condition).all(...params).map(row=>row.key)
  }

  remove(kind, owner, key) {
    if (typeof key !== 'string') throw new Error('删除 SQLite 记录须指定键')
    const [table,, keys] = recordLayout(kind, owner, key)
    const [condition, params] = where(keys)
    return this.db.prepare('DELETE FROM '+table+condition).run(...params).changes > 0
  }
}
