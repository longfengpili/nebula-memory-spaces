import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {parseArgs} from 'node:util'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {backfillHistoricalDates} from '../lib/recall/history-backfill.mjs'

const {values}=parseArgs({options:{'copy-directory':{type:'string'},apply:{type:'boolean'}}})
if (!values['copy-directory']) throw new Error('请提供 --copy-directory <SQLite 副本目录>')
const target=fs.realpathSync(values['copy-directory'])
const normalize=value=>process.platform==='win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
for (const directory of [path.join(os.homedir(),'.nebula-memory-data'),process.env.NEBULA_SPACES_DIR].filter(Boolean)) {
  if (fs.existsSync(directory) && normalize(target)===normalize(fs.realpathSync(directory))) throw new Error('请在数据副本上补登')
}
if (!fs.statSync(path.join(target,'nebula.sqlite3')).isFile()) throw new Error('副本缺少 SQLite 文件')
const service=new ProjectMemory(target)
try {
  const result=backfillHistoricalDates(service.database.db,{apply:values.apply===true,readArchiveFile:(key,{file_index})=>{
    try {
      const file=service.sourceArchive.file(key,String(file_index))
      return fs.readFileSync(file.path)
    } catch { return null }
  }})
  console.log(JSON.stringify(result))
} finally { service.database.close() }
