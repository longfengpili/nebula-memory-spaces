import {DatabaseSync} from 'node:sqlite'
import {inspectChange} from '../lib/decisions/receipt.mjs'

const [file,kind,id,revision]=process.argv.slice(2)
if(!file||!id||!revision)throw Error('用法：node scripts/inspect-memory-change.mjs 数据库文件 memory或profile entry_id 预期版本')
const db=new DatabaseSync(file,{readOnly:true})
try{
  db.exec('BEGIN')
  const check=inspectChange(db,kind,id,revision)
  console.log(JSON.stringify(check,null,2))
  if(!check.version_matches)process.exitCode=2
}finally{db.close()}
