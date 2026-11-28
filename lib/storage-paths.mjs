import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
  if (process.env.NEBULA_SPACES_DIR) return path.resolve(process.env.NEBULA_SPACES_DIR)
  const root = path.join(os.homedir(), directoryName)
  if (fs.existsSync(previousRoot) && !containsData(root) && containsData(previousRoot)) {
    throw new Error(
      '发现旧记忆目录：' + previousRoot + '。迁移前请停止星云与 MCP，将完整目录复制到 ' +
      root + ' 后重启，或设置 NEBULA_SPACES_DIR 明确使用旧目录。'
    )
  }
  return root
}

export function defaultMcpDirectory() {
  return path.join(memoryDataRoot(), 'ordinary', 'mcp')
}

export function webMemoryDirectory(override) {
  return path.resolve(override || process.env.MEMORY_NEBULA_DATA_DIR ||
    path.join(memoryDataRoot(), 'ordinary', 'default'))
}

export function mcpMemoryDirectory(override) {
  return path.resolve(override || process.env.NEBULA_DATA_DIR || process.env.MEMORY_NEBULA_DATA_DIR ||
    defaultMcpDirectory())
}
