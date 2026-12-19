import { captureReceiptSchema } from './delivery/capture-receipts.mjs'
import { recordSchema, personalProfileRevisionSchema } from './storage/memory-records.mjs'
import { trackBackupChanges } from './backup/backup-snapshot.mjs'
import { memoryRevisionSchema, manualRevisionSchema } from './reviews/memory-revisions.mjs'
import { promotionSchema } from './inspection/promotion-recommendations.mjs'
import { profileRecommendationSchema } from './profiles/profile-recommendations.mjs'
import { profileSchema } from './profiles/profile-storage.mjs'
import { profileConversionSchema } from './profiles/profile-conversion.mjs'
import { relationHistorySchema } from './relations/relation-history.mjs'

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

export function inspectMemorySchema(db) {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
  const { user_version } = db.prepare('PRAGMA user_version').get()
  const table = name=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
  if (user_version === 0 && (table('memory_entries') || table('configuration_records'))) {
    throw new Error('发现旧版星域 SQLite 库，请先运行 scripts/upgrade-memory-sqlite.mjs 迁移到新目录')
  }
  if (![0,2,memorySchemaVersion].includes(user_version)) {
    throw new Error('星域 SQLite 结构版本不受支持：' + user_version)
  }
  return { user_version, table }
}

export function initializeMemorySchema(database, { user_version, table }) {
  if (!user_version) {
    database.transaction(()=>{
      database.db.exec(recordSchema + schemas + profileSchema)
      database.db.exec('PRAGMA user_version = ' + memorySchemaVersion)
    })
  } else if (!table('memory_terms')) {
    database.transaction(()=>{
      database.db.exec(schemas)
      database.rebuildTextIndex()
    })
  }
  if (user_version === 2) database.transaction(()=>{
    if (database.db.prepare('PRAGMA user_version').get().user_version !== 2) return
    database.migrateProfiles(table('personal_profile_revisions'))
  })
  if (user_version) database.db.exec(relationAiChangeSchema + memoryRevisionSchema + profileRecommendationSchema + promotionSchema + manualRevisionSchema + captureReceiptSchema)
  database.db.exec(profileConversionSchema + relationHistorySchema)
}

export function migrateProfileSchema(database, hasHistory) {
  database.db.exec(profileSchema)
  database.db.exec(`
    INSERT INTO profiles (origin,entry_id,record_id,owner_level,workspace_id,project_id,context_id,
      title,body,status,updated_at,attributes)
    SELECT 'text',entry_id,record_id,owner_level,workspace_id,project_id,context_id,
      title,body,status,updated_at,attributes FROM memory_entries WHERE entry_type='profile'
  `)
  if (hasHistory) database.db.exec('ALTER TABLE personal_profile_revisions RENAME TO legacy_profile_revisions')
  database.db.exec(personalProfileRevisionSchema)
  if (hasHistory) database.db.exec(`
    INSERT INTO personal_profile_revisions SELECT profile_id,revision_key,value FROM legacy_profile_revisions;
    DROP TABLE legacy_profile_revisions;
  `)
  const selections = database.db.prepare('SELECT scope_key,entry_ref,value FROM profile_selections').all()
  for (const {scope_key,entry_ref,value} of selections) {
    database.profiles.write('profile_selections',scope_key,entry_ref,JSON.parse(value),true)
  }
  database.db.exec('DROP TABLE profile_selections')
  const annotations = database.db.prepare('SELECT workspace_id,context_ref,value FROM context_annotations').all()
  for (const {workspace_id,context_ref,value} of annotations) {
    database.profiles.write('context_annotations',workspace_id,context_ref,JSON.parse(value),true)
  }
  database.db.exec(`
    DELETE FROM memory_terms WHERE rowid IN (SELECT rowid FROM memory_entries WHERE entry_type='profile');
    DELETE FROM memory_entries WHERE entry_type='profile';
    PRAGMA user_version = ${memorySchemaVersion};
  `)
  trackBackupChanges(database.db)
  database.db.exec('UPDATE backup_revision SET revision=lower(hex(randomblob(16))) WHERE id=1')
  if (database.db.prepare('PRAGMA foreign_key_check').get()) throw new Error('画像迁移后外键校验失败')
}
