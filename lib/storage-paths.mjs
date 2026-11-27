import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = fileURLToPath(new URL('../.nebula-memory-data', import.meta.url))

export function memoryDataRoot() {
  return path.resolve(process.env.NEBULA_SPACES_DIR || defaultRoot)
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
