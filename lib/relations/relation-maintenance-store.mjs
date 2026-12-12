import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from '../node-sqlite.mjs'
import { relationAiSchema } from '../inspection/job-queue.mjs'
import { memoryRootFingerprint } from '../storage-paths.mjs'

export const maintenanceDataset = 'main'

const schema = `
  ${relationAiSchema}
  CREATE TABLE IF NOT EXISTS candidates (
    dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL,
    payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', decisions TEXT NOT NULL DEFAULT '[]',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (dataset,id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS maintenance_candidate_scope ON candidates(dataset,workspace_id,project_id,status);
  CREATE TABLE IF NOT EXISTS issues (
    dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT, project_id TEXT,
    payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY(dataset,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS automation (
    dataset TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), next_scan_at TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS automatic_failures (
    dataset TEXT PRIMARY KEY, due_at TEXT NOT NULL, failed_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS scans (
    dataset TEXT NOT NULL, id TEXT NOT NULL, report TEXT NOT NULL, PRIMARY KEY(dataset,id)
  ) STRICT;
`

const relationTables = [
  'candidates','issues','automation','automatic_failures','scans',
  'relation_ai_jobs','relation_ai_automation','relation_inspector_authorization'
]
const migrationKey = 'relation-maintenance-single-db'

function hasTable(db,table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
}

function transaction(db, callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function hasLegacyRows(db, dataset) {
  return relationTables.some(table=>hasTable(db,table) &&
    db.prepare('SELECT 1 FROM '+table+' WHERE dataset=? LIMIT 1').get(dataset))
}

export function initializeRelationStore(db, root) {
  if (hasTable(db,'relation_ai_jobs')) return
  const directory = process.env.NEBULA_RELATION_MAINTENANCE_DIR ??
    path.join(path.dirname(fs.realpathSync(root)),'.nebula-relation-maintenance')
  if (!path.isAbsolute(directory)) throw new Error('旧关系维护目录须为绝对路径')
  const legacyFile = path.join(directory,'relations.sqlite3')
  if (fs.existsSync(legacyFile)) {
    const info = fs.lstatSync(legacyFile)
    if (!info.isFile() || info.nlink!==1) throw new Error('旧关系维护库须为普通文件')
    const legacy = new DatabaseSync(legacyFile,{ readOnly:true })
    try {
      if (hasLegacyRows(legacy,memoryRootFingerprint(root))) {
        throw new Error('发现独立关系维护库，请先运行 scripts/migrate-relation-maintenance.mjs 合库')
      }
    } finally { legacy.close() }
  }
  transaction(db,()=>db.exec(schema))
}

export function migrateRelationMaintenance(root, legacyFile, sourceDataset) {
  const file = path.join(root,'nebula.sqlite3')
  const targetInfo = fs.lstatSync(file)
  const sourceInfo = fs.lstatSync(legacyFile)
  if (!targetInfo.isFile() || !sourceInfo.isFile() || targetInfo.nlink!==1 || sourceInfo.nlink!==1 ||
      path.relative(fs.realpathSync(file),fs.realpathSync(legacyFile))==='') {
    throw new Error('旧维护库与目标主库须为两个不同的普通 SQLite 文件')
  }
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
    if (![2,3].includes(db.prepare('PRAGMA user_version').get().user_version) || !hasTable(db,'migration_metadata')) {
      throw new Error('目标须为正式星域 SQLite 主库')
    }
    return transaction(db,()=>{
      const readMetadata = db.prepare('SELECT value FROM migration_metadata WHERE key=?')
      if (JSON.parse(readMetadata.get('pending')?.value ?? 'false')) {
        throw new Error('目标主库的 SQLite 迁移尚未完成')
      }
      const existing = readMetadata.get(migrationKey)
      if (existing) {
        const { source_dataset,counts } = JSON.parse(existing.value)
        if (source_dataset!==sourceDataset) throw new Error('该主库已导入另一份维护库归属')
        return { already_migrated:true,counts }
      }
      if (hasTable(db,'relation_ai_jobs')) throw new Error('目标主库已初始化关系维护表，请使用合库前的主库副本')
      const legacy = new DatabaseSync(legacyFile,{ readOnly:true })
      try {
        legacy.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN')
        if (!hasLegacyRows(legacy,sourceDataset)) throw new Error('旧维护库中找不到指定数据根归属')
        db.exec(schema)
        const counts = {}
        for (const table of relationTables) {
          counts[table] = 0
          if (!hasTable(legacy,table)) continue
          const columns = db.prepare('PRAGMA table_info('+table+')').all().map(column=>column.name)
          const select = legacy.prepare('SELECT '+columns.join(',')+' FROM '+table+' WHERE dataset=? ORDER BY rowid')
          const insert = db.prepare('INSERT INTO '+table+' ('+columns.join(',')+') VALUES ('+
            columns.map(()=>'?').join(',')+')')
          for (const row of select.iterate(sourceDataset)) {
            insert.run(...columns.map(column=>column==='dataset' ? maintenanceDataset : row[column]))
            counts[table]++
          }
        }
        db.prepare('INSERT INTO migration_metadata VALUES (?,?)')
          .run(migrationKey,JSON.stringify({ source_dataset:sourceDataset,counts }))
        return { already_migrated:false,counts }
      } finally { legacy.close() }
    })
  } finally { db.close() }
}
