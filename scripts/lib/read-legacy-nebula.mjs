import fs from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { createHash } from 'node:crypto'

const registryDirectories = ['attachments', 'bindings', 'business-memory', 'metadata', 'names',
  'native-personal', 'personal-knowledge', 'settings', 'workspace-search-activity', 'workspaces']
const sourceId = /^(?:S[0-9]{6}|[DW][0-9a-f]{32})$/
const sourceVersion = /^v[0-9]{3,6}$/
const historyId = /^(?:\d{13}-[a-f0-9-]{36}|query-[a-f0-9]{64})$/
const directoryId = /^[A-Za-z0-9_-]{1,64}$/
const named = value => typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
const chatTranscript = text => /^## 用户 · \d{4}-\d\d-\d\dT/m.test(text) &&
  /^## 助手 · \d{4}-\d\d-\d\dT/m.test(text)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const relativeName = (root, file) => path.relative(root, file).split(path.sep).join('/')

function checkedStat(file, kind) {
  const stat = fs.lstatSync(file, { throwIfNoEntry:false })
  if (stat && !(kind === 'directory' ? stat.isDirectory() : stat.isFile())) {
    throw new Error('旧库' + kind + '类型不符或发生重定向：' + path.basename(file))
  }
  return stat
}

function entries(directory) {
  if (!checkedStat(directory,'directory')) return []
  return fs.readdirSync(directory, { withFileTypes:true }).sort((a,b)=>a.name.localeCompare(b.name,'en'))
}

function readText(file) {
  if (!checkedStat(file,'file')) return undefined
  return fs.readFileSync(file,'utf8').replace(/^\uFEFF/, '')
}

function decode(text, file) {
  try { return JSON.parse(text) }
  catch (error) {
    throw new Error('旧库 JSON 无效：' + path.basename(file), { cause:error })
  }
}

function lines(file) {
  return (readText(file) ?? '').split(/\r?\n/).filter(line=>line.trim()).map(line=>decode(line,file))
}

function* jsonFiles(directory) {
  for (const entry of entries(directory)) {
    const file = path.join(directory,entry.name)
    if (entry.isDirectory()) yield* jsonFiles(file)
    else if (entry.name.endsWith('.json')) yield file
    else if (entry.isSymbolicLink()) throw new Error('旧库登记目录有重定向：' + entry.name)
  }
}

function readRecords(root) {
  const files = registryDirectories.flatMap(name=>[...jsonFiles(path.join(root,name))])
  const relationFile = path.join(root,'memory-relations.json')
  if (checkedStat(relationFile,'file')) files.push(relationFile)
  const records = files.map(file=>({ path:relativeName(root,file), value:decode(readText(file),file) }))

  const history = path.join(root,'search-history')
  const snapshot = path.join(history,'query.jsonl')
  if (checkedStat(history,'directory')) {
    const historyRows = checkedStat(snapshot,'file') ? lines(snapshot) : entries(history).flatMap(entry=>{
      const id = entry.name.slice(0,-5)
      if (!entry.name.endsWith('.json') || !historyId.test(id)) return []
      const file = path.join(history,entry.name)
      return [{ ...decode(readText(file),file), id }]
    })
    if (historyRows.some(row=>!row || typeof row.id !== 'string')) throw new Error('旧检索历史缺少记录 ID')
    records.push({ path:'search-history/query.jsonl', value:historyRows })
  }
  return records
}

function activeLedger(directory) {
  if (!checkedStat(directory,'directory')) return []
  const latest = new Map()
  for (const node of lines(path.join(directory,'nodes.jsonl'))) {
    if (!node || (typeof node.id !== 'string' && typeof node.id !== 'number') ||
        (!node.deleted && typeof node.text !== 'string')) throw new Error('旧记忆节点无效')
    latest.set(String(node.id),node)
  }
  return [...latest.values()].filter(node=>!node.deleted && !node.archived)
}

function ledgerEdges(directory, profiles) {
  if (!checkedStat(directory,'directory')) return []
  const allowed = new Set(profiles.map(profile=>profile.id))
  const latest = new Map()
  for (const edge of lines(path.join(directory,'edges.jsonl'))) {
    if (!edge || typeof edge !== 'object') throw new Error('旧记忆连线无效')
    const a = String(edge.a ?? edge.from), b = String(edge.b ?? edge.to)
    if (a === b || !allowed.has(a) || !allowed.has(b)) continue
    const key = JSON.stringify([a,b].sort())
    if (edge.deleted) latest.delete(key)
    else latest.set(key,{ ...edge, a,b })
  }
  return [...latest.values()]
}

function* retiredLedgers(directory, name, profiles) {
  if (!checkedStat(directory,'directory')) return
  const rows = activeLedger(directory)
  if (rows.length) yield { name,activeNodes:rows.length,
    unmapped:rows.filter(node=>!isDeepStrictEqual(node,profiles.get(String(node.id)))).length }
  for (const child of entries(path.join(directory,'__ns__')).filter(item=>directoryId.test(item.name))) {
    yield* retiredLedgers(path.join(directory,'__ns__',child.name),name + '/__ns__/' + child.name, profiles)
  }
}

function hashFile(file) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(128 * 1024)
  const fd = fs.openSync(file,'r')
  try {
    for (let read; (read = fs.readSync(fd,buffer)) > 0;) hash.update(buffer.subarray(0,read))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

function archiveRecord(directory, id, version) {
  const file = path.join(directory,'manifest.json')
  const manifest = decode(readText(file),file)
  if (!manifest || manifest.id !== id || manifest.version !== version || !named(manifest.title) ||
      !Array.isArray(manifest.files) || !manifest.files.every((item,index)=>item?.index === index &&
        named(item.name) && Number.isSafeInteger(item.size) && item.size >= 0 && /^[a-f0-9]{64}$/.test(item.sha256))) {
    throw new Error('旧原件登记无效：' + id + '/' + version)
  }
  const files = manifest.files.map(item=>{
    const filePath = path.join(directory,String(item.index))
    if (checkedStat(filePath,'file')?.size !== item.size || hashFile(filePath) !== item.sha256) {
      throw new Error('旧原件 SHA-256 或大小不一致：' + id + '/' + version + '/' + item.index)
    }
    return { ...item, path:filePath }
  })
  const summaryFile = path.join(directory,'chat-summary.md')
  const summary = checkedStat(summaryFile,'file') ? fs.readFileSync(summaryFile,'utf8') : null
  if (summary !== null && (!summary.trim() || Buffer.byteLength(summary)>64*1024 || chatTranscript(summary))) {
    throw new Error('旧聊天总结无效：' + id + '/' + version)
  }
  let document = summary === null ? null : { text:summary, format:'markdown' }
  if (!document && manifest.legacy?.kind === 'published_wiki') {
    const readable = files.filter(item=>/\.(md|txt)$/i.test(item.name))
    const primary = readable.find(item=>item.name === manifest.legacy.reading_name) ?? readable[0]
    if (primary) {
      const text = fs.readFileSync(primary.path,'utf8')
      if (!chatTranscript(text)) document = {
        text:text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trimStart(),
        format:/\.md$/i.test(primary.name) ? 'markdown' : 'text'
      }
    }
  }
  return { key:'source-archive:' + id + ':' + version, manifest, files, summary, document }
}

function readSources(root) {
  const base = path.join(root,'source-archive')
  return entries(base).filter(source=>sourceId.test(source.name)).flatMap(source=>{
    const directory = path.join(base,source.name)
    return entries(directory).filter(version=>sourceVersion.test(version.name)).map(version=>{
      const folder = path.join(directory,version.name)
      checkedStat(folder,'directory')
      return archiveRecord(folder,source.name,version.name)
    })
  })
}

function isoDate(value) {
  if (value == null || value === '') return null
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? null : date.toISOString()
}

/**
 * Read a quiesced legacy data snapshot. legacyRoot is the original absolute path
 * when reading a copy, because legacy personal profile references hashed that path.
 */
export function readLegacyMemory(root, { legacyRoot = root } = {}) {
  root = path.resolve(root)
  if (!checkedStat(root,'directory')) throw new Error('找不到旧数据目录')
  const ordinary = path.join(root,'ordinary')
  const libraryEntries = entries(ordinary)
  const personal = path.join(ordinary,'personal-profile')
  const prefix = 'ordinary:' + digest(path.resolve(legacyRoot,'ordinary','default')) + ':'
  const current = activeLedger(personal)
  const profiles = current.filter(node=>node.kind === 'profile').map(node=>({
    id:String(node.id), legacyId:prefix + node.id, kind:'profile', text:node.text,
    createdAt:isoDate(node.createdAt ?? node.ts), updatedAt:isoDate(node.updatedAt ?? node.ts), node
  }))
  const registered = new Map(profiles.map(profile=>[profile.id,profile.node]))
  const retiredLibraries = libraryEntries.filter(entry=>directoryId.test(entry.name) && entry.name !== 'personal-profile')
    .flatMap(entry=>[...retiredLedgers(path.join(ordinary,entry.name),entry.name,registered)])
  return {
    records:readRecords(root), profiles, profileEdges:ledgerEdges(personal,profiles),
    sources:readSources(root), retiredLibraries,unclassifiedProfileRecords:current.length-profiles.length
  }
}
