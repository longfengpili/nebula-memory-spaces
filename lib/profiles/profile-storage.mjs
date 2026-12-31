const authoredColumns = 'entry_id,record_id,owner_level,entry_type,workspace_id,project_id,context_id,title,body,status,updated_at,attributes'

export const profileSchema = `
  CREATE TABLE profiles (
    profile_key INTEGER PRIMARY KEY,
    origin TEXT NOT NULL CHECK (origin IN ('text','memory')),
    entry_id TEXT UNIQUE,
    record_id TEXT,
    owner_level TEXT NOT NULL CHECK (owner_level IN ('personal','workspace','project')),
    workspace_id TEXT REFERENCES workspaces(workspace_id),
    project_id TEXT,
    context_id TEXT,
    title TEXT,
    body TEXT,
    status TEXT,
    updated_at TEXT,
    attributes TEXT CHECK (attributes IS NULL OR json_valid(attributes)),
    selection_ref TEXT,
    selection TEXT CHECK (selection IS NULL OR json_valid(selection)),
    CHECK ((origin='text' AND entry_id IS NOT NULL AND record_id IS NOT NULL AND title IS NOT NULL
      AND body IS NOT NULL AND status IS NOT NULL AND attributes IS NOT NULL)
      OR (origin='memory' AND entry_id IS NULL AND selection_ref IS NOT NULL AND selection IS NOT NULL)),
    CHECK ((owner_level='personal' AND workspace_id IS NULL AND project_id IS NULL AND context_id IS NULL)
      OR (owner_level='workspace' AND workspace_id IS NOT NULL AND project_id IS NULL AND context_id IS NULL)
      OR (owner_level='project' AND workspace_id IS NOT NULL AND project_id IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX profiles_selection ON profiles (owner_level,coalesce(workspace_id,''),selection_ref)
    WHERE selection_ref IS NOT NULL;
  CREATE INDEX profiles_scope ON profiles (workspace_id,project_id,context_id,status);
  CREATE VIEW authored_profiles AS
    SELECT entry_id,record_id,owner_level,'profile' AS entry_type,workspace_id,project_id,context_id,
      title,body,status,updated_at,attributes FROM profiles WHERE origin='text';
  CREATE VIEW catalog_entries AS
    SELECT ${authoredColumns} FROM memory_entries UNION ALL SELECT ${authoredColumns} FROM authored_profiles;
  CREATE INDEX memory_retrieval_annotations ON memory_entries (workspace_id)
    WHERE CASE WHEN json_valid(attributes) THEN json_type(attributes,'$.retrieval_annotations') END='object';
`

const selectionFields = ['project_profile','usage_policy','selected_revision','selected_snapshot','confirmation_ref','profile_changed_at','profile_history']

function referenceScope(kind, owner, key) {
  if (kind === 'profile_selections') return owner === 'personal' ?
    ['personal',null,null,null] : ['workspace',owner,null,null]
  const prefix = key.split('/')[0]
  const split = prefix.lastIndexOf('_')
  return ['project',owner,split > 0 ? prefix.slice(0,split) : prefix,split > 0 ? prefix.slice(split+1) : null]
}

export function retrievalAnnotations(db, workspace) {
  const scoped = workspace !== undefined
  const bindings = scoped ? [workspace] : []
  const extra = scoped ? ' AND m.workspace_id=?' : ''
  const legacy = db.prepare('SELECT workspace_id,context_ref,value FROM context_annotations'+
    (scoped ? ' WHERE workspace_id=?' : '')).all(...bindings)
  const canonical = db.prepare(`
    SELECT m.workspace_id,a.key AS context_ref,a.value
    FROM memory_entries m,
      json_each(CASE WHEN json_valid(m.attributes) THEN m.attributes END,'$.retrieval_annotations') a
    WHERE CASE WHEN json_valid(m.attributes) THEN json_type(m.attributes,'$.retrieval_annotations') END='object'${extra}
  `).all(...bindings)
  const records = new Map()
  for (const {workspace_id,context_ref,value} of [...legacy,...canonical]) {
    const retrieval = JSON.parse(value)
    for (const field of selectionFields) delete retrieval[field]
    records.set(JSON.stringify([workspace_id,context_ref]),{workspace_id,context_ref,retrieval})
  }
  return [...records.values()].sort((a,b)=>a.workspace_id.localeCompare(b.workspace_id) ||
    a.context_ref.localeCompare(b.context_ref))
}

export class ProfileStorage {
  constructor(db, legacy) {
    this.db = db
    this.legacy = legacy
  }

  putAuthored({id,owner_level,workspace_id=null,project_id=null,context_id=null,title,body='',status,
    updated_at=null,record_id,entry_type,...attributes}) {
    if (this.db.prepare('SELECT 1 FROM memory_entries WHERE entry_id=?').get(id)) {
      throw new Error('记忆 ID 已被其他范围或类型占用')
    }
    const canonicalId = record_id ?? (owner_level === 'personal' ? id : attributes.record?.id ?? id)
    const selection = owner_level === 'personal' ?
      this.db.prepare("SELECT selection FROM profiles WHERE origin='memory' AND owner_level='personal' AND selection_ref=?").get(id) :
      undefined
    if (selection) this.db.prepare("DELETE FROM profiles WHERE origin='memory' AND owner_level='personal' AND selection_ref=?").run(id)
    const result = this.db.prepare(`
      INSERT INTO profiles (origin,entry_id,record_id,owner_level,workspace_id,project_id,context_id,
        title,body,status,updated_at,attributes,selection_ref,selection)
      VALUES ('text',?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(entry_id) DO UPDATE SET title=excluded.title,body=excluded.body,status=excluded.status,
        updated_at=excluded.updated_at,attributes=excluded.attributes
      WHERE profiles.record_id=excluded.record_id AND profiles.owner_level=excluded.owner_level
        AND profiles.workspace_id IS excluded.workspace_id AND profiles.project_id IS excluded.project_id
        AND profiles.context_id IS excluded.context_id
    `).run(id,canonicalId,owner_level,workspace_id,project_id,context_id,title,body,status,updated_at,
      JSON.stringify(attributes),selection ? id : null,selection?.selection ?? null)
    if (!result.changes) throw new Error('画像 ID 已被其他范围或类型占用')
  }

  writeReference(kind, owner, key, value) {
    const [level,workspace,project,context] = referenceScope(kind,owner,key)
    const available = level === 'personal' && this.db.prepare(
      "UPDATE profiles SET selection_ref=?,selection=? WHERE origin='text' AND owner_level='personal' AND entry_id=?"
    ).run(key,JSON.stringify(value),key).changes
    if (available) return
    if (workspace) this.legacy.registerWorkspace(workspace)
    this.db.prepare(`
      INSERT INTO profiles (origin,owner_level,workspace_id,project_id,context_id,selection_ref,selection)
      VALUES ('memory',?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET selection=excluded.selection
    `).run(level,workspace,project,context,key,JSON.stringify(value))
  }

  removeReference(kind, owner, key) {
    const [level,workspace] = referenceScope(kind,owner,key)
    const match = ' WHERE owner_level=? AND workspace_id IS ? AND selection_ref=?'
    const removed = this.db.prepare("DELETE FROM profiles"+match+" AND origin='memory'").run(level,workspace,key).changes
    const cleared = this.db.prepare("UPDATE profiles SET selection_ref=NULL,selection=NULL"+match+
      " AND origin='text'").run(level,workspace,key).changes
    return Boolean(removed || cleared)
  }

  references(kind, owner, key='') {
    const [level,workspace] = referenceScope(kind,owner,key)
    return this.db.prepare('SELECT selection_ref,selection FROM profiles WHERE owner_level=? AND workspace_id IS ?'+
      ' AND selection_ref IS NOT NULL ORDER BY selection_ref').all(level,workspace)
      .map(row=>[row.selection_ref,JSON.parse(row.selection)])
  }

  memoryForAnnotation(workspace, annotation) {
    if (typeof annotation?.path !== 'string' || !annotation.path.startsWith('native/')) return undefined
    return this.db.prepare("SELECT entry_id,attributes FROM memory_entries WHERE workspace_id=? AND record_id=? AND owner_level='project'")
      .get(workspace,annotation.path.slice('native/'.length))
  }

  saveRetrieval(memory, key, value) {
    const attributes = JSON.parse(memory.attributes)
    const annotations = attributes.retrieval_annotations ?? {}
    if (value === undefined) delete annotations[key]
    else Object.defineProperty(annotations,key,{ value,enumerable:true,configurable:true,writable:true })
    if (Object.keys(annotations).length) attributes.retrieval_annotations = annotations
    else delete attributes.retrieval_annotations
    this.db.prepare('UPDATE memory_entries SET attributes=? WHERE entry_id=?').run(JSON.stringify(attributes),memory.entry_id)
  }

  write(kind, owner, key, value, replace) {
    if (!replace && this.records(kind,owner).some(([id])=>id===key)) throw new Error('记录已存在：'+kind)
    if (kind === 'profile_selections') return this.writeReference(kind,owner,key,value)
    const retrieval = {...value}
    const selection = {}
    for (const field of selectionFields) {
      if (Object.hasOwn(value,field)) selection[field] = value[field]
      delete retrieval[field]
    }
    if (selection.project_profile || selectionFields.slice(1).some(field=>selection[field] != null)) {
      this.writeReference(kind,owner,key,{ path:value.path, ...selection })
    } else {
      this.removeReference(kind,owner,key)
    }
    if (selection.project_profile === false) retrieval.project_profile_disabled = true
    const memory = this.memoryForAnnotation(owner,value)
    if (memory) {
      this.saveRetrieval(memory,key,retrieval)
      this.legacy.remove(kind,owner,key)
    } else {
      this.legacy.write(kind,owner,key,retrieval,true)
    }
  }

  records(kind, owner) {
    const references = new Map(this.references(kind,owner))
    if (kind === 'profile_selections') return [...references]
    const records = new Map()
    for (const {context_ref,retrieval} of retrievalAnnotations(this.db,owner)) {
      const {project_profile_disabled,...fields} = retrieval
      if (project_profile_disabled) fields.project_profile = false
      const selection = references.get(context_ref)
      records.set(context_ref,{ ...fields,...selection })
      references.delete(context_ref)
    }
    for (const [key,selection] of references) records.set(key,selection)
    return [...records].sort(([a],[b])=>a.localeCompare(b))
  }

  remove(kind, owner, key) {
    const value = this.records(kind,owner).find(([id])=>id===key)?.[1]
    if (!value) return false
    this.removeReference(kind,owner,key)
    if (kind === 'context_annotations') {
      const memory = this.memoryForAnnotation(owner,value)
      if (memory) this.saveRetrieval(memory,key,undefined)
      this.legacy.remove(kind,owner,key)
    }
    return true
  }
}
