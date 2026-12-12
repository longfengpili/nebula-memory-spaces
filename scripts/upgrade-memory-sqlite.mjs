
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { MemoryDatabase, memoryDatabaseFile, memorySchemaVersion } from '../lib/memory-database.mjs'
import { SourceArchive } from '../lib/storage/source-archive.mjs'

const workspaceKinds = ['workspaces','names','attachments','workspace-search-activity']
const knownKinds = new Set([...workspaceKinds,'bindings','search_history','search_profile_snapshots',
  'relations','workspace_state','profile_selections','context_annotations','settings','recall-settings','internal','migration'])
const kindPriority = kind=>kind === 'workspaces' ? 0 : workspaceKinds.includes(kind) ? 1 : 2

function checkDatabase(db) {
  const integrity = db.prepare('PRAGMA integrity_check').all()
  const violations = db.prepare('PRAGMA foreign_key_check').all().length
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || violations) {
    throw new Error('SQLite 完整性或外键检查失败')
  }
  return { integrity_check:'ok', foreign_key_violations:violations }
}

function transferRecords(old, target) {
  const records = old.prepare('SELECT kind,owner,key,value FROM configuration_records ORDER BY kind,owner,key').all()
  const unknown = [...new Set(records.filter(record=>!knownKinds.has(record.kind)).map(record=>record.kind))]
  if (unknown.length) throw new Error('未识别的旧 SQLite 记录类别：'+unknown.join(', '))
  records.sort((a,b)=>kindPriority(a.kind)-kindPriority(b.kind))
  const summary = {}
  let relationCount = 0
  for (const { kind,owner,key,value } of records) {
    const record = JSON.parse(value)
    if (kind === 'internal') {
      if (owner || key !== 'index_ready' || typeof record !== 'boolean') throw new Error('旧索引状态无法识别')
    } else if (kind === 'migration' && key === 'pending') {
      if (owner || record !== false) throw new Error('旧 SQLite 迁移尚未完成')
    } else if (kind === 'migration' && (owner || key !== 'completed')) {
      throw new Error('旧迁移状态无法识别')
    } else {
      if (kind === 'workspaces' && (record.schema_version !== 1 ||
          typeof record.name !== 'string' || !record.name.trim())) throw new Error('旧空间配置无效')
      if (kind === 'search_history' && key !== record.id) throw new Error('检索历史编号不一致')
      target.writeRecord(kind,owner,key,record,kind === 'names')
      if (!isDeepStrictEqual(target.readRecord(kind,owner,key),record)) {
        throw new Error('旧记录迁移对账失败：'+kind)
      }
      if (kind === 'relations') relationCount += record.length
    }
    summary[kind] = (summary[kind] ?? 0)+1
  }
  return { legacy_records_by_kind:summary, relation_edges:relationCount }
}

function copyMemoryEntries(old, target) {
  const select = old.prepare('SELECT rowid,* FROM memory_entries ORDER BY rowid')
  const insert = target.db.prepare(`
    INSERT INTO memory_entries (rowid,entry_id,record_id,owner_level,entry_type,workspace_id,project_id,context_id,
      title,body,status,updated_at,attributes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `)
  let count = 0
  for (const row of select.iterate()) {
    const { rowid,id,owner_level,entry_type,workspace_id,project_id,context_id,title,body,status,updated_at,attributes } = row
    const recordId = owner_level === 'personal' ? id : JSON.parse(attributes).record?.id
    if (typeof recordId !== 'string' || !recordId.trim()) throw new Error('旧记忆缺少原始编号')
    if (entry_type === 'profile') target.putMemory({ ...JSON.parse(attributes), id, record_id:recordId, owner_level,
      entry_type, workspace_id, project_id, context_id, title, body, status, updated_at })
    else insert.run(rowid,id,recordId,owner_level,entry_type,workspace_id,project_id,context_id,title,body,status,updated_at,attributes)
    count++
  }
  return count
}

function checkedFile(file, expectedBytes, expectedHash) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size !== expectedBytes) throw new Error('资料原件类型或字节数不一致')
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(64 * 1024)
  const handle = fs.openSync(file,'r')
  try {
    let read
    while ((read = fs.readSync(handle,buffer,0,buffer.length,null)) > 0) hash.update(buffer.subarray(0,read))
  } finally {
    fs.closeSync(handle)
  }
  if (hash.digest('hex') !== expectedHash) throw new Error('资料原件 SHA-256 不一致')
}

function copySources(old, target, archive, source, destination) {
  const available = old.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('source_archives','source_files')").all()
  if (available.length === 1) throw new Error('旧归档表不完整')
  const oldRoot = path.join(source,'sources')
  const newRoot = path.join(destination,'sources')
  const insertArchive = target.prepare('INSERT INTO source_archives VALUES (?,?,?,?,?,?,?,?,?,?)')
  let archives = 0
  const archiveRows = available.length ? old.prepare('SELECT * FROM source_archives ORDER BY id,version').iterate() : []
  for (const row of archiveRows) {
    insertArchive.run(row.id,row.version,row.title,row.saved_at,row.updated_at,row.scope_json,row.provenance_json,
      row.body,row.body_format,row.chat_summary)
    archive.databaseRow(row.id,row.version)
    archives++
  }
  const insertFile = target.prepare('INSERT INTO source_files VALUES (?,?,?,?,?,?)')
  let files = 0
  let bytes = 0
  const directories = new Set()
  const fileRows = available.length ? old.prepare('SELECT * FROM source_files ORDER BY archive_id,version,file_index').iterate() : []
  for (const row of fileRows) {
    const { archive_id,version,file_index,name,size,sha256 } = row
    const oldDir = path.join(oldRoot,archive_id,version)
    const newDir = path.join(newRoot,archive_id,version)
    if (!directories.has(oldDir)) {
      for (const dir of [oldRoot,path.join(oldRoot,archive_id),oldDir]) {
        if (!fs.lstatSync(dir).isDirectory()) throw new Error('资料原件目录不能重定向')
      }
      fs.mkdirSync(newDir,{ recursive:true,mode:0o700 })
      directories.add(oldDir)
    }
    const oldFile = path.join(oldDir,String(file_index))
    const newFile = path.join(newDir,String(file_index))
    checkedFile(oldFile,size,sha256)
    fs.copyFileSync(oldFile,newFile,fs.constants.COPYFILE_EXCL)
    checkedFile(newFile,size,sha256)
    insertFile.run(archive_id,version,file_index,name,size,sha256)
    files++
    bytes += size
  }
  if (fs.existsSync(oldRoot)) {
    if (!fs.lstatSync(oldRoot).isDirectory()) throw new Error('资料原件目录不能重定向')
    const inventory = fs.readdirSync(oldRoot,{ recursive:true,withFileTypes:true })
    if (inventory.some(entry=>!entry.isFile() && !entry.isDirectory()) ||
        inventory.filter(entry=>entry.isFile()).length !== files) {
      throw new Error('资料原件目录有未登记文件或链接，请先核对副本')
    }
  }
  return { source_archive_versions:archives, source_files:files, files_sha256_verified:files, source_file_bytes:bytes }
}

const { values } = parseArgs({ options:{ source:{ type:'string' },destination:{ type:'string' } } })
if (!values.source || !values.destination) {
  throw new Error('用法：node scripts/upgrade-memory-sqlite.mjs --source <旧 SQLite 快照> --destination <不存在的新目录>')
}
const source = fs.realpathSync(values.source)
const requested = path.resolve(values.destination)
const destination = path.join(fs.realpathSync(path.dirname(requested)),path.basename(requested))
const relative = path.relative(source,destination)
if (!relative || (!relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
  throw new Error('迁移目标须在旧数据目录之外')
}
function checkDestination() {
  try {
    fs.lstatSync(destination)
    throw new Error('迁移目标须为新目录')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
checkDestination()
const sourceFile = memoryDatabaseFile(source)
if (!fs.lstatSync(sourceFile).isFile()) throw new Error('旧数据库须为普通文件')
const old = new DatabaseSync(sourceFile,{ readOnly:true })
try {
  old.exec('BEGIN')
  const { user_version } = old.prepare('PRAGMA user_version').get()
  if (user_version !== 0 || !old.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='configuration_records'").get()) {
    throw new Error('来源须为带 configuration_records 的旧版星域 SQLite')
  }
  checkDatabase(old)
  // Only publish a checked and closed database at the requested path.
  const staging = fs.mkdtempSync(path.join(path.dirname(destination),'.nebula-sqlite-upgrade-'))
  const target = MemoryDatabase.open(staging,{ migration:true })
  let summary
  try {
    const archive = new SourceArchive(staging,target.db)
    summary = target.transaction(()=>{
      for (const row of old.prepare('SELECT id FROM workspace_registry').iterate()) target.registerWorkspace(row.id)
      const memories = copyMemoryEntries(old,target)
      const records = transferRecords(old,target)
      const sources = copySources(old,target.db,archive,source,staging)
      target.rebuildTextIndex()
      target.db.exec("INSERT INTO memory_terms(memory_terms) VALUES ('integrity-check')")
      const dbChecks = checkDatabase(target.db)
      target.deleteRecord('migration','','pending')
      target.writeRecord('migration','','sqlite-upgrade',{ version:memorySchemaVersion,migrated_at:new Date().toISOString() },false)
      const workspaces = target.db.prepare('SELECT count(*) AS n FROM workspaces').get().n
      return { schema_version:memorySchemaVersion,workspaces,memories,...records,...sources,...dbChecks,fts_integrity_check:'ok' }
    })
  } finally {
    target.close()
  }
  checkDestination()
  fs.renameSync(staging,destination)
  console.log(JSON.stringify(summary,null,2))
} finally {
  old.close()
}
