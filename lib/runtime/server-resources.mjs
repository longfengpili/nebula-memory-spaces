import fs from 'node:fs'
import { legacyMcpHasData, memoryDataRoot } from '../storage-paths.mjs'
import { MemoryDatabase, memoryDatabaseFile } from '../memory-database.mjs'
import { activateSqliteProjectMemory } from '../project-memory-http.mjs'

export function prepareServerResources(overrides) {
  const root = memoryDataRoot()
  const legacyDirectory = overrides.dataDir || process.env.MEMORY_NEBULA_DATA_DIR
  if (!fs.existsSync(memoryDatabaseFile(root)) && legacyDirectory && legacyMcpHasData(legacyDirectory)) {
    throw new Error('发现旧记忆库，请先完成 SQLite 迁移')
  }
  MemoryDatabase.prepare(root).close()
  const memory = activateSqliteProjectMemory()
  return {root, history:memory.searchHistory, relationMaintenance:memory.database.relationMaintenance,
    memoryBackup:memory.backup, memoryRestore:memory.restore, inspectionModel:memory.inspectionModel}
}
