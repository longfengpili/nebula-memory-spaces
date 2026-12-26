import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import sqlite from '../node-sqlite.mjs'

const { DatabaseSync } = sqlite

export const backupDatabase = 'nebula.sqlite3'
export const backupManifest = '.nebula-backup-manifest.json'
export const snapshotFolder = 'snapshot'

const dataTables = [
  'memory_entries', 'profiles', 'profile_memory_conversions', 'memory_revisions', 'workspaces', 'workspace_state', 'project_bindings', 'app_settings',
  'verification_requirements', 'verification_receipts', 'capture_receipts', 'promotion_recommendations', 'personal_profile_revisions', 'profile_recommendations', 'context_annotations', 'memory_relations',
  'source_archives', 'source_files', 'candidates', 'automation', 'relation_ai_automation', 'memory_relation_events'
]
const policyColumns = { candidates:['status','decisions','payload'], automation:['enabled'], relation_ai_automation:['enabled','max_pairs'] }
const sqliteTemporary = new Set(['-wal','-shm','-journal'].map(suffix=>backupDatabase+suffix))

export function trackBackupChanges(db, tables = dataTables) {
  db.exec("CREATE TABLE IF NOT EXISTS backup_revision (id INTEGER PRIMARY KEY CHECK (id=1), revision TEXT NOT NULL) STRICT; INSERT OR IGNORE INTO backup_revision VALUES (1,lower(hex(randomblob(16))));")
  for (const table of tables) {
    const fields = db.prepare('PRAGMA table_info('+table+')').all()
    if (!fields.length) continue
    const columns = policyColumns[table] ?? fields.map(row=>row.name)
    for (const action of ['INSERT','UPDATE','DELETE']) {
      const filter = action === 'UPDATE'
        ? ' WHEN '+columns.map(column=>'NEW."'+column+'" IS NOT OLD."'+column+'"').join(' OR ')
        : ''
      db.exec('CREATE TRIGGER IF NOT EXISTS backup_change_'+table+'_'+action+' AFTER '+action+' ON '+table+
        filter+' BEGIN UPDATE backup_revision SET revision=lower(hex(randomblob(16))) WHERE id=1; END;')
    }
  }
}

export const readBackupRevision = db=>db.prepare('SELECT revision FROM backup_revision WHERE id=1').get().revision

export async function backupHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function backupInventory(root, {copyTo, omitDatabase=false} = {}) {
  const directories = []
  const files = []
  async function walk(relative) {
    for (const entry of (await fs.readdir(path.join(root,relative),{withFileTypes:true}))
      .sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      if (!relative && (sqliteTemporary.has(entry.name) || (omitDatabase && entry.name === backupDatabase))) continue
      const name = relative ? relative+'/'+entry.name : entry.name
      if (entry.name.toLowerCase() === '.git' || /[\r\n\\]/.test(entry.name)) {
        throw new Error('数据目录含 Git 元数据或无法安全归档的路径：'+name)
      }
      const source = path.join(root,name)
      const target = copyTo && path.join(copyTo,name)
      if (entry.isDirectory()) {
        directories.push(name)
        if (target) await fs.mkdir(target)
        await walk(name)
      } else if (entry.isFile()) {
        if (target) await fs.copyFile(source,target)
        const file = target || source
        files.push({path:name,size:(await fs.stat(file)).size,sha256:await backupHash(file)})
      } else {
        throw new Error('数据目录含符号链接或非普通文件：'+name)
      }
    }
  }
  await walk('')
  return {directories,files}
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export async function backupInput(root, db) {
  const before = readBackupRevision(db)
  const extras = fingerprint(await backupInventory(root,{omitDatabase:true}))
  const revision = readBackupRevision(db)
  if (revision !== before) throw new Error('检查期间记忆库发生写入，请重试')
  return {revision,extras}
}

export async function captureMemoryBackup(root, target, {strictSources=false} = {}) {
  const live = new DatabaseSync(path.join(root,backupDatabase),{readOnly:true})
  try {
    live.exec('PRAGMA busy_timeout=5000;')
    const start = live.prepare('PRAGMA data_version').get().data_version
    await fs.mkdir(target)
    const dbFile = path.join(target,backupDatabase)
    if (sqlite.backup) await sqlite.backup(live,dbFile)
    else live.prepare('VACUUM INTO ?').run(dbFile)
    const extras = await backupInventory(root,{copyTo:target,omitDatabase:true})
    const extraHash = fingerprint(extras)
    if (extraHash !== fingerprint(await backupInventory(root,{omitDatabase:true})) ||
        start !== live.prepare('PRAGMA data_version').get().data_version) {
      throw new Error('备份期间数据目录发生写入，请重试')
    }
    const saved = new DatabaseSync(dbFile,{readOnly:true})
    let revision
    try {
      if (saved.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
          saved.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite 完整性或外键检查失败')
      revision = readBackupRevision(saved)
      const sourceFiles = new Map(extras.files.map(item=>[item.path,item]))
      const hasSources = saved.prepare("SELECT 1 FROM sqlite_schema WHERE name='source_files'").get()
      if (hasSources) for (const row of saved.prepare('SELECT archive_id,version,file_index,size,sha256 FROM source_files').iterate()) {
        const name = 'sources/'+row.archive_id+'/'+row.version+'/'+row.file_index
        const archived = sourceFiles.get(name)
        sourceFiles.delete(name)
        if (archived?.sha256 !== row.sha256.toLowerCase() || archived.size !== row.size) {
          throw new Error('备份快照与原件登记不一致')
        }
      }
      if (strictSources && [...sourceFiles.keys()].some(name=>name.startsWith('sources/'))) {
        throw new Error('备份快照包含未登记的原件')
      }
    } finally {saved.close()}
    const files = [{path:backupDatabase,size:(await fs.stat(dbFile)).size,sha256:await backupHash(dbFile)},...extras.files]
    return {format:3,revision,extras:extraHash,directories:extras.directories,files,created_at:new Date().toISOString()}
  } finally {live.close()}
}
