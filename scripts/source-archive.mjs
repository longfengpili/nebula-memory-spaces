import path from 'node:path'
import { parseArgs } from 'node:util'
import { memoryDataRoot } from '../lib/storage-paths.mjs'
import { SourceArchive } from '../lib/source-archive.mjs'

try {
  const { values } = parseArgs({ options:{
    'source-id':{ type:'string' }, version:{ type:'string' }, title:{ type:'string' },
    file:{ type:'string', multiple:true }
  } })
  const archive = new SourceArchive(memoryDataRoot())
  const files = (values.file ?? []).map(source => ({ source, name:path.basename(source) }))
  const result = archive.save({ id:values['source-id'], version:values.version, title:values.title, files })
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
