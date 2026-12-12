import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { NebulaMemory } from '../../memory/index.mjs'
import { createMemoryBehaviorReader } from '../engines/memory-behavior-reader.mjs'
import { buildLexicalIndex } from '../recall/project-lexical.mjs'
import { isPersonalProfileDirectory, legacyWebMemoryDirectory, memoryDataRoot } from '../storage-paths.mjs'

export function ordinaryNodePrefix(dir, root = memoryDataRoot()) {
  // 地点已迁移，画像继续使用旧逻辑库 ID，以保留关联和详情链接。
  const logicalDir = isPersonalProfileDirectory(dir, root) ? legacyWebMemoryDirectory(root) : dir
  return 'ordinary:' + createHash('sha256').update(logicalDir).digest('hex') + ':'
}

function directories(root) {
  try {
    const children = fs.readdirSync(root, { withFileTypes: true })
    return children.filter(entry => entry.isDirectory() && /^[A-Za-z0-9_-]{1,64}$/.test(entry.name))
      .map(entry => path.join(root, entry.name))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function snapshotFile(dir, name) {
  const file = path.join(dir, name)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw new Error('普通记忆文件不能重定向')
  return stat ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : null
}

export class OrdinaryDiagram {
  constructor(spacesRoot) {
    this.spacesRoot = spacesRoot
    this.cache = new Map()
    this.recallCache = new Map()
    this.getMemoryBehavior = createMemoryBehaviorReader(this.spacesRoot)
  }

  roots({ dataDir, mcpDirs = [], workspaces, includePrimary = false }) {
    const roots = new Map()
    const addRoot = (folder, label, includeRoot) => {
      if (!folder || !fs.existsSync(folder)) return
      const real = fs.realpathSync(folder)
      if (!fs.statSync(real).isDirectory()) return
      if (path.relative(legacyWebMemoryDirectory(this.spacesRoot), real) === '') return
      if (includeRoot) roots.set(real, label)
      if (isPersonalProfileDirectory(real, this.spacesRoot)) return
      const namespaceRoot = path.join(real, '__ns__')
      if (!fs.lstatSync(namespaceRoot, { throwIfNoEntry: false })?.isDirectory()) return
      for (const namespace of directories(namespaceRoot)) {
        roots.set(namespace, label + ' / ' + path.basename(namespace))
      }
    }
    const primaryName = dataDir && isPersonalProfileDirectory(dataDir, this.spacesRoot) ? '个人画像' : '本地记忆库'
    addRoot(dataDir, primaryName, includePrimary)
    const existingDataDir = dataDir && fs.existsSync(dataDir) ? fs.realpathSync(dataDir) : null
    for (const mcpDir of new Set(mcpDirs.filter(Boolean))) {
      if (fs.existsSync(mcpDir) && fs.realpathSync(mcpDir) !== existingDataDir) {
        addRoot(mcpDir, 'MCP 默认空间', true)
      }
    }
    for (const { workspace_id, name } of workspaces) {
      if (['default', 'personal-profile'].includes(workspace_id)) continue
      const root = path.join(this.spacesRoot, 'ordinary', workspace_id)
      if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue
      addRoot(root, name, true)
    }

    return roots
  }

  recall(config, query, topK, plan) {
    const roots = this.roots({ ...config, includePrimary:true })
    const batches = []
    const unavailable = []
    for (const dir of this.recallCache.keys()) if (!roots.has(dir)) this.recallCache.delete(dir)
    for (const [dir, name] of roots) {
      try {
        const signature = JSON.stringify(['nodes.jsonl', 'edges.jsonl'].map(file => snapshotFile(dir, file)))
        let cached = this.recallCache.get(dir)
        if (cached?.signature !== signature) {
          cached = { signature, recall:NebulaMemory.openRecallSnapshot(dir, this.getMemoryBehavior) }
          this.recallCache.set(dir, cached)
        }
        const prefix = ordinaryNodePrefix(dir, this.spacesRoot)
        const raw = cached.recall(query, plan ? Math.min(20, topK * 3) : topK)
        const pages = raw.map(hit => ({ path:hit.id, title:hit.text.replace(/\s+/g, ' ').slice(0, 64),
          definition:hit.text, aliases:[], original:hit }))
        const ranked = plan ? buildLexicalIndex(pages).search(plan, new Set(pages)).slice(0, topK)
          : pages.map(page => ({ page, score:page.original.score }))
        const hits = ranked.map(({ page, quality, score, reason }) => ({
          id:prefix + page.path, title:page.title, level:'ordinary', workspace:name,
          reason:reason ?? page.original.why, score, ...(quality ? {match_quality:quality} : {}),
          arm:page.original.arm === 'activation' ? 'time' : page.original.arm
        }))
        const recall = Object.fromEntries(['lexical','time','graph','profile'].map(arm =>
          [arm, hits.filter(hit => hit.arm === arm).map(hit => ({ id:hit.id, reason:hit.reason }))]))
        batches.push({ hits, recall })
      } catch {
        unavailable.push(name)
      }
    }
    return { batches, unavailable }
  }

  read({ limit = 6000, maxEdges = 18000, ...config }) {
    const roots = this.roots(config)
    const allNodes = []
    const allEdges = []
    const unavailable = []
    for (const dir of this.cache.keys()) if (!roots.has(dir)) this.cache.delete(dir)
    for (const [dir, name] of roots) {
      try {
        const signature = JSON.stringify(['nodes.jsonl', 'edges.jsonl'].map(file => snapshotFile(dir, file)))
        let cached = this.cache.get(dir)
        if (cached?.signature !== signature) {
          const raw = NebulaMemory.readGraphSnapshot(dir)
          const prefix = ordinaryNodePrefix(dir, this.spacesRoot)
          cached = {
            signature,
            nodes: raw.nodes.map(node => ({
              id: prefix + node.id, text: node.text, fact_type: node.kind, ts: node.ts, w: 1, workspaceName: name,
              ...(node.archived ? { archived:true } : {})
            })),
            edges: raw.edges.map(edge => [prefix + edge.a, prefix + edge.b, edge.w])
          }
          this.cache.set(dir, cached)
        }
        for (const node of cached.nodes) allNodes.push(node)
        for (const edge of cached.edges) allEdges.push(edge)
      } catch {
        unavailable.push(name)
      }
    }
    let nodes = allNodes
    if (allNodes.length > limit) {
      allNodes.sort((a, b) => a.ts - b.ts)
      nodes = Array.from({ length: limit }, (_, i) => allNodes[Math.floor(i * allNodes.length / limit)])
    }
    const ids = new Set(nodes.map(node => node.id))
    const edges = allEdges.filter(([a, b]) => ids.has(a) && ids.has(b)).slice(0, maxEdges)
    return { nodes, edges, unavailable }
  }
}
