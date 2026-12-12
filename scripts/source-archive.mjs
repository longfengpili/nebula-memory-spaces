import path from 'node:path'
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { MemoryDatabase, memoryDatabaseFile } from '../lib/memory-database.mjs'
import { memoryDataRoot } from '../lib/storage-paths.mjs'
import { SourceArchive } from '../lib/storage/source-archive.mjs'

const legacyPaths = ['ordinary', 'source-archive', 'business-memory', 'native-personal', 'metadata',
  'workspaces', 'workspace-search-activity', 'search-history', 'memory-relations.json',
  'settings', 'attachments', 'bindings', 'names']

try {
  const { values } = parseArgs({ options:{
    'source-id':{ type:'string' }, version:{ type:'string' }, title:{ type:'string' },
    file:{ type:'string', multiple:true }, 'chat-summary':{ type:'string' }
  } })
  const files = (values.file ?? []).map(source => ({ source, name:path.basename(source) }))
  const id = values['source-id']
  const version = values.version
  const chatSummary = values['chat-summary'] === undefined ? undefined : fs.readFileSync(values['chat-summary'], 'utf8')
  if (!id || !version || (files.length ? !values.title : chatSummary === undefined)) {
    throw new Error('须指定来源编号、版本，以及标题和原件或聊天总结')
  }
  const root = memoryDataRoot()
  if (!fs.existsSync(memoryDatabaseFile(root)) && legacyPaths.some(item => fs.existsSync(path.join(root, item)))) {
    throw new Error('发现尚未迁移的星域数据，请先运行 scripts/migrate-memory-sqlite.mjs --source <旧目录> --destination <不存在的新目录>')
  }
  const database = MemoryDatabase.open(root)
  try {
    const archive = new SourceArchive(root, database.db)
    const result = !files.length
      ? archive.setChatSummary('source-archive:' + id + ':' + version, chatSummary)
      : archive.save({ id, version, title:values.title, files, chatSummary })
    console.log(JSON.stringify(result))
  } finally {
    database.close()
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
