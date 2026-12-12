import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SourceArchive } from '../lib/storage/source-archive.mjs'
import { readLegacyMemory } from './lib/read-legacy-nebula.mjs'
import { importLegacyRecords } from './lib/import-legacy-records.mjs'

const { values } = parseArgs({ options:{
  source:{ type:'string' },
  destination:{ type:'string' },
  'legacy-root':{ type:'string' }
} })
if (!values.source || !values.destination) {
  throw new Error('用法：node scripts/migrate-memory-sqlite.mjs --source <旧快照> --destination <不存在的新目录>')
}
const source = fs.realpathSync(values.source)
const destination = path.resolve(values.destination)
const parent = fs.realpathSync(path.dirname(destination))
const target = path.join(parent,path.basename(destination))
const relative = path.relative(source,target)
if (!relative || (!relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
  throw new Error('迁移目标须在旧数据目录之外')
}
if (fs.existsSync(target)) throw new Error('迁移目标须为新目录')
const inventory = readLegacyMemory(source,{ legacyRoot:values['legacy-root'] ?? source })
const unmapped = inventory.unclassifiedProfileRecords + inventory.retiredLibraries.reduce((total,row)=>total+row.unmapped,0)
if (unmapped) throw new Error('旧库有 '+unmapped+' 条独立内容尚未分类，须先核对归属')
fs.mkdirSync(target,{ mode:0o700 })
const database = MemoryDatabase.open(target,{ migration:true })
try {
  const archive = new SourceArchive(target,database.db)
  const result = database.transaction(()=>{
    const imported = importLegacyRecords(database,inventory)
    let files = 0
    let bytes = 0
    for (const { manifest, files:originals, summary } of inventory.sources) {
      archive.importLegacy(manifest,originals.map(file=>file.path),summary ?? undefined)
      files += originals.length
      for (const file of originals) bytes += file.size
    }
    const entryCount = database.db.prepare('SELECT count(*) AS n FROM catalog_entries').get().n
    const sourceCount = archive.entries().length
    if (sourceCount !== inventory.sources.length ||
        database.db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        database.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('迁移对账或 SQLite 完整性检查未通过')
    const expected = inventory.records.reduce((total, row)=>total +
      (row.path.startsWith('business-memory/') ? row.value.items.length : Number(row.path.startsWith('native-personal/'))),0)
    if (entryCount !== expected+imported.profiles) throw new Error('记忆迁移条数不一致')
    database.deleteRecord('migration','','pending')
    database.writeRecord('migration','','completed',{ version:1, migrated_at:new Date().toISOString() },false)
    return { ...imported, entryCount, sourceCount, files, bytes,
      skippedRetired:inventory.retiredLibraries.reduce((total,row)=>total+row.activeNodes,0) }
  })
  console.log(JSON.stringify(result,null,2))
} finally {
  database.close()
}
