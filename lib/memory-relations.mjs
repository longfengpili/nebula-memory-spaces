import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const relationTypes = new Set(['reference', 'source', 'same', 'related', 'update', 'difference'])
const generic = /\b(?:report|version|project|memory|funnel|retention|https?|nebula)\b|关卡漏斗|关卡|漏斗|留存|记忆|口径|项目|分析|复盘|报告|版本|数据|原件/gi
const pairKey = (a, b) => JSON.stringify([a, b].sort())

function relationReason(value) {
  if (typeof value !== 'string' || value.length > 1000) {
    throw new Error('关联理由须为不超过 1000 字的文本')
  }
  return value.trim()
}

function tokens(value) {
  const result = new Set()
  const normalized = value.normalize('NFKC').toLowerCase().replace(generic, ' ')
  for (const match of normalized.matchAll(/[\p{Script=Han}]+|[a-z][a-z0-9_-]{4,}/gu)) {
    const term = match[0]
    if (/^[a-z]/.test(term)) result.add(term)
    else for (let i = 1; i < term.length; i++) result.add(term.slice(i - 1, i + 1))
  }
  return result
}

export function references(text) {
  const targets = new Set()
  const prose = text.replace(/^[ \t]*(?:~{3,}|\x60{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:~{3,}|\x60{3,})[ \t]*$/gm, '')
  for (const match of prose.matchAll(/(?<!!)\[[^\]\n]+\]\(\s*<?([^\s<>)]+)>?\s*\)/g)) {
    try {
      const link = new URL(match[1], 'http://localhost')
      if (link.protocol === 'nebula:' && link.hostname === 'source' &&
          /^\/(?:S\d{6}|[DW][a-f0-9]{32})\/v\d{3,6}$/.test(link.pathname)) {
        targets.add('source-archive:' + link.pathname.slice(1).replace('/', ':'))
      }
      if (['http:','https:'].includes(link.protocol) && ['localhost','127.0.0.1','[::1]'].includes(link.hostname) &&
          ['/memories','/projects'].includes(link.pathname) && link.searchParams.get('memory')) {
        targets.add(link.searchParams.get('memory'))
      }
    } catch { /* 仅记录可解析的星云引用 */ }
  }
  return targets
}

function snippet(text, matched) {
  const lower = text.toLowerCase()
  const at = matched.map(word => lower.indexOf(word)).find(index => index >= 0) ?? 0
  const start = Math.max(0, at - 34)
  return (start > 0 ? '…' : '') + text.slice(start, start + 125).replace(/\s+/g, ' ').trim()
}

export function latestSourceAnchors(items, relations) {
  const byId = new Map(items.map(item => [item.id, item]))
  const isSource = item => item.level === 'source' || item.source_kind === 'registered_source'
  const anchors = new Map()
  for (const relation of relations) {
    const from = byId.get(relation.from), to = byId.get(relation.to)
    if (!from || !to || isSource(from) === isSource(to)) continue
    const timestamp = Date.parse(relation.confirmed_at)
    if (!Number.isFinite(timestamp) && !(relation.automatic && ['source', 'reference'].includes(relation.type))) continue
    const time = Number.isFinite(timestamp) ? timestamp : -Infinity
    const [source, anchor] = isSource(from) ? [from, to] : [to, from]
    const current = anchors.get(source.id)
    if (!current || (Number.isFinite(time) && time >= current.time)) anchors.set(source.id, { id:anchor.id, time })
  }
  return Object.fromEntries([...anchors].map(([source, anchor]) => [source, anchor.id]))
}

export class MemoryRelations {
  constructor(root, database) {
    this.database = database
    this.file = path.join(root, 'memory-relations.json')
  }

  stored() {
    if (this.database) return this.database.readRecord('relations','','edges') ?? []
    if (!fs.existsSync(this.file)) return []
    const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    if (data.schema_version !== 1 || !Array.isArray(data.edges) ||
        !data.edges.every(edge => typeof edge.from === 'string' && typeof edge.to === 'string' &&
          edge.from !== edge.to && relationTypes.has(edge.type))) throw new Error('记忆关联登记无效')
    return data.edges
  }

  edges(memories) {
    const byId = new Map(memories.map(item => [item.id, item]))
    const stored = new Map(this.stored().map(edge => [pairKey(edge.from, edge.to), edge]))
    const edges = new Map([...stored].filter(([, edge]) => !edge.automatic && byId.has(edge.from) && byId.has(edge.to)))
    const add = (from, to, type) => {
      const key = pairKey(from, to)
      if (from === to || edges.has(key)) return
      const previous = stored.get(key)
      const reason = previous?.from === from && previous.type === type ? previous.reason : ''
      edges.set(key, { from, to, type, automatic:true, ...(reason ? { reason } : {}) })
    }
    for (const from of memories) {
      if (byId.has(from.archive_id)) add(from.id, from.archive_id, 'source')
      const linked = from.document_references ?? references(from.text ?? '')
      for (const target of new Set([...(from.reference_ids ?? []), ...linked])) {
        const to = byId.get(target)
        if (to && from.workspace_id === to.workspace_id) add(from.id, target, 'reference')
      }
    }
    return [...edges.values()]
  }

  graphRelations(edges) {
    const reasons = new Map(this.stored().filter(edge => edge.automatic && edge.type === 'related')
      .map(edge => [pairKey(edge.from, edge.to), edge.reason]))
    return edges.map(([from, to]) => {
      const reason = reasons.get(pairKey(from, to))
      return { from, to, type:'related', automatic:true, ...(reason ? { reason } : {}) }
    })
  }

  suggestions(memories, id, edges, relatedProjects = []) {
    const source = memories.find(item => item.id === id)
    if (!source) throw new Error('找不到这条记忆')
    const connected = new Set(edges.flatMap(edge => edge.from === id ? [edge.to] : edge.to === id ? [edge.from] : []))
    const text = source.text ?? ''
    const terms = tokens(source.title + '\n' + text)
    const titleTerms = tokens(source.title)
    const matches = []
    for (const item of memories) {
      if (item.id === id || connected.has(item.id)) continue
      const sameSpace = Boolean(source.workspace_id && source.workspace_id === item.workspace_id)
      const priority = source.workspace_id
        ? sameSpace && (item.level === 'company' ? 1 : item.project_id && item.project_id === source.project_id ? 3
          : relatedProjects.includes(item.project_id) ? 2 : 0)
        : (!item.workspace_id || source.level === 'personal' || source.level === 'source' ? 1 : 0)
      if (!priority) continue
      const itemText = item.text ?? ''
      const itemTerms = tokens(item.title + '\n' + itemText)
      const stable = Boolean(sameSpace && source.project_id && source.project_id === item.project_id &&
        source.concept_key && source.concept_key === item.concept_key && source.scope && source.scope === item.scope)
      const shared = [...itemTerms].filter(term => terms.has(term))
      const identifiers = shared.filter(term => /^[a-z]/.test(term))
      const titleShared = shared.filter(term => titleTerms.has(term) && item.title.toLowerCase().includes(term))
      const meaningful = identifiers.length > 0 && shared.length >= 2 || titleShared.length >= 3 && shared.length >= 5
      if (!stable && !meaningful) continue
      const evidence = [...new Set([...identifiers, ...titleShared, ...shared])].slice(0, 6)
      matches.push({ id:item.id, title:item.title, type:stable ? 'same' : 'related',
        reason:stable ? '同项目的概念标识和适用范围一致' : '共同线索：' + evidence.join('、'),
        snippet:snippet(itemText, evidence), priority, score:Number(stable) * 12 + identifiers.length * 3 + titleShared.length })
    }
    return matches.sort((a, b) => b.priority - a.priority || b.score - a.score || a.title.localeCompare(b.title)).slice(0, 5)
      .map(({ priority, score, ...suggestion }) => suggestion)
  }

  confirm(memories, { from, to, type, reason }) {
    const ids = new Set(memories.map(item => item.id))
    if (!ids.has(from) || !ids.has(to) || from === to || !relationTypes.has(type)) {
      throw new Error('请选择两条不同的已入库记忆和有效的关联类型')
    }
    const edges = this.stored()
    const index = edges.findIndex(edge => pairKey(edge.from, edge.to) === pairKey(from, to))
    const previous = edges[index]
    const text = reason === undefined ? previous?.reason : relationReason(reason)
    if (previous && !previous.automatic && previous.from === from && previous.type === type) {
      return this.saveReason(edges, index, previous, text)
    }
    const edge = { from, to, type, confirmed_at:new Date().toISOString(), ...(text ? { reason:text } : {}) }
    if (index < 0) edges.push(edge)
    else edges[index] = edge
    this.write(edges)
    return edge
  }

  annotate(relations, { from, to, reason }) {
    const key = pairKey(from, to)
    const edge = relations.find(entry => pairKey(entry.from, entry.to) === key)
    if (!edge) throw new Error('找不到要编辑的关联')
    const edges = this.stored()
    const index = edges.findIndex(entry => pairKey(entry.from, entry.to) === key)
    return this.saveReason(edges, index, edge, relationReason(reason))
  }

  saveReason(edges, index, edge, reason) {
    if ((edge.reason || '') === (reason || '')) return edge
    const updated = { ...edge }
    if (reason) updated.reason = reason
    else delete updated.reason
    if (index < 0) edges.push(updated)
    else if (edge.automatic && !reason) edges.splice(index, 1)
    else edges[index] = updated
    this.write(edges)
    return updated
  }

  write(edges) {
    if (this.database) return this.database.writeRecord('relations','','edges',edges)
    fs.mkdirSync(path.dirname(this.file), { recursive:true })
    const temporary = this.file + '.' + randomUUID()
    try {
      fs.writeFileSync(temporary, JSON.stringify({ schema_version:1, edges }, null, 2) + '\n', { flag:'wx' })
      fs.renameSync(temporary, this.file)
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    }
  }
}
