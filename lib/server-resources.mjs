import fs from 'node:fs'
import { memoryDataRoot } from './storage-paths.mjs'
import { MemoryDatabase, memoryDatabaseFile } from './memory-database.mjs'
import { activateSqliteProjectMemory } from './project-memory-http.mjs'

export function prepareServerResources(overrides) {
  const root = memoryDataRoot()
  let history, relationMaintenance, memoryBackup, memoryRestore, inspectionModel
  if (fs.existsSync(memoryDatabaseFile(root)) || (!overrides.dataDir && !process.env.MEMORY_NEBULA_DATA_DIR)) {
    MemoryDatabase.prepare(root).close()
    const projectMemory = activateSqliteProjectMemory()
    history = projectMemory.searchHistory
    relationMaintenance = projectMemory.database?.relationMaintenance
    memoryBackup = projectMemory.backup
    memoryRestore = projectMemory.restore
    inspectionModel = projectMemory.inspectionModel
  }
  return { root, history, relationMaintenance, memoryBackup, memoryRestore, inspectionModel }
}
