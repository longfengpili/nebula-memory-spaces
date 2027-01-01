import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SearchHistory } from '../lib/recall/search-history.mjs'
import { appendNavigation } from '../lib/recall/navigation-history.mjs'
import { usageTrace } from '../lib/decisions/context.mjs'
import { storeTeamSearch, readTeamSearch, recordTeamNavigation } from '../lib/team/team-search-history.mjs'

const cases=[
  [1,48,1],[1,49,1],[1,50,1],[2,50,2],
  [50,0,50],[51,0,51],[60,0,60],[0,60,null]
]

for(const team of [false,true]) test((team?'团队':'本机')+'导航截断后保留阅读次数，重开数据库不重复累计',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'navigation-'))
  const file=path.join(root,'history.db')
  const open=()=>new MemoryDatabase(new DatabaseSync(file))
  const service={database:open()}
  t.after(()=>{service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const principal={id:'A',grants:[]}
  const history=()=>new SearchHistory(root,service.database)
  const results=[]
  const saved=service.database.transaction(()=>cases.map(([reads,topics,expected],i)=>{
    const query='导航'+i
    const input={query,scope:{kind:'all'},hits:[],operation:'search',client:'data-agent',task_id:'T',
      context:{navigation:true}}
    const local=history()
    const row=team?null:local.record(input)
    const id=team?storeTeamSearch(service.database.db,principal,query,{scope:{layer:'personal'},hits:[]}):row.id
    const ref=team?id:id+'.'+row.replay.run
    const append=action=>team?recordTeamNavigation(service,principal,id,action,7):local.recordNavigation(ref,action,7)
    for(let n=0;n<reads;n++)append('source')
    for(let n=0;n<topics;n++)append('topic')
    if(team)recordTeamNavigation(service,{...principal,id:'B'},id,'source',1)
    else {
      local.record({...input,context:{navigation:true,agentVerification:true}})
      assert.equal(local.recordNavigation(ref,'source',1),false)
    }
    return {id,expected,size:Math.min(50,reads+topics)}
  }))
  const first=saved[0].id
  assert.throws(()=>service.database.transaction(()=>{
    if(team)recordTeamNavigation(service,principal,first,'source',1)
    else assert.ok(history().recordNavigation(first+'.'+history().get(first).replay.run,'source',1))
    throw Error('撤销本次写入')
  }),/撤销本次写入/)
  service.database.close()
  service.database=open()
  for(const {id,size} of saved){
    const row=team?readTeamSearch(service,principal,id,{trace:true}).result:history().get(id)
    assert.equal(row.navigation.length,size)
    const trace=team?row.usage_trace:usageTrace(row)
    assert.ok(!trace.source_reads_lower_bound)
    results.push(trace.source_reads)
  }
  assert.deepEqual(results,saved.map(item=>item.expected))
})

test('旧导航只从可见明细起算一次，后续截断保留下限和未知状态',()=>{
  const row={navigation:Array.from({length:49},()=>({action:'topic'}))}
  assert.equal(usageTrace(row).source_reads,null)
  assert.ok(!usageTrace(row).source_reads_lower_bound)
  row.navigation.push({action:'topic'})
  assert.equal(usageTrace(row).source_reads,null)
  assert.equal(usageTrace(row).source_reads_lower_bound,true)
  row.navigation[0]={action:'source',count:8}
  assert.equal(usageTrace(row).source_reads,1)
  appendNavigation(row,'topic',1)
  appendNavigation(row,'source',1)
  assert.equal(usageTrace(row).source_reads,2)
  assert.equal(usageTrace(row).source_reads_lower_bound,true)
  assert.equal(usageTrace({navigation_stats:{source_reads:0}}).source_reads,0)
})
