import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { decideMemoryMerge,queueMemoryMerge } from '../lib/reviews/manual-memory-revisions.mjs'
import { handleTeamOperation } from '../lib/team/team-operations.mjs'
import { storeTeamSearch,readTeamSearch,reportTeamInput } from '../lib/team/team-search-history.mjs'
test('检索快照按接入隔离，缩小权限后旧快照不可读',()=>{
  const db=new DatabaseSync(':memory:')
  const database=new MemoryDatabase(db),service={database}
  try {
    const user={id:'A',grants:[{layer:'personal',permissions:['read_memory']}]}
    database.putPersonalKnowledge({id:'1',title:'当时的内容',definition:'当时的内容'})
    const snapshot={scope:{layer:'personal'},hits:[{id:'1',type:'memory',layer:'personal',text:'当时的内容'}],recall:{}}
    const id=storeTeamSearch(db,user,'注册时间',snapshot)
    assert.deepEqual(readTeamSearch(service,user,id).result,snapshot)
    assert.equal(readTeamSearch(service,user).items[0].hit_count,1)
    const payload={navigation_ref:id,positions:[1],call_id:'abc'}
    assert.throws(()=>reportTeamInput(service,{...user,id:'B'},payload))
    assert.throws(()=>reportTeamInput(service,{...user,grants:[]},payload))
    assert.throws(()=>reportTeamInput(service,user,{...payload,layer:'project'}))
    assert.equal(reportTeamInput(service,user,payload).origin,'client_reported')
    assert.equal(readTeamSearch(service,user,id).result.input_reports.length,1)
    assert.throws(()=>readTeamSearch(service,{...user,id:'B'},id))
    assert.throws(()=>readTeamSearch(service,{...user,grants:[]},id))
    assert.equal(readTeamSearch(service,{...user,grants:[]}).items.length,0)
  }finally{database.close()}
})

test('撤回前身目录后整条历史快照不可回读，保留同项目其他历史',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-team-history-origin-'))
  MemoryDatabase.prepare(directory).close()
  const service=new ProjectMemory(directory),{database}=service
  t.after(()=>{ database.close(); fs.rmSync(directory,{recursive:true,force:true}) })
  const {workspace_id}=service.management.createWorkspace({name:'History'})
  const {project_id}=service.management.createProject({workspace_id,name:'Results',project_type:'product'})
  const scope={layer:'project',workspace_id,project_id}
  const principal={id:'reader',grants:[{...scope,permissions:['read_memory']}]}
  const stamp='2026-01-01T00:00:00Z'
  const state=service.native.load(workspace_id)
  state.team_contexts={}
  for (const [recordId,context_id] of [['kept','C001'],['old','C002']]) {
    state.team_contexts[context_id]={project_id,context_id,grant_id:'writer'}
    database.putMemory({id:JSON.stringify([workspace_id,recordId]),owner_level:'project',entry_type:'memory',
      status:'published',workspace_id,project_id,context_id,title:recordId,body:'history-needle-x8',updated_at:stamp,
      record:{id:recordId,project_id,context_id,status:'confirmed',level:'project',concept_key:'same',confirmed_at:stamp}})
  }
  service.native.save(workspace_id,{...service.native.load(workspace_id),team_contexts:state.team_contexts})
  const catalogId=id=>'business:'+JSON.stringify([workspace_id,'native/'+id])
  const {id}=queueMemoryMerge(service,{id:catalogId('kept'),source_id:catalogId('old')})
  decideMemoryMerge(service,{id,decision:'merge',confirmation_ref:'来源相同'})
  const run=async(route,input)=>{
    const url=new URL('/api/team/'+route+'?'+new URLSearchParams(input),'http://localhost')
    let status,result
    await handleTeamOperation({req:{method:'GET'},res:{writeHead(code){status=code},end(body){result=JSON.parse(body)}},
      url,principal,service})
    return {status,result}
  }
  const query={...scope,q:'history-needle-x8',known_at:'2026-01-02T00:00:00Z'}
  const saved=(await run('search',query)).result
  assert.equal(saved.hits.length,2)
  const legacy=(await run('search',query)).result.history_id
  database.db.prepare(`UPDATE team_search_history SET required_json=json_extract(required_json,'$.grants')
    WHERE id=? AND json_type(required_json)='object'`).run(legacy)
  const unaffected=(await run('search',{...query,context_id:'C001'})).result.history_id
  assert.equal((await run('history',{id:saved.history_id})).result.result.hits.length,2)
  const current=service.native.load(workspace_id)
  delete current.team_contexts.C002
  service.native.save(workspace_id,current)
  assert.equal((await run('search',query)).result.hits.length,1)
  for (const id of [saved.history_id,legacy]) assert.deepEqual(await run('history',{id}),{
    status:404,result:{error:'找不到检索记录'}
  })
  assert.equal((await run('history',{id:unaffected})).status,200)
  const listed=(await run('history',{})).result.items.map(row=>row.id)
  assert(listed.includes(unaffected))
  assert(!listed.includes(saved.history_id) && !listed.includes(legacy))
})

test('团队详情读取成功时也不向同授权旧检索、异任务或异范围追加事件',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-team-navigation-'))
  MemoryDatabase.prepare(directory).close()
  const service=new ProjectMemory(directory),{database}=service
  t.after(()=>{database.close();fs.rmSync(directory,{recursive:true,force:true})})
  const principal={id:'reader',grants:[{layer:'personal',permissions:['read_memory']}]}
  database.putPersonalKnowledge({id:'1',title:'原文',definition:'原文'})
  const run=async(route,input)=>{
    const url=new URL('/api/team/'+route+'?'+new URLSearchParams(input),'http://localhost')
    let status,result
    await handleTeamOperation({req:{method:'GET'},res:{writeHead(code){status=code},end(body){result=JSON.parse(body)}},
      url,principal,service})
    assert.equal(status,200,JSON.stringify(result))
    return result
  }
  const query={layer:'personal',task_id:'T',q:'原文'}
  const old=(await run('search',query)).history_id
  const current=(await run('search',query)).history_id
  const detail={layer:'personal',task_id:'T',id:'1',navigation_ref:current}
  await run('detail',{...detail,navigation_ref:old})
  await run('detail',{...detail,task_id:'other'})
  await run('detail',{...detail,layer:'global'})
  await run('detail',detail)
  assert.equal((await run('history',{id:old})).result.usage_trace.source_reads,null)
  assert.equal((await run('history',{id:current})).result.usage_trace.source_reads,1)
})
