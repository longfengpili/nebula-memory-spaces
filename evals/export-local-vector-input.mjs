import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {ProjectMemory} from '../lib/project-memory.mjs'

const [copyPath,casesPath]=process.argv.slice(2)
assert.ok(copyPath && casesPath,'用法：node evals/export-local-vector-input.mjs <数据副本目录> <本地标注 JSON>')
const copy=fs.realpathSync(copyPath)
const normalize=value=>process.platform==='win32'?value.toLowerCase():value
for(const directory of [path.join(os.homedir(),'.nebula-memory-data'),process.env.NEBULA_SPACES_DIR].filter(Boolean)){
  if(fs.existsSync(directory)) assert.notEqual(normalize(copy),normalize(fs.realpathSync(directory)),'须提供隔离 SQLite 副本')
}
assert.ok(fs.existsSync(path.join(copy,'nebula.sqlite3')),'副本缺少 SQLite 文件')
const {scope,cases}=JSON.parse(fs.readFileSync(casesPath,'utf8'))
assert.ok(scope.workspace_id && scope.project_id && cases.length,'须提供项目范围和本地标注')
const service=new ProjectMemory(copy)
try {
  const {pages}=service.overviewSearchInputs({...scope,query:'范围验收'})
  const documents=[...pages.values()].filter(page=>!page.superseded_by)
    .map(page=>({id:page.path,text:[page.title,page.title,page.scope,page.definition].filter(Boolean).join('\n')}))
  const visible=new Set(documents.map(doc=>doc.id))
  const testCases=cases.map(({query,expected,exact=false})=>{
    assert.ok(typeof query==='string' && Array.isArray(expected) && expected.length && expected.every(id=>visible.has(id)),'标注必须对应可见记忆')
    const samples=[], rankings=[]
    for(let i=0;i<7;i++){
      const start=performance.now()
      const hits=service.overviewSearch({...scope,query,top_k:15,include_personal:true},'api').hits
      if(i>1) samples.push(performance.now()-start)
      rankings.push(hits.map(hit=>hit.path))
    }
    assert.deepEqual(rankings.at(-1),rankings[0],'查询基线顺序不稳定')
    return {query,expected,exact,base:rankings[0],samples}
  })
  console.log(JSON.stringify({documents,cases:testCases,node_peak_rss_kib:process.resourceUsage().maxRSS}))
} finally { service.database.close() }
