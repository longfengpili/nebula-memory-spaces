import { isDeepStrictEqual } from 'node:util'
import { deliverySourceId } from '../storage/source-archive.mjs'

export const manualRevisionSchema = `
  CREATE TABLE IF NOT EXISTS manual_memory_revision_reviews (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES memory_entries(entry_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending','confirmed','rejected')),
    payload TEXT NOT NULL CHECK(json_valid(payload))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS manual_revision_pending_entry
    ON manual_memory_revision_reviews(entry_id) WHERE status='pending';
`

export const memoryRevisionSchema = `
  CREATE TABLE IF NOT EXISTS memory_revisions (
    entry_id TEXT NOT NULL REFERENCES memory_entries(entry_id) ON DELETE CASCADE,
    context_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    kind TEXT NOT NULL CHECK(kind IN ('baseline','published','updated','superseded')),
    changed_at TEXT,
    reason TEXT,
    snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
    PRIMARY KEY(entry_id,context_id,version)
  ) STRICT;
`

export function memorySnapshot(entry) {
  const record = entry.record ?? {}
  const archiveScope = { workspace_id:entry.workspace_id, project_id:record.project_id ?? entry.project_id,
    context_id:record.context_id ?? entry.context_id }
  const archiveId = record.archive_id ?? (entry.workspace_id && record.task_id && record.reference_original !== false
    ? 'source-archive:' + deliverySourceId(archiveScope, record.task_id, record.delivery_kind) + ':v001'
    : null)
  return {
    title:entry.title,
    body:entry.body,
    scope:record.scope ?? null,
    target_scope:record.target_scope ?? null,
    targets:[...new Set(record.targets ?? [])].sort(),
    versions:record.versions ?? [],
    validity:record.validity ?? null,
    source_ids:[...new Set([...(record.sources ?? record.source_ids ?? []),...(record.supplementary_sources ?? [])])],
    evidence_refs:record.evidence_refs ?? [],
    archive_id:archiveId,
    source_sha256:record.source_sha256 ?? null,
    superseded_by:record.superseded_by ?? null,
    ...(record.manual_revision ? { manual_revision:record.manual_revision } : {}),
    ...(record.merged_from?.length ? {merged_from:record.merged_from} : {}),
  }
}

export function memoryBaseline(entry) {
  return { version:1, kind:'baseline', changed_at:null, reason:null, snapshot:memorySnapshot(entry) }
}

export class MemoryRevisions {
  constructor(db) {
    this.db = db
  }

  list(id, context = '', { bodies = true, version } = {}) {
    const columns = bodies ? 'snapshot' : "json_remove(snapshot,'$.body') AS snapshot"
    return this.db.prepare(`SELECT version,kind,changed_at,reason,${columns}
      FROM memory_revisions WHERE entry_id=? AND context_id=?${version === undefined ? '' : ' AND version=?'}
      ORDER BY version`).all(id, context, ...(version === undefined ? [] : [version]))
      .map(row=>({ ...row, snapshot:JSON.parse(row.snapshot) }))
  }

  insert(id, context, { version, kind, changed_at, reason, snapshot }) {
    this.db.prepare('INSERT INTO memory_revisions VALUES (?,?,?,?,?,?,?)')
      .run(id,context,version,kind,changed_at,reason,JSON.stringify(snapshot))
  }

  record(entry, previous) {
    if (entry.entry_type !== 'memory' || !['published','superseded'].includes(entry.status)) return
    const snapshot = memorySnapshot(entry)
    const wasFormal = ['published','superseded'].includes(previous?.status)
    if (wasFormal && isDeepStrictEqual(memorySnapshot(previous),snapshot)) return
    if (entry.status === 'superseded' && !wasFormal) return
    const latest = this.db.prepare("SELECT max(version) AS version FROM memory_revisions WHERE entry_id=? AND context_id=''")
      .get(entry.id).version
    if (!latest && wasFormal) this.insert(entry.id,'',memoryBaseline(previous))
    const kind = !wasFormal ? 'published' : entry.status === 'superseded' ? 'superseded' : 'updated'
    const record = entry.record ?? {}
    const reason = kind === 'superseded' ? null
      : record.manual_revision !== undefined && !isDeepStrictEqual(record.manual_revision,previous?.record?.manual_revision)
        ? record.manual_revision.reason : (!wasFormal || record.confirmation_ref !== previous.record?.confirmation_ref) ? record.confirmation_ref ?? null : null
    const changed_at = (kind === 'published' ? record.confirmed_at : kind === 'superseded' ? record.superseded_at : null)
      ?? (entry.updated_at !== previous?.updated_at ? entry.updated_at : null) ?? new Date().toISOString()
    this.insert(entry.id,'',{ version:(latest ?? Number(wasFormal))+1, kind, changed_at, reason, snapshot })
  }

  annotate(id, context, before, after, reason) {
    const entry = before.entry
    if (!entry || entry.status !== 'published') return
    const base = memorySnapshot(entry)
    const previous = { ...base, versions:before.versions, validity:before.validity }
    const snapshot = { ...base, versions:after.versions, validity:after.validity }
    if (isDeepStrictEqual(previous,snapshot)) return
    const latest = this.db.prepare('SELECT max(version) AS version FROM memory_revisions WHERE entry_id=? AND context_id=?')
      .get(id, context).version
    if (!latest) this.insert(id,context,{ ...memoryBaseline(entry),snapshot:previous })
    this.insert(id,context,{ version:(latest ?? 1)+1,kind:'updated',changed_at:new Date().toISOString(),reason:reason ?? null,snapshot })
  }
}
