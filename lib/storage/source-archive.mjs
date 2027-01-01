import fs from 'node:fs'
import { trackBackupChanges } from '../backup/backup-snapshot.mjs'
import { archiveChanged } from '../relations/relation-events.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { LexicalIndexCache } from '../recall/project-lexical.mjs'
import { recallExcerpt, searchLexical } from '../recall/project-recall.mjs'
import { recallExperiment } from '../recall/retrieval-query.mjs'
import { addDescriptorHits, rankKnowledge, descriptorReader } from '../recall/universal-ranking.mjs'
import { planRecall } from '../recall/universal-query.mjs'
import { references } from '../relations/memory-relations.mjs'

const sourceId = /^(?:S[0-9]{6}|[DW][0-9a-f]{32})$/
const sourceVersion = /^v[0-9]{3,6}$/
const prefix = 'source-archive:'
const summaryFile = 'chat-summary.md'
const chatTranscript = text => /^## 用户 · \d{4}-\d\d-\d\dT/m.test(text) &&
  /^## 助手 · \d{4}-\d\d-\d\dT/m.test(text)
const validSummary = text => typeof text === 'string' && text.trim() &&
  Buffer.byteLength(text) <= 64 * 1024 && !chatTranscript(text)
function startsWithTranscript(file) {
  const descriptor = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(128 * 1024)
    const size = fs.readSync(descriptor, buffer, 0, buffer.length, 0)
    return chatTranscript(buffer.toString('utf8', 0, size))
  } finally { fs.closeSync(descriptor) }
}
const named = value => typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
const fileStat = file => {
  const stat = fs.lstatSync(file)
  if (!stat.isFile()) throw new Error('归档原件须为普通文件')
  return stat
}
function dirStat(directory) {
  const stat = fs.lstatSync(directory)
  if (!stat.isDirectory()) throw new Error('归档目录不能重定向')
}
function fingerprint(file) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(128 * 1024)
  const descriptor = fs.openSync(file, 'r')
  let size = 0
  try {
    for (let read; (read = fs.readSync(descriptor, buffer)) > 0;) {
      size += read
      hash.update(buffer.subarray(0, read))
    }
  } finally { fs.closeSync(descriptor) }
  return { size, sha256:hash.digest('hex') }
}

function hasWordDocumentParts(bytes) {
  // Read ZIP directory names without extracting or rendering the uploaded document.
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  let end = bytes.length - 22
  const earliestEnd = Math.max(0, end - 0xffff)
  for (; end >= earliestEnd; end--) {
    if (bytes.subarray(end, end + 4).equals(endSignature) &&
        end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break
  }
  if (end < earliestEnd || bytes.readUInt32LE(0) !== 0x04034b50) return false
  const entries = bytes.readUInt16LE(end + 10)
  const start = bytes.readUInt32LE(end + 16)
  if (start + bytes.readUInt32LE(end + 12) !== end) return false
  const required = new Set(['[Content_Types].xml', '_rels/.rels', 'word/document.xml'])
  let offset = start
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) return false
    const nameEnd = offset + 46 + bytes.readUInt16LE(offset + 28)
    const next = nameEnd + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32)
    if (next > end) return false
    required.delete(bytes.toString('utf8', offset + 46, nameEnd))
    offset = next
  }
  return offset === end && required.size === 0
}

// Offline reports are inert downloads. Reject all markup outside the report template.
function validateOfflineReport(bytes) {
  const html = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  const prefix = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">'
  if (!html.startsWith(prefix) || !html.endsWith('</main></html>')) throw new Error('离线报告格式无效')
  const content = html.slice(prefix.length)
  const opening = /^<title>[^<]+<\/title><style>[a-zA-Z0-9.,:;#%{}()\s-]+<\/style><main><h1>[^<]+<\/h1>/
  const first = opening.exec(content)
  if (!first) throw new Error('离线报告标题或结构无效')
  // Consume the entire body in order, without allowing nested or unmatched tags.
  const block = /<p>[^<]+<\/p>|<h2>[^<]+<\/h2>|<a href="https?:\/\/[^"<>\s]+">[^<]+<\/a>|<table>(?:<tr><th>[^<]+<\/th><td>[^<]+<\/td><td><a href="https?:\/\/[^"<>\s]+">[^<]+<\/a><\/td><\/tr>)+<\/table>/y
  let cursor = first[0].length, hasBody = false, hasLink = false
  while (cursor < content.length - '</main></html>'.length) {
    block.lastIndex = cursor
    const match = block.exec(content)
    if (!match) throw new Error('离线报告含未支持的内容')
    if (match[0].startsWith('<p>') && match[0].slice(3,-4).trim()) hasBody = true
    for (const [,href] of match[0].matchAll(/<a href="([^"]+)">/g)) {
      // Accept exactly the single-pass escapes produced by Python html.escape.
      if (/&(?!(?:amp|quot|#x27|lt|gt);)/.test(href)) throw new Error('离线报告来源无效')
      const decoded = href.replaceAll('&quot;', '"').replaceAll('&#x27;', "'")
        .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      const url = URL.parse(decoded)
      if (!url || !url.hostname || url.username || url.password || href.includes('\\') ||
          !['https:', 'http:'].includes(url.protocol)) throw new Error('离线报告来源无效')
      hasLink = true
    }
    cursor = block.lastIndex
  }
  if (!hasBody || !hasLink || content.slice(cursor) !== '</main></html>') throw new Error('离线报告缺少正文或来源')
}

function validatedOriginal({ filename, base64, sha256 }) {
  if (!named(filename) || filename.length > 255 || /[<>:"/\\|?*]/.test(filename) ||
      (filename !== 'research-zh-cn.html' && !/\.(?:xlsx?|md|pdf|docx)$/i.test(filename)) || typeof base64 !== 'string' || base64.length > 7 * 1024 * 1024 ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('项目原件名称或校验信息无效')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length || bytes.length > 5 * 1024 * 1024 || bytes.toString('base64') !== base64 ||
      createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error('项目原件内容或校验值无效')
  }
  if (/\.html$/i.test(filename)) validateOfflineReport(bytes)
  if (/\.pdf$/i.test(filename) && !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('项目原件 PDF 格式无效')
  }
  if (/\.docx$/i.test(filename) && !hasWordDocumentParts(bytes)) {
    throw new Error('项目原件 DOCX 格式无效')
  }
  return bytes
}

export function deliverySourceId({ workspace_id, project_id, context_id }, taskId, kind) {
  return 'D' + createHash('sha256').update(JSON.stringify([workspace_id, project_id, context_id, taskId, ...(kind ? [kind] : [])]))
    .digest('hex').slice(0, 32)
}

const chatSummarySchema = `
  CREATE TABLE IF NOT EXISTS chat_summary_revisions (
    archive_id TEXT NOT NULL, archive_version TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    kind TEXT NOT NULL, changed_at TEXT, body TEXT NOT NULL,
    PRIMARY KEY(archive_id, archive_version, version),
    FOREIGN KEY(archive_id, archive_version) REFERENCES source_archives(id,version) ON DELETE CASCADE
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS chat_summary_initial AFTER INSERT ON source_archives
    WHEN NEW.chat_summary IS NOT NULL BEGIN
      INSERT INTO chat_summary_revisions VALUES
        (NEW.id,NEW.version,1,'published',NEW.updated_at,NEW.chat_summary);
    END;
  CREATE TRIGGER IF NOT EXISTS chat_summary_updated AFTER UPDATE OF chat_summary ON source_archives
    WHEN NEW.chat_summary IS NOT NULL AND NEW.chat_summary IS NOT OLD.chat_summary BEGIN
      INSERT OR IGNORE INTO chat_summary_revisions
        SELECT OLD.id,OLD.version,1,'baseline',NULL,OLD.chat_summary WHERE OLD.chat_summary IS NOT NULL;
      INSERT INTO chat_summary_revisions
        SELECT NEW.id,NEW.version,COALESCE(MAX(version),0)+1,
          CASE WHEN OLD.chat_summary IS NULL THEN 'published' ELSE 'updated' END,
          NEW.updated_at,NEW.chat_summary
        FROM chat_summary_revisions WHERE archive_id=NEW.id AND archive_version=NEW.version;
    END;
`;

export class SourceArchive {
  #referenceCache = new Map()
  #referenceBytes = 0

  constructor(root, db, lexicalCache = new LexicalIndexCache()) {
    this.root = path.join(root, db ? 'sources' : 'source-archive')
    this.db = db
    this.lexicalCache = lexicalCache
    db?.exec([
      'CREATE TABLE IF NOT EXISTS source_archives (',
      '  id TEXT NOT NULL, version TEXT NOT NULL, title TEXT NOT NULL,',
      '  saved_at TEXT NOT NULL, updated_at TEXT NOT NULL, scope_json TEXT, provenance_json TEXT,',
      '  body TEXT, body_format TEXT, chat_summary TEXT,',
      '  PRIMARY KEY (id, version)',
      ') STRICT;',
      'CREATE TABLE IF NOT EXISTS source_files (',
      '  archive_id TEXT NOT NULL, version TEXT NOT NULL,',
      '  file_index INTEGER NOT NULL CHECK (file_index >= 0),',
      '  name TEXT NOT NULL, size INTEGER NOT NULL CHECK (size >= 0), sha256 TEXT NOT NULL,',
      '  PRIMARY KEY (archive_id, version, file_index),',
      '  FOREIGN KEY (archive_id, version) REFERENCES source_archives(id, version) ON DELETE CASCADE',
      ') STRICT;',
    ].join('\n'))
    if (db) {
      db.exec(chatSummarySchema)
      trackBackupChanges(db,['source_archives','source_files','chat_summary_revisions'])
    }
  }

  databaseRow(id, version) {
    if (!sourceId.test(id ?? '') || !sourceVersion.test(version ?? '')) throw new Error('资料来源编号或版本无效')
    return this.db.prepare('SELECT * FROM source_archives WHERE id = ? AND version = ?').get(id, version)
  }

  directory(id, version, create = false) {
    if (!sourceId.test(id ?? '') || !sourceVersion.test(version ?? '')) throw new Error('资料来源编号或版本无效')
    const parent = path.join(this.root, id)
    if (create) fs.mkdirSync(this.root, { recursive:true })
    dirStat(this.root)
    if (create) fs.mkdirSync(parent, { recursive:true })
    dirStat(parent)
    return path.join(parent, version)
  }

  savePersonalKnowledge({ title, text, original }, {origin='mcp'} = {}) {
    if (!named(title) || title.length > 160 || typeof text !== 'string' ||
        !text.trim() || Buffer.byteLength(text) > 64 * 1024) throw new Error('标题或个人知识正文无效')
    if (chatTranscript(text)) throw new Error('聊天归档须同时提供聊天总结')
    if (original !== undefined && !/\.pdf$/i.test(original?.filename ?? '')) {
      throw new Error('个人知识原件须为 PDF')
    }
    const attachment = original === undefined ? null : validatedOriginal(original)
    const identity = attachment ? [title, text, original.filename, original.sha256] : [title, text]
    const id = 'W' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)
    const version = 'v001'
    if (this.db) {
      const files = attachment ? [{ index:0, name:original.filename, size:attachment.length, sha256:original.sha256 }] : []
      const legacy = { kind:'published_wiki', origin, status:'published', references:[] }
      const existing = this.databaseRow(id, version)
      if (existing?.title === title) {
        // Imported notes can still have their generated reading document registered.
        const manifest = this.read(id, version)
        const [reading, ...originals] = manifest.files
        const readingFile = { index:0, name:'knowledge.md', size:Buffer.byteLength(text),
          sha256:createHash('sha256').update(text).digest('hex') }
        if (isDeepStrictEqual(reading, readingFile) &&
            isDeepStrictEqual(originals.map((file, index) => ({ ...file, index })), files)) {
          this.publishPayload(id, version, manifest.files, [], false)
          return { id:prefix + id + ':' + version, scope:'personal_knowledge' }
        }
      }
      this.saveDatabase({ id, version, title, files, legacy }, attachment ? [attachment] : [],
        { body:text, bodyFormat:'markdown' })
      return { id:prefix + id + ':' + version, scope:'personal_knowledge' }
    }
    fs.mkdirSync(this.root, { recursive:true })
    dirStat(this.root)
    const temp = path.join(this.root, '.mcp-' + randomUUID() + '.md')
    const tempOriginal = attachment ? temp + '.pdf' : null
    fs.writeFileSync(temp, text, { flag:'wx' })
    try {
      const files = [{ source:temp, name:'knowledge.md' }]
      if (attachment) {
        fs.writeFileSync(tempOriginal, attachment, { flag:'wx' })
        files.push({ source:tempOriginal, name:original.filename })
      }
      this.save({ id, version:'v001', title, files,
        legacy:{ kind:'published_wiki', origin:'mcp', status:'published', references:[] } })
      return { id:prefix + id + ':v001', scope:'personal_knowledge' }
    } finally {
      fs.unlinkSync(temp)
      if (tempOriginal) fs.rmSync(tempOriginal, { force:true })
    }
  }

  saveKnowledgeOriginal(scope, taskId, { filename, base64, sha256 } = {}) {
    const bytes = validatedOriginal({ filename, base64, sha256 })
    fs.mkdirSync(this.root, { recursive:true })
    dirStat(this.root)
    const temp = path.join(this.root, '.project-import-' + randomUUID())
    fs.writeFileSync(temp, bytes, { flag:'wx' })
    const id = deliverySourceId(scope, taskId)
    try {
      this.save({ id, version:'v001', title:filename, scope, files:[{ source:temp, name:filename }] })
      return prefix + id + ':v001'
    } finally {
      fs.unlinkSync(temp)
    }
  }

  save({ id, version, title, files, scope, chatSummary, legacy }) {
    if (!named(title) || title.length > 300 || !Array.isArray(files) || !files.length || files.length > 500) {
      throw new Error('原件归档标题或文件清单无效')
    }
    const names = new Set()
    const list = files.map(({ source, name, expected_sha256 }, index) => {
      if (!path.isAbsolute(source) || !named(name) || name.length > 800 || names.has(name.toLowerCase())) {
        throw new Error('原件路径或名称无效或重复')
      }
      fileStat(source)
      const actual = fs.realpathSync(source)
      const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value
      if (normalize(actual) !== normalize(path.resolve(source))) throw new Error('原件路径不能重定向')
      names.add(name.toLowerCase())
      const actualFile = fingerprint(source)
      if (expected_sha256 !== undefined && actualFile.sha256 !== expected_sha256) {
        throw new Error('归档原件与交付核验指纹不一致')
      }
      return { index, name, ...actualFile }
    })
    if (legacy && (!['published_wiki','registered_source'].includes(legacy.kind) ||
        typeof legacy.origin !== 'string' || !Array.isArray(legacy.references) ||
        !legacy.references.every(ref => typeof ref === 'string' && ref.startsWith(prefix)) ||
        (legacy.links && !Object.values(legacy.links).every(ref => legacy.references.includes(ref))) ||
        (legacy.reading_name && !list.some(file => file.name === legacy.reading_name)))) {
      throw new Error('旧知识库来源登记无效')
    }
    const entry = { id, version, title, files:list, ...(scope ? { scope } : {}), ...(legacy ? { legacy } : {}) }
    const key = prefix + id + ':' + version
    if (chatSummary !== undefined && !validSummary(chatSummary)) throw new Error('请提供有效的聊天总结')
    const primary = list.find(item => /\.(md|txt)$/i.test(item.name))
    if (this.db) {
      const sources = files.map(file => file.source)
      if (chatSummary === undefined && primary && startsWithTranscript(sources[primary.index]) &&
          !this.databaseRow(id, version)?.chat_summary) throw new Error('聊天归档须同时提供聊天总结')
      return this.saveDatabase(entry, sources, { ...this.publishedBody(entry, sources), chatSummary })
    }
    const directory = this.directory(id, version, true)
    if (chatSummary === undefined && primary && !fs.existsSync(path.join(directory, summaryFile)) &&
        startsWithTranscript(files[primary.index].source)) throw new Error('聊天归档须同时提供聊天总结')
    const existing = () => {
      const manifest = this.read(id, version)
      const { saved_at: _saved, ...registered } = manifest
      if (!isDeepStrictEqual(registered, entry)) throw new Error('星云已登记该来源版本，原件内容不同')
      for (const item of list) {
        const file = this.file(prefix + id + ':' + version, String(item.index))
        if (fingerprint(file.path).sha256 !== item.sha256) throw new Error('星云原件校验失败')
      }
      if (chatSummary !== undefined) this.setChatSummary(key, chatSummary)
      return manifest
    }
    if (fs.existsSync(directory)) return existing()
    const stage = fs.mkdtempSync(path.join(path.dirname(directory), '.stage-'))
    const manifest = { ...entry, saved_at:new Date().toISOString() }
    try {
      for (const item of list) {
        const target = path.join(stage, String(item.index))
        fs.copyFileSync(files[item.index].source, target, fs.constants.COPYFILE_EXCL)
        if (fingerprint(target).sha256 !== item.sha256) throw new Error('复制过程中原件发生变化')
      }
      fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag:'wx' })
      if (chatSummary !== undefined) fs.writeFileSync(path.join(stage, summaryFile), chatSummary, { flag:'wx' })
      try { fs.renameSync(stage, directory) } catch (error) {
        if (fs.existsSync(directory)) return existing()
        throw error
      }
      return manifest
    } finally {
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive:true, force:true })
    }
  }

  publishedBody({ legacy, files }, sources) {
    if (legacy?.kind !== 'published_wiki') return {}
    const readable = files.filter(item => /\.(md|txt)$/i.test(item.name))
    const primary = readable.find(item => item.name === legacy.reading_name) ?? readable[0]
    if (!primary) return {}
    const text = fs.readFileSync(sources[primary.index], 'utf8')
    if (chatTranscript(text)) return {}
    return {
      body:text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trimStart(),
      bodyFormat:/\.md$/i.test(primary.name) ? 'markdown' : 'text',
    }
  }

  importLegacy(manifest, sources, chatSummary) {
    if (!this.db) throw new Error('须指定迁移目标数据库')
    const { id, version, title, files, scope, legacy, saved_at:savedAt } = manifest
    this.validateManifest(id, version, manifest)
    if (!Array.isArray(sources) || sources.length !== files.length ||
        typeof savedAt !== 'string' || !Number.isFinite(Date.parse(savedAt)) ||
        (chatSummary !== undefined && !validSummary(chatSummary))) {
      throw new Error('原件迁移登记无效')
    }
    for (const item of files) {
      const source = sources[item.index]
      if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('原件迁移路径无效')
      fileStat(source)
      const actual = fingerprint(source)
      if (item.sha256 !== actual.sha256 || item.size !== actual.size) throw new Error('原件迁移校验失败')
    }
    const entry = { id, version, title, files, ...(scope ? { scope } : {}), ...(legacy ? { legacy } : {}) }
    return this.saveDatabase(entry, sources, { ...this.publishedBody(entry, sources), savedAt, chatSummary })
  }

  // Only a committed SQLite registration exposes a payload. A matching retry can
  // adopt an immutable payload left behind by a rolled-back outer transaction.
  saveDatabase(entry, sources, { body = null, bodyFormat = null, chatSummary, savedAt = new Date().toISOString() } = {}) {
    const { id, version, title, files, scope, legacy } = entry
    this.validateManifest(id, version, entry)
    const db = this.db
    db.exec('SAVEPOINT save_source_archive')
    let changed, manifest
    try {
      const row = db.prepare('INSERT INTO source_archives ' +
        '(id, version, title, saved_at, updated_at, scope_json, provenance_json, body, body_format, chat_summary) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id, version) DO NOTHING')
        .run(id, version, title, savedAt, savedAt, scope ? JSON.stringify(scope) : null,
          legacy ? JSON.stringify(legacy) : null, body, bodyFormat, chatSummary ?? null)
      manifest = { ...entry, saved_at:savedAt }
      changed = Boolean(row.changes)
      if (row.changes) {
        const insert = db.prepare('INSERT INTO source_files ' +
          '(archive_id, version, file_index, name, size, sha256) VALUES (?, ?, ?, ?, ?, ?)')
        for (const item of files) insert.run(id, version, item.index, item.name, item.size, item.sha256)
      } else {
        manifest = this.read(id, version)
        const { saved_at: _saved, ...registered } = manifest
        if (!isDeepStrictEqual(registered, entry) || this.databaseRow(id, version).body !== body) {
          throw new Error('星云已登记该来源版本，原件内容不同')
        }
        if (chatSummary !== undefined) {
          changed = this.databaseRow(id,version).chat_summary !== chatSummary
          this.setChatSummary(prefix + id + ':' + version,chatSummary,false)
        }
      }
      if (files.length) this.publishPayload(id, version, files, sources, Boolean(row.changes))
      db.exec('RELEASE save_source_archive')
    } catch (error) {
      db.exec('ROLLBACK TO save_source_archive; RELEASE save_source_archive')
      throw error
    }
    if (changed) archiveChanged(db,prefix + id + ':' + version)
    return manifest
  }

  publishPayload(id, version, files, sources, publish) {
    const directory = this.directory(id, version, publish)
    if (!publish || fs.existsSync(directory)) {
      dirStat(directory)
      if (fs.readdirSync(directory).length !== files.length) throw new Error('星云原件清单校验失败')
      for (const item of files) {
        const file = path.join(directory, String(item.index))
        if (fileStat(file).size !== item.size || fingerprint(file).sha256 !== item.sha256) {
          throw new Error('星云原件校验失败')
        }
      }
      return
    }
    const stage = fs.mkdtempSync(path.join(path.dirname(directory), '.stage-'))
    try {
      for (const item of files) {
        const target = path.join(stage, String(item.index))
        const source = sources[item.index]
        if (Buffer.isBuffer(source)) fs.writeFileSync(target, source, { flag:'wx' })
        else fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
        const actual = fingerprint(target)
        if (actual.sha256 !== item.sha256 || actual.size !== item.size) throw new Error('复制过程中原件发生变化')
        const descriptor = fs.openSync(target, 'r+')
        try { fs.fsyncSync(descriptor) } finally { fs.closeSync(descriptor) }
      }
      fs.renameSync(stage, directory)
    } finally {
      if (fs.existsSync(stage)) {
        for (const item of files) {
          const staged = path.join(stage, String(item.index))
          if (fs.existsSync(staged)) fs.unlinkSync(staged)
        }
        fs.rmdirSync(stage)
      }
    }
  }

  validateManifest(id, version, data) {
    if (!sourceId.test(id ?? '') || !sourceVersion.test(version ?? '') || data.id !== id || data.version !== version ||
        !named(data.title) || !Array.isArray(data.files) || !data.files.every((item, index) =>
          item.index === index && named(item.name) && Number.isSafeInteger(item.size) && item.size >= 0 &&
          /^[a-f0-9]{64}$/.test(item.sha256))) throw new Error('星云原件登记无效')
    return data
  }

  #databaseManifest(id, version, row) {
    if (!row) throw new Error('找不到该资料原件')
    const files = this.db.prepare('SELECT file_index AS "index", name, size, sha256 FROM source_files ' +
      'WHERE archive_id = ? AND version = ? ORDER BY file_index').all(id, version).map(file => ({ ...file }))
    return this.validateManifest(id, version, { id, version, title:row.title, files,
      ...(row.scope_json ? { scope:JSON.parse(row.scope_json) } : {}),
      ...(row.provenance_json ? { legacy:JSON.parse(row.provenance_json) } : {}), saved_at:row.saved_at })
  }

  read(id, version) {
    if (this.db) return this.#databaseManifest(id,version,this.databaseRow(id,version))
    const directory = this.directory(id, version)
    dirStat(directory)
    const file = path.join(directory, 'manifest.json')
    fileStat(file)
    return this.validateManifest(id, version, JSON.parse(fs.readFileSync(file, 'utf8')))
  }

  #archiveKey(key) {
    const members = typeof key === 'string' ? key.split(':') : []
    if (members.length !== 3 || !key.startsWith(prefix)) throw new Error('找不到该资料原件')
    return members.slice(1)
  }

  manifest(key) {
    return this.read(...this.#archiveKey(key))
  }

  file(key, index) {
    const entry = this.manifest(key)
    if (!/^(0|[1-9][0-9]{0,2})$/.test(index ?? '') || !entry.files[Number(index)]) {
      throw new Error('找不到该原件文件')
    }
    return this.#storedFile(entry,entry.files[Number(index)])
  }

  verify(key) {
    const manifest = this.manifest(key)
    if (manifest.files.length) dirStat(this.directory(manifest.id,manifest.version))
    for (const item of manifest.files) {
      const {size,sha256} = fingerprint(this.#storedFile(manifest,item).path)
      if (size !== item.size || sha256 !== item.sha256) throw new Error('归档原件校验失败')
    }
    return manifest
  }

  #storedFile(entry, item) {
    const file = path.join(this.directory(entry.id, entry.version), String(item.index))
    if (fileStat(file).size !== item.size) throw new Error('星云原件文件大小异常')
    return { ...item, path:file }
  }

  summaryRevisions(id,archiveVersion,version) {
    const columns = version === undefined ? 'version,kind,changed_at' : 'version,kind,changed_at,body'
    const filter = version === undefined ? '' : ' AND version=?'
    const rows = this.db.prepare('SELECT '+columns+' FROM chat_summary_revisions WHERE archive_id=? AND archive_version=?'+
      filter+' ORDER BY version DESC').all(id,archiveVersion,...(version === undefined ? [] : [version]))
    if (rows.length) return rows
    if (version !== undefined && version !== 1) return []
    const archive = this.databaseRow(id,archiveVersion)
    return archive?.chat_summary == null ? [] : [{version:1,kind:'baseline',changed_at:null,
      ...(version === undefined ? {} : {body:archive.chat_summary})}]
  }

  setChatSummary(key, text, notify=true) {
    if (!validSummary(text)) throw new Error('请提供有效的聊天总结')
    const { id, version } = this.manifest(key)
    if (this.db) {
      const change = this.db.prepare('UPDATE source_archives SET chat_summary = ?, updated_at = ? WHERE id = ? AND version = ? AND chat_summary IS NOT ?')
        .run(text, new Date().toISOString(), id, version, text)
      if (notify && change.changes) archiveChanged(this.db,prefix + id + ':' + version)
      return { id, version, source_kind:'chat_summary' }
    }
    const file = path.join(this.directory(id, version), summaryFile)
    const temporary = file + '.' + randomUUID()
    try {
      fs.writeFileSync(temporary, text, { flag:'wx' })
      fs.renameSync(temporary, file)
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    }
    return { id, version, source_kind:'chat_summary' }
  }

  entry(data, hasSummary, updatedAt) {
    const personalKnowledge = !data.id.startsWith('D') && data.legacy?.kind === 'published_wiki' && !data.scope
    const owner_level = data.scope?.project_id ? 'project' : data.scope?.workspace_id ? 'workspace' : 'personal'
    return {
      id:prefix + data.id + ':' + data.version, title:data.title,
      level:personalKnowledge ? 'personal_knowledge' : 'source',
      ...(this.db ? { owner_level, entry_type:personalKnowledge || hasSummary ? 'memory' : 'source' } : {}),
      workspace:data.scope?.workspace_name, workspace_id:data.scope?.workspace_id, project_id:data.scope?.project_id, context_id:data.scope?.context_id,
      confirmed_at:data.saved_at?.slice(0, 10), source_id:data.id, version:data.version,
      ...(data.legacy ? { source_kind:data.legacy.kind, source_status:data.legacy.status,
        origin:data.legacy.origin, reference_ids:data.legacy.references } : {}),
      ...(hasSummary ? { source_kind:'chat_summary' } : {}),
      ...(updatedAt ? { updated_at:updatedAt } : {}),
    }
  }

  entries() {
    if (this.db) {
      return this.db.prepare('SELECT id, version, title, saved_at, updated_at, scope_json, provenance_json, ' +
        'chat_summary IS NOT NULL AS has_summary FROM source_archives ORDER BY id, version').all().map(row => this.entry({
        ...row, scope:row.scope_json ? JSON.parse(row.scope_json) : undefined,
        legacy:row.provenance_json ? JSON.parse(row.provenance_json) : undefined,
      }, Boolean(row.has_summary), row.updated_at))
    }
    if (!fs.existsSync(this.root)) return []
    dirStat(this.root)
    const entries = []
    for (const source of fs.readdirSync(this.root, { withFileTypes:true })) {
      if (!source.isDirectory() || !sourceId.test(source.name)) continue
      for (const version of fs.readdirSync(path.join(this.root, source.name), { withFileTypes:true })) {
        if (!version.isDirectory() || !sourceVersion.test(version.name)) continue
        const data = this.read(source.name, version.name)
        entries.push(this.entry(data, fs.existsSync(path.join(this.root, source.name, version.name, summaryFile))))
      }
    }
    return entries
  }

  recall(query, topK, level, visible = () => true, options = recallExperiment(), readDocument = this.documentReader()) {
    const plan = planRecall(query,options)
    const pages = this.entries().filter(entry => (!level || entry.level === level) && visible(entry) &&
      (plan.intent !== 'method' || ['chat_summary','published_wiki'].includes(entry.source_kind)) &&
      (plan.intent !== 'source' || entry.source_kind !== 'published_wiki')).map(entry => ({
      ...entry, path:entry.id, concept_key:entry.source_id, aliases:[], scope:'',
      ...(plan.intent === 'source' && !plan.refs.length ? {
        file_names:this.manifest(entry.id).files.map(file => path.posix.basename(file.name.replace(/\\/g, '/')))
      } : {}),
      definition:plan.intent !== 'source' && ['chat_summary','published_wiki'].includes(entry.source_kind)
        ? readDocument(entry.id).text : ''
    }))
    const archiveMode = plan.intent === 'method' ? 'method' : plan.intent === 'source' ?
      (plan.refs.length ? 'source-reference' : 'source-filename') : 'text'
    const cacheKey = JSON.stringify(['archive',level,archiveMode])
    const lexical = searchLexical(this.lexicalCache.index(cacheKey,pages),plan,new Set(pages),options)
    const ranked = lexical.analysis ? lexical.hits.sort((a,b)=>b.quality-a.quality || (b.order_score ?? b.score)-(a.order_score ?? a.score) ||
      a.page.path.localeCompare(b.page.path)) : lexical.hits
    if(plan.understanding && options.service){
      if(!options.known_at&&!options.as_of)addDescriptorHits(options.service,{},plan,pages,ranked)
      if(options.rerank!==false){
        const describe=descriptorReader(options.service,undefined,options.known_at||options.as_of)
        for(const hit of ranked)rankKnowledge(hit,plan,{...options,describe},options.explicitRecent)
        ranked.sort((a,b)=>Number(!!b.exact)-Number(!!a.exact)||b.order_score-a.order_score)
      }
    }
    const hits = ranked.slice(0,topK)
      .map(({ page, quality, score, reason, ranking, order_score },position) => {
        const { definition, file_names, path:ignored, ...item } = page
        return { ...item, excerpt:recallExcerpt(definition,query), match_quality:quality, score:ranking?order_score:score, ...(ranking?{ranking}:{}),reason, ...(options.bm25f ? { lexical_position:position } : {}) }
      })
    return { hits, query_analysis:lexical.analysis,
      ...(lexical.retry_paths?.length ? { retry_ids:lexical.retry_paths,retry_existing_ids:lexical.retry_existing_paths } : {}), recall:{ lexical:hits.map(({ id, reason }) => ({ id, reason })), time:[], graph:[], profile:[] } }
  }

  deliveryDocument(scope, taskId, kind) {
    if (!scope || !taskId) return {}
    const id = deliverySourceId(scope, taskId, kind)
    const directory = path.join(this.root, id)
    let versions = ['v001']
    if (scope.project_id && scope.context_id == null && !kind && taskId.startsWith('project-import-')) {
      // A confirmed project import can publish another attachment without changing its memory text.
      if (this.db) {
        versions = this.db.prepare('SELECT version FROM source_archives WHERE id = ?').all(id).map(row => row.version)
      } else if (fs.existsSync(directory)) {
        dirStat(directory)
        versions = fs.readdirSync(directory,{ withFileTypes:true })
          .filter(entry => entry.isDirectory() && sourceVersion.test(entry.name)).map(entry => entry.name)
      }
      versions.sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)) || b.localeCompare(a))
    }
    for (const version of versions) {
      const exists = this.db ? this.databaseRow(id, version) : fs.existsSync(path.join(directory, version))
      if (!exists) continue
      const key = prefix + id + ':' + version
      const manifest = this.manifest(key)
      if (manifest.scope?.workspace_id && ['workspace_id','project_id','context_id'].every(
        field=>(manifest.scope[field] ?? null)===(scope[field] ?? null)
      )) return { archive_id:key, files:manifest.files }
    }
    return {}
  }

  recallReferences(entry, readDocument = key=>this.document(key)) {
    // 归档版本不可变，聊天总结可修订，每次都从当前正文提取引用。
    if (!this.db || !entry.updated_at || entry.source_kind === 'chat_summary') {
      return [...references(readDocument(entry.id).text)]
    }
    const key = JSON.stringify([entry.id,entry.updated_at])
    const cached = this.#referenceCache.get(key)
    if (cached) return cached.targets

    const targets = [...references(readDocument(entry.id).text)]
    const bytes = Buffer.byteLength(JSON.stringify([key,targets]))
    const budget = 64 * 1024
    if (bytes > budget) return targets
    while (this.#referenceCache.size >= 512 || this.#referenceBytes + bytes > budget) {
      const oldest = this.#referenceCache.keys().next().value
      this.#referenceBytes -= this.#referenceCache.get(oldest).bytes
      this.#referenceCache.delete(oldest)
    }
    this.#referenceCache.set(key,{targets,bytes})
    this.#referenceBytes += bytes
    return targets
  }

  documentReader() {
    const documents = new Map()
    return key=>{
      if (!documents.has(key)) documents.set(key,this.document(key))
      return documents.get(key)
    }
  }

  document(key) {
    const [id,version] = this.#archiveKey(key)
    const row = this.db ? this.databaseRow(id,version) : undefined
    const data = this.db ? this.#databaseManifest(id,version,row) : this.read(id,version)
    const readable = data.files.filter(item => /\.(md|txt)$/i.test(item.name) && item.size <= 512 * 1024)
    const primary = readable.find(item => item.name === data.legacy?.reading_name) ?? readable[0]
    const base = { confirmation_ref:data.id + ' · ' + data.version, files:data.files,
      ...(data.legacy ? { source_kind:data.legacy.kind, source_status:data.legacy.status, origin:data.legacy.origin,
        reference_links:data.legacy.links } : {}) }
    if (this.db) {
      const { chat_summary, body, body_format } = row
      if (chat_summary !== null) return { ...base, text:chat_summary, format:'markdown', source_kind:'chat_summary' }
      if (body !== null) return { ...base, text:body, format:body_format, primary_name:primary?.name }
    } else {
      const summary = path.join(this.directory(data.id, data.version), summaryFile)
      if (fs.existsSync(summary)) {
        if (fileStat(summary).size > 64 * 1024) throw new Error('聊天总结过大')
        return { ...base, text:fs.readFileSync(summary, 'utf8'), format:'markdown', source_kind:'chat_summary' }
      }
    }
    const text = primary ? fs.readFileSync(this.#storedFile(data,primary).path, 'utf8')
      : '已保存原件。可从下方文件清单打开或下载。'
    if (chatTranscript(text)) return { ...base, text:'聊天已归档，等待整理总结。', format:'text', source_kind:'chat_summary' }
    const format = primary && /\.md$/i.test(primary.name) ? 'markdown' : 'text'
    const preview = data.legacy?.kind === 'published_wiki'
      ? text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trimStart() : text
    return { ...base, text:preview, format, primary_name:primary?.name }
  }
}
