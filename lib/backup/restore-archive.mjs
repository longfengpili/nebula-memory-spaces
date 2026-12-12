import fs from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { createInflateRaw } from 'node:zlib'
import { Transform, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DatabaseSync } from '../node-sqlite.mjs'
import { validateBackupManifest, validBackupPath } from './backup-root.mjs'
import { backupDatabase } from './backup-snapshot.mjs'
import { memorySchemaVersion } from '../memory-database.mjs'

const maxSize = 4 * 1024 * 1024 * 1024 - 1
const maxDirectory = 64 * 1024 * 1024
const filenameEncoding = new TextDecoder('utf-8',{fatal:true})
const malformed = () => new Error('备份 ZIP 损坏，或使用了暂不支持的格式')
const safeName = name => validBackupPath(name) && name.split('/').every(part=>
  !/[<>:"|?*]|[. ]$/.test(part) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))
const pathKey = name => name.normalize('NFC').toLowerCase()

function boundedMeter(limit,hash) {
  let size = 0
  return new Transform({
    transform(chunk,_encoding,callback) {
      size += chunk.length
      if (size > limit) return callback(new Error('备份文件超出清单记录的大小'))
      hash?.update(chunk)
      callback(null,chunk)
    }
  })
}

export async function saveRestoreArchive(body,destination) {
  if (!body) throw new Error('GitHub 未返回备份文件')
  await pipeline(Readable.fromWeb(body),boundedMeter(maxSize),createWriteStream(destination,{flags:'wx',mode:0o600}))
}

async function read(file,size,position) {
  const buffer = Buffer.alloc(size)
  const {bytesRead} = await file.read(buffer,0,size,position)
  if (bytesRead !== size) throw malformed()
  return buffer
}

async function zipEntries(file,length) {
  if (length < 22 || length > maxSize) throw malformed()
  const tailSize = Math.min(length,22+0xffff)
  const tail = await read(file,tailSize,length-tailSize)
  let end = tailSize-22
  for (;end>=0;end--) {
    if (tail.readUInt32LE(end)===0x06054b50 && end+22+tail.readUInt16LE(end+20)===tailSize) break
  }
  if (end<0 || tail.readUInt32LE(end+4)!==0 || tail.readUInt16LE(end+8)!==tail.readUInt16LE(end+10)) throw malformed()
  const entries = tail.readUInt16LE(end+10)
  const size = tail.readUInt32LE(end+12)
  const start = tail.readUInt32LE(end+16)
  if (!entries || entries===0xffff || size>maxDirectory || start+size!==length-tailSize+end) throw malformed()
  const center = await read(file,size,start)
  let offset = 0
  const items = []
  for (let index=0;index<entries;index++) {
    if (offset+46>size || center.readUInt32LE(offset)!==0x02014b50) throw malformed()
    const header = center.subarray(offset,offset+46)
    const nameEnd = offset+46+header.readUInt16LE(28)
    const next = nameEnd+header.readUInt16LE(30)+header.readUInt16LE(32)
    if (next>size || next<=offset || header.readUInt16LE(34)!==0) throw malformed()
    const name = filenameEncoding.decode(center.subarray(offset+46,nameEnd))
    const flags = header.readUInt16LE(8)
    const method = header.readUInt16LE(10)
    const mode = (header.readUInt32LE(38)>>>16)&0o170000
    if (flags & ~0x080e || ![0,8].includes(method) || ![0,0o040000,0o100000].includes(mode)) throw malformed()
    const compressed = header.readUInt32LE(20)
    const sizeInZip = header.readUInt32LE(24)
    const local = header.readUInt32LE(42)
    if (local+30+compressed>start) throw malformed()
    items.push({name,flags,method,compressed,size:sizeInZip,local,mode})
    offset = next
  }
  if (offset!==size) throw malformed()
  return {items,start}
}

function archivePlan(items,manifest) {
  const expected = new Map()
  let totalSize=0
  const unique = new Set()
  const dirs = new Set()
  const addDir = name => {
    const parts = name.split('/')
    while(parts.length){
      dirs.add(parts.join('/'))
      parts.pop()
    }
  }
  for (const name of manifest.directories) {
    if (!safeName(name)) throw new Error('备份清单存在本机不支持的目录')
    addDir(name)
  }
  for (const file of manifest.files) {
    if (!safeName(file.path) || unique.has(pathKey(file.path)) || file.size>maxSize) {
      throw new Error('备份清单存在重名或本机不支持的路径')
    }
    totalSize+=file.size
    if(totalSize>maxSize)throw new Error('备份解压大小超过支持范围')
    expected.set(file.path,file)
    unique.add(pathKey(file.path))
    if (file.path.includes('/')) addDir(file.path.slice(0,file.path.lastIndexOf('/')))
  }
  const directoryKeys = new Set()
  for (const dir of dirs) {
    const key = pathKey(dir)
    if (unique.has(key) || directoryKeys.has(key)) throw new Error('备份清单的目录和文件名发生冲突')
    directoryKeys.add(key)
  }
  let prefix
  const files = []
  for (const item of items) {
    const separator = item.name.indexOf('/')
    if (separator<1) throw malformed()
    const parent = item.name.slice(0,separator)
    const name = item.name.slice(separator+1)
    if (!/^[\w.-]+$/.test(parent) || (prefix && prefix!==parent)) throw malformed()
    prefix = parent
    if (!name || name.endsWith('/')) {
      if (item.size || (name && !dirs.has(name.slice(0,-1)))) throw malformed()
      continue
    }
    const file = expected.get(name)
    if (!file || file.size!==item.size || item.mode===0o040000) throw new Error('ZIP 内容与备份清单不一致')
    expected.delete(name)
    files.push({item,file})
  }
  if (expected.size) throw new Error('ZIP 缺少备份清单中的文件')
  return {files,dirs}
}

export async function extractRestoreArchive(zip,root,manifest) {
  validateBackupManifest(manifest)
  if (manifest.format!==3) throw new Error('仅支持带 Git 校验清单的新格式备份')
  const file = await fs.open(zip,'r')
  try {
    const {items,start} = await zipEntries(file,(await file.stat()).size)
    const {files,dirs} = archivePlan(items,manifest)
    await fs.mkdir(root,{mode:0o700})
    for (const dir of dirs) await fs.mkdir(path.join(root,dir),{recursive:true})
    for (const {item,file:expected} of files) {
      const local = await read(file,30,item.local)
      const length = local.readUInt16LE(26)
      const data = item.local+30+length+local.readUInt16LE(28)
      if (local.readUInt32LE(0)!==0x04034b50 || local.readUInt16LE(6)!==item.flags ||
          local.readUInt16LE(8)!==item.method || data+item.compressed>start ||
          filenameEncoding.decode(await read(file,length,item.local+30))!==item.name) throw malformed()
      const input = item.compressed
        ? createReadStream(zip,{start:data,end:data+item.compressed-1})
        : Readable.from([])
      const hash = createHash('sha256')
      const streams = item.method===8 ? [input,createInflateRaw()] : [input]
      const target = path.join(root,expected.path)
      await pipeline(...streams,boundedMeter(expected.size,hash),createWriteStream(target,{flags:'wx',mode:0o600}))
      if ((await fs.stat(target)).size!==expected.size || hash.digest('hex')!==expected.sha256) {
        throw new Error('备份文件校验失败：'+expected.path)
      }
    }
  } finally {await file.close()}
  return inspectRestoredDatabase(root,manifest)
}

export function inspectRestoredDatabase(root,manifest) {
  const db = new DatabaseSync(path.join(root,backupDatabase),{readOnly:true})
  try {
    const {user_version} = db.prepare('PRAGMA user_version').get()
    if (![2,memorySchemaVersion].includes(user_version) ||
        db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite 版本、完整性或外键校验失败')
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name))
    for (const table of ['memory_entries','workspaces','workspace_state','backup_revision']) {
      if (!tables.has(table)) throw new Error('SQLite 缺少星域正式数据结构')
    }
    const revision = db.prepare('SELECT revision FROM backup_revision WHERE id=1').get()?.revision
    if (revision!==manifest.revision) throw new Error('SQLite 版本与备份清单不一致')
    const expected = new Map(manifest.files.map(file=>[file.path,file]))
    let originals = 0
    if (tables.has('source_files')) for (const row of db.prepare('SELECT archive_id,version,file_index,size,sha256 FROM source_files').iterate()) {
      const file = expected.get('sources/'+row.archive_id+'/'+row.version+'/'+row.file_index)
      if (file?.sha256!==row.sha256.toLowerCase() || file.size!==row.size) throw new Error('归档原件与 SQLite 登记不一致')
      originals++
    }
    const memories = db.prepare("SELECT count(*) AS n FROM memory_entries WHERE entry_type='memory'").get().n
    if (user_version === memorySchemaVersion && !tables.has('profiles')) throw new Error('SQLite 缺少正式画像表')
    const profiles = tables.has('profiles') ? db.prepare('SELECT count(*) AS n FROM profiles').get().n :
      db.prepare("SELECT count(*) AS n FROM memory_entries WHERE entry_type='profile'").get().n
    const workspaces = db.prepare('SELECT count(*) AS n FROM workspaces').get().n
    const projects = db.prepare('SELECT value FROM workspace_state').all().reduce((count,row)=>
      count+Object.keys(JSON.parse(row.value).projects ?? {}).length,0)
    return {memories,profiles,workspaces,projects,originals}
  } finally {db.close()}
}
