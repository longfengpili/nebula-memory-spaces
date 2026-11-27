import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { buildLexicalIndex } from './project-lexical.mjs'

const sourceId = /^(?:S[0-9]{6}|D[0-9a-f]{32})$/
const sourceVersion = /^v[0-9]{3,6}$/
const prefix = 'source-archive:'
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

export function deliverySourceId({ workspace_id, project_id, context_id }, taskId) {
  return 'D' + createHash('sha256').update(JSON.stringify([workspace_id, project_id, context_id, taskId]))
    .digest('hex').slice(0, 32)
}

export class SourceArchive {
  constructor(root) {
    this.root = path.join(root, 'source-archive')
  }

  directory(id, version, create = false) {
    if (!sourceId.test(id ?? '') || !sourceVersion.test(version ?? '')) throw new Error('资料来源编号或版本无效')
    const parent = path.join(this.root, id)
    if (create) fs.mkdirSync(this.root, { recursive:true })
    dirStat(this.root)
    if (create && !fs.existsSync(parent)) fs.mkdirSync(parent, { recursive:true })
    dirStat(parent)
    return path.join(parent, version)
  }

  save({ id, version, title, files, scope }) {
    if (!named(title) || title.length > 300 || !Array.isArray(files) || !files.length || files.length > 500) {
      throw new Error('原件归档标题或文件清单无效')
    }
    const names = new Set()
    const list = files.map(({ source, name }, index) => {
      if (!path.isAbsolute(source) || !named(name) || name.length > 800 || names.has(name.toLowerCase())) {
        throw new Error('原件路径或名称无效或重复')
      }
      fileStat(source)
      const actual = fs.realpathSync(source)
      const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value
      if (normalize(actual) !== normalize(path.resolve(source))) throw new Error('原件路径不能重定向')
      names.add(name.toLowerCase())
      return { index, name, ...fingerprint(source) }
    })
    const directory = this.directory(id, version, true)
    const entry = { id, version, title, files:list, ...(scope ? { scope } : {}) }
    const existing = () => {
      const manifest = this.read(id, version)
      const { saved_at: _saved, ...registered } = manifest
      if (!isDeepStrictEqual(registered, entry)) throw new Error('星云已登记该来源版本，原件内容不同')
      for (const item of list) {
        const file = this.file(prefix + id + ':' + version, String(item.index))
        if (fingerprint(file.path).sha256 !== item.sha256) throw new Error('星云原件校验失败')
      }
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
      try { fs.renameSync(stage, directory) } catch (error) {
        if (fs.existsSync(directory)) return existing()
        throw error
      }
      return manifest
    } finally {
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive:true, force:true })
    }
  }

  read(id, version) {
    const directory = this.directory(id, version)
    dirStat(directory)
    const file = path.join(directory, 'manifest.json')
    fileStat(file)
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data.id !== id || data.version !== version || !named(data.title) || !Array.isArray(data.files) ||
        !data.files.every((item, index) => item.index === index && named(item.name) &&
          Number.isSafeInteger(item.size) && item.size >= 0 && /^[a-f0-9]{64}$/.test(item.sha256))) {
      throw new Error('星云原件登记无效')
    }
    return data
  }

  manifest(key) {
    const members = typeof key === 'string' ? key.split(':') : []
    if (members.length !== 3 || !key.startsWith(prefix)) throw new Error('找不到该资料原件')
    return this.read(members[1], members[2])
  }

  file(key, index) {
    const entry = this.manifest(key)
    if (!/^(0|[1-9][0-9]{0,2})$/.test(index ?? '') || !entry.files[Number(index)]) {
      throw new Error('找不到该原件文件')
    }
    const item = entry.files[Number(index)]
    const file = path.join(this.directory(entry.id, entry.version), String(item.index))
    if (fileStat(file).size !== item.size) throw new Error('星云原件文件大小异常')
    return { ...item, path:file }
  }

  entries() {
    if (!fs.existsSync(this.root)) return []
    dirStat(this.root)
    const entries = []
    for (const source of fs.readdirSync(this.root, { withFileTypes:true })) {
      if (!source.isDirectory() || !sourceId.test(source.name)) continue
      for (const version of fs.readdirSync(path.join(this.root, source.name), { withFileTypes:true })) {
        if (!version.isDirectory() || !sourceVersion.test(version.name)) continue
        const data = this.read(source.name, version.name)
        entries.push({
          id:prefix + source.name + ':' + version.name, title:data.title, level:'source',
          workspace:data.scope?.workspace_name, workspace_id:data.scope?.workspace_id, project_id:data.scope?.project_id,
          confirmed_at:data.saved_at?.slice(0, 10), source_id:source.name, version:version.name
        })
      }
    }
    return entries
  }

  recall(query, topK) {
    const pages = this.entries().map(entry => ({
      ...entry, path:entry.id, concept_key:entry.source_id, aliases:[], scope:'原始资料',
      definition:entry.title
    }))
    const hits = buildLexicalIndex(pages).search(query, new Set(pages)).slice(0, topK)
      .map(({ page, score }) => ({ ...page, path:undefined, score, reason:'资料标题或来源编号匹配' }))
    return { hits, recall:{ lexical:hits.map(({ id, reason }) => ({ id, reason })), time:[], graph:[], profile:[] } }
  }

  deliveryDocument(scope, taskId) {
    if (!scope || !taskId || !fs.existsSync(this.root)) return {}
    const id = deliverySourceId(scope, taskId)
    const key = prefix + id + ':v001'
    if (!fs.existsSync(path.join(this.root, id, 'v001'))) return {}
    return { archive_id:key, files:this.manifest(key).files }
  }

  document(key) {
    const data = this.manifest(key)
    const primary = data.files.find(item => /\.(md|txt)$/i.test(item.name) && item.size <= 512 * 1024)
    const text = primary ? fs.readFileSync(this.file(key, String(primary.index)).path, 'utf8')
      : '已保存原件。可从下方文件清单打开或下载。'
    const format = primary && /\.md$/i.test(primary.name) ? 'markdown' : 'text'
    return { text, format, primary_name:primary?.name, confirmation_ref:data.id + ' · ' + data.version, files:data.files }
  }
}
