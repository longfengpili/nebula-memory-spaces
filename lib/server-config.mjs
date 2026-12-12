import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memoryDatabaseFile } from './memory-database.mjs'
import { memoryDataRoot, memoryRootFingerprint, webMemoryDirectory, isPersonalProfileDirectory } from './storage-paths.mjs'
import { readHindsightSettings, runtimeHome } from './engines/hindsight-settings.mjs'

// 版本号的唯一权威源是 package.json —— 发布工具（release-it）只改这一处，
// 避免再出现「package.json 改了、server.js 常量忘了改」导致的升级回滚（见 1.3.9/1.3.10）。
function readPackageVersion() {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    const v = JSON.parse(raw).version
    if (typeof v === 'string' && v.trim()) return v.trim()
  } catch {
    /* 读不到时退化为 unknown，不阻断服务启动 */
  }
  return 'unknown'
}

export const VERSION = readPackageVersion()
const PREFIX = 'MEMORY_NEBULA_'

// 插件入口与安装器显式设置 DSH_HOME，用于宿主统计。
export const DSH_HOME = process.env.DSH_HOME || ''

export function expandHindsightDirectory(value) {
  const directory = String(value || '').trim()
    .replace(/^~(?=[\\/]|$)/, os.homedir())
    .replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? m)
  return path.isAbsolute(directory) ? path.resolve(directory) : directory
}

export function loadConfig(overrides = {}) {
  const root = memoryDataRoot()
  const sqlite = fs.existsSync(memoryDatabaseFile(root))
  const home = sqlite ? path.join(runtimeHome,'engine',memoryRootFingerprint(root)) : webMemoryDirectory(overrides.dataDir)
  const env = (k) => process.env[`${PREFIX}${k}`]
  const hindsight = readHindsightSettings()
  const connectionUrl = String(hindsight.url || 'http://127.0.0.1:8888').replace(/\/+$/, '')

  const cfg = {
    version: VERSION,
    port: Number(env('PORT') || overrides.port || 8898) || 8898,
    host: '127.0.0.1',
    hostProfile: DSH_HOME ? process.env.DSH_PROFILE || '' : '',
    dataDir: home,
    sqliteMemory:sqlite,
    personalProfileStore: sqlite || isPersonalProfileDirectory(home),
    connectionUrl,
    hindsightUrl: connectionUrl,
    hindsightDir: expandHindsightDirectory(hindsight.directory),
    bank: String(env('BANK') || overrides.bank || '').trim(),
    disableHindsight: env('DISABLE_HINDSIGHT') === '1' || overrides.disableHindsight === true,
    // 旧全功能面板需要饱满星图：每类多拉节点（三类合计）、边上限相应提高。
    // 可用 MEMORY_NEBULA_GRAPH_NODES / MAX_EDGES 覆盖；轻量场景可调小。
    graphNodes: clampInt(env('GRAPH_NODES') || overrides.graphNodes, 6000, 10, 20000),
    maxEdges: clampInt(env('MAX_EDGES') || overrides.maxEdges, 12000, 500, 40000),
    refreshMs: clampInt(env('REFRESH_MS') || overrides.refreshMs, 1500, 700, 10000),
    graphRefreshMs: clampInt(env('GRAPH_REFRESH_MS') || overrides.graphRefreshMs, 60000, 10000, 3600000),
    requestTimeoutMs: clampInt(env('REQUEST_TIMEOUT_MS') || overrides.requestTimeoutMs, 8000, 1000, 60000),
    // Hindsight 召回的独立硬超时：比通用 requestTimeoutMs 更严（默认 3s），
    // 超过 3s 就放弃 Hindsight、纯本地出结果 —— 避免外脑慢时拖住对话首字延迟。
    hindsightRecallTimeoutMs: clampInt(env('HINDSIGHT_RECALL_TIMEOUT_MS') || overrides.hindsightRecallTimeoutMs, 3000, 500, 15000),
    recallTopK: clampInt(overrides.recallTopK, 8, 1, 24),
    budgetChars: clampInt(overrides.budgetChars, 1400, 200, 4000),
    // 写入时清洗正文（剔除思考标签、丢弃纯 JSON 工具输出）。默认开；
    // 设 MEMORY_NEBULA_SANITIZE_CONTENT=0 可关闭，让正文原样存储。
    sanitizeContent: env('SANITIZE_CONTENT') !== '0' && overrides.sanitizeContent !== false,
  }

  // Hindsight 叠加默认开，除非显式禁用
  if (cfg.disableHindsight) cfg.hindsightUrl = ''

  return cfg
}

function clampInt(v, fb, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fb
  return Math.max(lo, Math.min(hi, n))
}
