import path from 'node:path'
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { memoryDataRoot } from '../lib/storage-paths.mjs'
import { SourceArchive } from '../lib/source-archive.mjs'

try {
  const { values } = parseArgs({ options:{
    'source-id':{ type:'string' }, version:{ type:'string' }, title:{ type:'string' },
    file:{ type:'string', multiple:true }, 'chat-summary':{ type:'string' }
  } })
  const archive = new SourceArchive(memoryDataRoot())
  const files = (values.file ?? []).map(source => ({ source, name:path.basename(source) }))
  const id = values['source-id']
  const version = values.version
  const chatSummary = values['chat-summary'] === undefined ? undefined : fs.readFileSync(values['chat-summary'], 'utf8')
  const result = !files.length && chatSummary !== undefined
    ? archive.setChatSummary('source-archive:' + id + ':' + version, chatSummary)
    : archive.save({ id, version, title:values.title, files, chatSummary })
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
