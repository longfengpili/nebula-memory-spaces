import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { memoryDataRoot } from './storage-paths.mjs'

const days = 90 * 24 * 60 * 60 * 1000
const maximum = 1000
const recordId = /^\d{13}-[a-f0-9-]{36}$/
export const searchClients = ['web', 'data-agent', 'mcp', 'cli', 'api']
export const searchArms = ['lexical', 'time', 'graph', 'profile']
const clip = (value, n) => typeof value === 'string' ? value.slice(0, n) : undefined
const missing = error => error.code === 'ENOENT'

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
        .map(file => file.name.slice(0, -5)).sort().reverse()
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  prune(now = Date.now()) {
    const files = this.files()
    const keep = files.slice(0, maximum).filter(id => Number(id.slice(0, 13)) >= now - days)
    for (const id of files.slice(keep.length)) this.remove(id)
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

  get(id) {
    try {
      const file = this.file(id)
      if (Number(id.slice(0, 13)) < Date.now() - days || !fs.lstatSync(file).isFile()) return null
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  record({ query, client, operation, scope, options, hits, recall, analysis, conflicts = [], unavailable = [] }) {
    if (typeof query !== 'string' || !query.trim()) return
    const now = Date.now()
    const id = String(now).padStart(13, '0') + '-' + randomUUID()
    const detail = hit => ({
      id:clip(hit.id, 1000), title:clip(hit.title, 500), level:clip(hit.level, 50),
      path:clip(hit.path, 1000), project_id:clip(hit.project_id, 50), context_id:clip(hit.context_id, 50),
      reason:clip(hit.reason, 500)
    })
    const row = {
      id, at:new Date(now).toISOString(), query:query.slice(0, 2000), ...(query.length > 2000 ? {query_truncated:true} : {}),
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
    const file = this.file(id)
    const staged = file + '.tmp'
    try {
      fs.mkdirSync(this.root, { recursive:true })
      fs.writeFileSync(staged, JSON.stringify(row), { flag:'wx' })
      try { fs.renameSync(staged, file) }
      finally { if (fs.existsSync(staged)) fs.unlinkSync(staged) }
      this.prune(now)
    } catch (error) { process.stderr.write('检索历史保存失败：' + (error.code ?? error.message) + '\n') }
    return row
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
    for (const id of this.prune()) {
      const row = this.get(id)
      if (!row) continue
      const { scope } = row
      if (scope.workspace_id) workspaces.set(scope.workspace_id, scope.workspace ?? scope.workspace_id)
      if (scope.project_id) projects.set(scope.project_id, scope.project ?? scope.project_id)
      const stamp = Number(id.slice(0, 13))
      if (stamp < from || stamp >= to || (keyword && !row.query.toLocaleLowerCase().includes(keyword)) ||
          (filters.client && row.client !== filters.client) ||
          (filters.workspace_id && scope.workspace_id !== filters.workspace_id) ||
          (filters.project_id && scope.project_id !== filters.project_id)) continue
      const { recall, hits, conflicts, unavailable, ...summary } = row
      if (total >= (page - 1) * pageSize && items.length < pageSize) items.push(summary)
      total++
    }
    const choices = map => [...map].map(([id, name]) => ({ id, name }))
    return { page, pageSize, total, items, workspaces:choices(workspaces), projects:choices(projects) }
  }
}
