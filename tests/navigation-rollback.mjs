// 只从本地 Git 读取原 PR 父版本的三个历史模块，不切换工作区。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SearchHistory } from '../lib/recall/search-history.mjs'
import { storeTeamSearch,recordTeamNavigation,readTeamSearch } from '../lib/team/team-search-history.mjs'
import { usageTrace } from '../lib/decisions/context.mjs'

const base='ec19b236b9c23a8607b541833c9120d883e7bb8a'
const cwd=fileURLToPath(new URL('../',import.meta.url))
const git=(...args)=>promisify(execFile)('git',['-c','safe.directory='+path.resolve(cwd),...args],
  {cwd,encoding:'utf8',env:{...process.env,GIT_ALLOW_PROTOCOL:''}})
// 浅克隆可能不含基线。直接运行时仍要求基线可用。
if(process.argv.includes('--skip-missing-base')){
  try {await git('rev-parse','--verify','--quiet',base+'^{commit}')}
  catch(error){
    if(error.code===1)process.exit(77)
    throw error
  }
}
const sources=new Map()
for(const file of ['lib/recall/search-history.mjs','lib/team/team-search-history.mjs','lib/decisions/context.mjs']){
  sources.set(new URL('../'+file,import.meta.url).href,
    (await git('show',base+':'+file)).stdout)
}
const hooks=registerHooks({
  resolve(specifier,context,next){
    const resolved=next(specifier,context)
    if(sources.has(resolved.url))return {...resolved,url:resolved.url+'?rollback'}
    return resolved
  },
  load(url,context,next){
    if(url.endsWith('?rollback'))return {format:'module',shortCircuit:true,source:sources.get(url.split('?')[0])}
    return next(url,context)
  }
})
const old=await import('../lib/recall/search-history.mjs')
const oldTeam=await import('../lib/team/team-search-history.mjs')
const oldContext=await import('../lib/decisions/context.mjs')
hooks.deregister()

const root=fs.mkdtempSync(path.join(os.tmpdir(),'navigation-rollback-'))
const open=()=>new MemoryDatabase(new DatabaseSync(path.join(root,'history.db')))
const principal={id:'A',grants:[]},scope={layer:'personal'}
let database=open()
try {
  const history=new SearchHistory(root,database)
  const row=history.record({query:'回退',scope:{kind:'all'},hits:[],operation:'search',
    client:'data-agent',context:{navigation:true}})
  const id=storeTeamSearch(database.db,principal,'回退',{scope,hits:[]})
  for(let i=0;i<60;i++){
    assert.ok(history.recordNavigation(row.id+'.'+row.replay.run,'source',1))
    assert.ok(recordTeamNavigation({database},principal,id,'source',1,{scope}))
  }
  const snapshots=(History,read)=>[new History(root,database).get(row.id),read({database},principal,id).result]
  const saved=snapshots(SearchHistory,readTeamSearch)
  for(const [History,read,trace,count] of [
    [old.SearchHistory,oldTeam.readTeamSearch,oldContext.usageTrace,50],
    [SearchHistory,readTeamSearch,usageTrace,60]
  ]){
    database.close()
    database=open()
    const before=database.db.prepare('SELECT total_changes() AS n').get().n
    const rows=snapshots(History,read)
    assert.deepEqual(rows,saved)
    assert.deepEqual(rows.map(item=>trace(item).source_reads),[count,count])
    assert.equal(database.db.prepare('SELECT total_changes() AS n').get().n,before)
  }
} finally {
  database.close()
  fs.rmSync(root,{recursive:true,force:true})
}
