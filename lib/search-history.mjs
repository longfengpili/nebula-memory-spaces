import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { memoryDataRoot } from './storage-paths.mjs'

export const fallbackRecallQueries = [
  '最近在做什么',
  '这个项目有哪些坑',
  '我叫什么',
  '我的偏好是什么',
  '今天有哪些进展',
]

const days = 90 * 24 * 60 * 60 * 1000
const maximum = 1000
const recordId = /^(?:\d{13}-[a-f0-9-]{36}|query-[a-f0-9]{64})$/
export const searchClients = ['web', 'data-agent', 'mcp', 'cli', 'api']
export const searchArms = ['lexical', 'time', 'graph', 'profile']
const clip = (value, n) => typeof value === 'string' ? value.slice(0, n) : undefined
const missing = error => error.code === 'ENOENT'
const renameRetry = new Int32Array(new SharedArrayBuffer(4))
const searchTime = row => Date.parse(row.at) || Number(row.id.slice(0, 13)) || 0
const newestFirst = (a, b) => searchTime(b) - searchTime(a) ||
  (b.sequence ?? 0) - (a.sequence ?? 0) || b.id.localeCompare(a.id)

function replaceHistoryFile(staged, file) {
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(staged, file) }
    catch (error) {
      // Windows 上其他进程短暂打开目标文件时，原子替换可能失败。
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 4) throw error
      Atomics.wait(renameRetry, 0, 0, 5 * (attempt + 1))
    }
  }
}

function queryId({ query, operation, scope, options }) {
  // 使用实际检索范围的标识。空间或项目改名不改变检索条件。
  const { kind, workspace_id, project_id, context_id, namespace, library_key } = scope
  const filters = Object.keys(options ?? {}).sort().map(key => [key, options[key]])
    .filter(([, value]) => value !== undefined)
  const key = JSON.stringify([query.trim(), operation, kind, workspace_id, project_id, context_id, namespace, library_key, filters])
  return 'query-' + createHash('sha256').update(key).digest('hex')
}

export function businessSearchSnapshot(result, scope) {
  const stable = hit => hit.id ?? 'business:' + JSON.stringify([hit.level === 'personal' ? 'personal' : scope.workspace_id, hit.path])
  const named = new Map([...(result.hits ?? []), ...(result.profile?.items ?? [])].map(hit => [hit.path, hit]))
  const describe = hit => ({
    id:stable(hit), title:hit.title ?? named.get(hit.path)?.title ?? hit.path, level:hit.level ?? named.get(hit.path)?.level,
    path:hit.path, project_id:hit.source_project_id, context_id:hit.source_context_id, reason:hit.reason
  })
  return {
    hits:result.hits.map(describe),
    recall:result.recall && Object.fromEntries(searchArms.map(arm => [arm,
      (result.recall[arm] ?? []).map(hit => ({ ...describe({ ...named.get(hit.path), ...hit }), reason:hit.reason }))])),
    conflicts:(result.conflicts ?? []).map(({ concept_key, variants }) => ({
      concept_key, variants:variants.map(hit => ({ ...describe(hit), versions:hit.versions, scope:hit.scope }))
    }))
  }
}

export function ordinarySearchSnapshot(hits, prefix) {
  return hits.map(hit => ({
    id:hit.id && prefix ? prefix + hit.id : undefined,
    title:hit.title ?? hit.text?.replace(/\s+/g, ' ').slice(0, 64),
    level:'ordinary'
  }))
}

export class SearchHistory {
  constructor(root = memoryDataRoot()) {
    this.root = path.join(root, 'search-history')
  }

  files() {
    try {
      return fs.readdirSync(this.root, { withFileTypes:true }).filter(file =>
        file.isFile() && file.name.endsWith('.json') && recordId.test(file.name.slice(0, -5)))
        .map(file => file.name.slice(0, -5))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  rows() {
    return this.files().map(id => this.read(id)).filter(Boolean).sort(newestFirst)
  }

  prune(now = Date.now(), rows = this.rows()) {
    const keep = rows.slice(0, maximum).filter(row => searchTime(row) >= now - days)
    for (const row of rows.slice(keep.length)) {
      const current = this.read(row.id)
      if (current && newestFirst(current, row) === 0) this.remove(row.id)
    }
    return keep
  }

  file(id) {
    if (typeof id !== 'string' || !recordId.test(id)) throw new Error('检索历史编号无效')
    return path.join(this.root, id + '.json')
  }

  remove(id) {
    try { fs.unlinkSync(this.file(id)); return true }
    catch (error) { if (missing(error)) return false; throw error }
  }

  clear() {
    return this.files().filter(id => this.remove(id)).length
  }

  read(id) {
    try {
      const file = this.file(id)
      if (!fs.lstatSync(file).isFile()) return null
      return { ...JSON.parse(fs.readFileSync(file, 'utf8')), id }
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }

  get(id) {
    const row = this.read(id)
    return row && searchTime(row) >= Date.now() - days ? row : null
  }

  record({ query, client, operation, scope, options, hits, recall, analysis, conflicts = [], unavailable = [] }) {
    if (typeof query !== 'string' || !query.trim()) return
    query = query.trim()
    const detail = hit => ({
      id:clip(hit.id, 1000), title:clip(hit.title, 500), level:clip(hit.level, 50),
      path:clip(hit.path, 1000), project_id:clip(hit.project_id, 50), context_id:clip(hit.context_id, 50),
      reason:clip(hit.reason, 500)
    })
    const row = {
      query:query.slice(0, 2000), ...(query.length > 2000 ? {query_truncated:true} : {}),
      client:searchClients.includes(client) ? client : 'api', operation, scope, options, analysis,
      total:hits.length, status:unavailable.length ? 'partial' : hits.length ? 'hit' : 'miss',
      hits:hits.slice(0, 100).map(detail),
      recall:recall ? Object.fromEntries(searchArms.map(arm => [arm,
        (recall[arm] ?? []).slice(0, 100).map(hit => ({ ...detail(hit), reason:clip(hit.reason, 500) }))])) : undefined,
      conflicts:conflicts.slice(0, 30).map(({ concept_key, variants }) => ({
        concept_key:clip(concept_key, 160),
        variants:variants.slice(0, 50).map(hit => ({ ...detail(hit),
          scope:clip(hit.scope, 400), versions:hit.versions?.slice(0, 20) }))
      })),
      unavailable:unavailable.slice(0, 30).map(value => clip(value, 200))
    }
    try {
      const key = queryId({ query, operation, scope, options })
      const rows = this.rows()
      const now = Date.now()
      const previous = rows.find(item => searchTime(item) >= now - days &&
        (item.id === key || (!item.query_truncated && !item.options?.homepage_sample &&
          item.query && item.scope && queryId(item) === key)))
      // 保留已有编号。新条目使用检索条件的哈希，避免多个进程同时新增重复记录。
      row.id = previous?.id ?? key
      row.at = new Date(now).toISOString()
      const latest = rows[0]
      if (latest && searchTime(latest) === now) row.sequence = (latest.sequence ?? 0) + 1
      const file = this.file(row.id)
      const staged = file + '.' + randomUUID() + '.tmp'
      fs.mkdirSync(this.root, { recursive:true })
      try {
        fs.writeFileSync(staged, JSON.stringify(row), { flag:'wx' })
        replaceHistoryFile(staged, file)
      } finally { if (fs.existsSync(staged)) fs.unlinkSync(staged) }
      this.prune(now, [row, ...rows.filter(item => item.id !== row.id)].sort(newestFirst))
    } catch (error) { process.stderr.write('检索历史保存失败：' + (error.code ?? error.message) + '\n') }
    return row
  }

  recallQueries() {
    const queries = new Set()
    const earliest = Date.now() - days
    for (const row of this.rows().slice(0, maximum)) {
      if (searchTime(row) < earliest) break
      const query = row.query?.trim()
      const total = row.total ?? row.hits?.length ?? 0
      if (!query || row.query_truncated || row.options?.homepage_sample || total <= 0) continue
      queries.add(query)
      if (queries.size === 60) break
    }
    return [...queries]
  }

  list(filters = {}) {
    const from = filters.from ? Date.parse(filters.from) : -Infinity
    const to = filters.to ? Date.parse(filters.to) : Infinity
    if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new Error('请选择有效的检索历史日期范围')
    const keyword = String(filters.query ?? '').trim().toLocaleLowerCase()
    const pageSize = 25
    const page = Math.max(1, Math.min(40, Math.trunc(Number(filters.page) || 1)))
    let total = 0
    const items = []
    const workspaces = new Map()
    const projects = new Map()
    for (const row of this.prune()) {
      const { scope } = row
      if (scope.workspace_id) workspaces.set(scope.workspace_id, scope.workspace ?? scope.workspace_id)
      if (scope.project_id) projects.set(scope.project_id, scope.project ?? scope.project_id)
      const stamp = searchTime(row)
      if (stamp < from || stamp >= to || (keyword && !row.query.toLocaleLowerCase().includes(keyword)) ||
          (filters.client && row.client !== filters.client) ||
          (filters.workspace_id && scope.workspace_id !== filters.workspace_id) ||
          (filters.project_id && scope.project_id !== filters.project_id)) continue
      const { recall, hits, conflicts, unavailable, sequence, ...summary } = row
      if (total >= (page - 1) * pageSize && items.length < pageSize) items.push(summary)
      total++
    }
    const choices = map => [...map].map(([id, name]) => ({ id, name }))
    return { page, pageSize, total, items, workspaces:choices(workspaces), projects:choices(projects) }
  }
}
