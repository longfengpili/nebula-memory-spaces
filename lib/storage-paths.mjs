import fs from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { enforceRestoreStartup } from './backup/restore-journal.mjs'

const directoryName = '.nebula-memory-data'
const previousRoot = fileURLToPath(new URL('../' + directoryName, import.meta.url))

function containsData(directory) {
  let entries
  try { entries = fs.readdirSync(directory, { withFileTypes:true }) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
  return entries.some(entry => !entry.name.startsWith('.') &&
    (entry.isFile() || (entry.isDirectory() && containsData(path.join(directory, entry.name)))))
}

export function memoryDataRoot() {
  if (process.env.NEBULA_SPACES_DIR) return enforceRestoreStartup(path.resolve(process.env.NEBULA_SPACES_DIR))
  const root = enforceRestoreStartup(path.join(os.homedir(), directoryName))
  if (fs.existsSync(previousRoot) && !containsData(root) && containsData(previousRoot)) {
    throw new Error(
      '发现旧记忆目录：' + previousRoot + '。迁移前请停止星云与 MCP，将完整目录复制到 ' +
      root + ' 后重启，或设置 NEBULA_SPACES_DIR 明确使用旧目录。'
    )
  }
  return root
}

export function memoryRootFingerprint(root = memoryDataRoot()) {
  const directory = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root)
  return createHash('sha256').update(process.platform === 'win32' ? directory.toLowerCase() : directory).digest('hex')
}

export function defaultMcpDirectory() {
  return path.join(memoryDataRoot(), 'ordinary', 'mcp')
}

// 旧库需要核对的内容包括历史日志和所有命名空间。
export function legacyMcpHasData(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry:false })
  if (!stat) return false
  if (!stat.isDirectory()) return true
  for (const name of ['nodes.jsonl', 'edges.jsonl', 'trace.jsonl']) {
    const file = fs.lstatSync(path.join(dir, name), { throwIfNoEntry:false })
    if (file && (!file.isFile() || file.size > 0)) return true
  }
  const namespaces = path.join(dir, '__ns__')
  const ns = fs.lstatSync(namespaces, { throwIfNoEntry:false })
  return Boolean(ns && (!ns.isDirectory() || fs.readdirSync(namespaces).some(name =>
    legacyMcpHasData(path.join(namespaces, name)))))
}

export function legacyWebMemoryDirectory(root = memoryDataRoot()) {
  return path.join(root, 'ordinary', 'default')
}

export function personalProfileDirectory(root = memoryDataRoot()) {
  return path.join(root, 'ordinary', 'personal-profile')
}

export function isPersonalProfileDirectory(dir, root = memoryDataRoot()) {
  return path.relative(personalProfileDirectory(root), dir) === ''
}

export function webMemoryDirectory(override) {
  const root = memoryDataRoot()
  const dir = path.resolve(override || process.env.MEMORY_NEBULA_DATA_DIR || personalProfileDirectory(root))
  if (path.relative(legacyWebMemoryDirectory(root), dir) === '') {
    throw new Error('网页默认库已停用，请使用个人画像库或明确指定其他记忆库')
  }
  return dir
}

export function assertPersonalProfileReady(dir) {
  if (!isPersonalProfileDirectory(dir)) return
  const hasLedger = folder => (fs.statSync(path.join(folder, 'nodes.jsonl'), { throwIfNoEntry:false })?.size ?? 0) > 0
  if (hasLedger(legacyWebMemoryDirectory()) && !hasLedger(dir)) {
    throw new Error('旧网页默认库还有记忆，请先运行 node scripts/migrate-personal-profile.mjs')
  }
}

export function mcpMemoryDirectory(override) {
  return path.resolve(override || process.env.NEBULA_DATA_DIR || process.env.MEMORY_NEBULA_DATA_DIR ||
    defaultMcpDirectory())
}
