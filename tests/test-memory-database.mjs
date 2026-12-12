import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { NativeMemory } from '../lib/projects/native-memory.mjs'
import { importLegacyRecords } from '../scripts/lib/import-legacy-records.mjs'

test('正式正文独立存储，分范围读取最近更新记录', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  database.registerWorkspace('studio')
  database.putMemory({ id:'a', owner_level:'personal', entry_type:'profile', title:'报告习惯', body:'先给结论', status:'published', updated_at:'2026-11-15T00:00:00.000Z' })
  database.putMemory({ id:'b', owner_level:'project', entry_type:'memory', workspace_id:'studio', project_id:'P001', title:'漏斗', body:'正文', status:'published', updated_at:'2026-11-28T00:00:00.000Z' })
  database.putMemory({ id:'pending', owner_level:'project', entry_type:'memory', workspace_id:'studio', project_id:'P001', title:'候选', body:'超新', status:'pending', updated_at:'2026-11-29T00:00:00.000Z' })
  assert.equal(database.memory('b').body, '正文')
  assert.deepEqual(database.latest({ workspace_id:'studio', project_id:'P001' }).map(row=>row.id), ['b'])
  assert.deepEqual(database.latest({ updated_after:'2026-11-27T00:00:00.000Z' }).map(row=>row.id), ['b'])
  assert.deepEqual(database.latest().map(row=>row.id), ['b','a'])
  assert.equal(Object.hasOwn(database.latest()[0], 'body'), false)
  assert.equal(database.latest({ owner_level:'personal' })[0].entry_type, 'profile')
  assert.throws(()=>database.putMemory({ id:'bad', owner_level:'project', entry_type:'memory', title:'无归属', status:'published' }), /CHECK/)
})

test('正式写入发生异常时回滚记忆和设置，可重试', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  assert.throws(()=>database.transaction(()=>{
    database.putMemory({ id:'a',owner_level:'personal',entry_type:'memory',title:'说明',body:'正文',status:'published' })
    database.writeRecord('settings','','behavior',{ auto_forget:false })
    throw new Error('stop')
  }), /stop/)
  assert.equal(database.memory('a'), undefined)
  assert.equal(database.readRecord('settings','','behavior'), undefined)
  database.transaction(()=>database.writeRecord('settings','','behavior',{ auto_forget:false }))
  assert.deepEqual(database.readRecord('settings','','behavior'), { auto_forget:false })
})


test('原生候选、确认版本及范围分别落库，状态更新可往返', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  database.registerWorkspace('studio')
  const row = { id:'project-entry', level:'project', status:'confirmed', project_id:'P001',
    context_id:'C001', title:'漏斗', definition:'保留正文', confirmed_at:'2026-11-20T08:00:00.000Z' }
  database.saveBusiness('studio',{ projects:{ P001:{ name:'测试' } }, types:{}, policies:{}, links:[], items:[row] })
  assert.deepEqual(database.business('studio').items,[row])
  assert.equal(database.latest()[0].updated_at,row.confirmed_at)
  database.saveBusiness('studio',{ ...database.business('studio'), items:[{ ...row, superseded_by:'next' }] })
  assert.deepEqual(database.latest(), [])
  assert.equal(database.business('studio').items[0].superseded_by,'next')
})


test('迁移保留正式正文、有效候选和画像选用，并重写旧画像引用', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  const legacy = {
    records:[{path:'attachments/studio.json',value:{data_agent_root:'platform'}},
      {path:'bindings/studio/P001_C001.json',value:{project_id:'P001',context_id:'C001',work_directory:'work'}},
      {path:'names/studio.json',value:{name:'新名称'}},
      {path:'workspaces/studio.json',value:{schema_version:1,workspace_id:'studio',name:'示例',storage:'native'}},
      {path:'metadata/profiles/personal/old.json', value:{id:'ordinary:old:1',enabled:true}},
      {path:'memory-relations.json',value:{schema_version:1,edges:[{from:'ordinary:old:1',to:'other',type:'reference'}]}}],
    profiles:[{id:'1',legacyId:'ordinary:old:1',kind:'profile',text:'分析时先给结论'}],
    sources:[],
  }
  const result = importLegacyRecords(database,legacy)
  const [profile] = database.personalEntries('profile')
  assert.equal(profile.body,'分析时先给结论')
  assert.doesNotMatch(profile.id,/ordinary/)
  assert.equal(database.records('profile_selections','personal')[0][1].id,profile.id)
  assert.equal(database.readRecord('relations','','edges')[0].from,profile.id)
  assert.equal(database.readRecord('workspaces','','studio').name,'新名称')
  assert.equal(database.readRecord('workspaces','','studio').data_agent_root,'platform')
  assert.equal(database.readRecord('bindings','studio','P001_C001').work_directory,'work')
  assert.equal(result.profiles,1)
})


test('SQLite 用明确主键和独立表保留记忆与检索的引用', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  database.writeRecord('workspaces','','studio',{ schema_version:1, workspace_id:'studio', name:'旧名' },false)
  database.writeRecord('names','','studio',{ name:'新名' })
  database.writeRecord('attachments','','studio',{ data_agent_root:'platform' },false)
  database.saveBusiness('studio',{ items:[{ id:'note', level:'workspace', status:'confirmed',
    title:'样本', definition:'迁移样本正文' }] })
  database.writeRecord('search_history','','query-test',{ id:'query-test',
    at:'2026-11-28T00:00:00.000Z', scope:{ kind:'workspace', workspace_id:'studio' }, status:'hit' })
  assert.deepEqual({ ...database.db.prepare('SELECT workspace_id,name,data_agent_root FROM workspaces').get() },
    { workspace_id:'studio', name:'新名', data_agent_root:'platform' })
  assert.deepEqual({ ...database.db.prepare('SELECT entry_id,workspace_id,record_id FROM memory_entries').get() },
    { entry_id:'["studio","note"]', workspace_id:'studio', record_id:'note' })
  assert.equal(database.memory('["studio","note"]').id, '["studio","note"]')
  assert.deepEqual({ ...database.db.prepare('SELECT id,workspace_id,status FROM search_history').get() },
    { id:'query-test', workspace_id:'studio', status:'hit' })
  assert.equal(database.db.prepare("SELECT name FROM sqlite_schema WHERE name='configuration_records'").get(), undefined)
  assert.deepEqual(database.db.prepare('PRAGMA foreign_key_check').all(), [])
  database.close()
})

test('词法候选在 SQLite 中与可见条目求交，保留旧版与发布条件', t=>{
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  for (const space of ['one','two']) database.registerWorkspace(space)
  const add = (id,space,project,status)=>database.putMemory({ id,owner_level:'project',entry_type:'memory',
    workspace_id:space,project_id:project,title:'通用漏斗口径',body:'测试正文',status,updated_at:'2026-12-01T00:00:00.000Z' })
  add('a','one','P001','published')
  add('b','one','P002','published')
  add('old','one','P001','superseded')
  add('p','one','P001','pending')
  add('x','two','P001','published')
  const visible = new Set(['a','old','x'])
  assert.deepEqual(database.textCandidates(['漏斗'],'one',{ visible }),new Set(['a','old']))
  assert.deepEqual(database.textCandidates(['漏斗'],undefined,{ publishedOnly:true }),new Set(['a','b','x']))
  assert.deepEqual(database.textCandidates(['漏斗'],'one',{ visible:new Set() }),new Set())
  const headers = database.recordsInProject('one','P001',null,true,{withBody:false})
  assert.equal(headers.length,3)
  assert.ok(headers.every(row=>row.definition===undefined))
  assert.equal(database.workspaceBodies('one',['a']).get('a'),'测试正文')
})

test('空间画像只读取空间记忆及其来源，来源失效后及时移除', t=>{
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const native = new NativeMemory('',undefined,database)
  const workspace = 'studio'
  const published = { status:'confirmed', confirmed_at:'2026-12-01T00:00:00.000Z' }
  const project = { ...published,id:'source',level:'project',project_id:'P001',context_id:null,
    title:'项目来源',definition:'项目原口径' }
  const company = { ...published,id:'promoted',level:'company',submission_source:'inspection_promotion',
    promotion_sources:[project.id],target_scope:'all_products',title:'空间画像',definition:'画像正文' }
  const state = { projects:{P001:{name:'产品'}},types:{P001:'product'},items:[project,company] }
  database.saveBusiness(workspace,state)
  const readWorkspace = t.mock.method(database,'memoriesInWorkspace')
  const [profile] = native.workspaceProfilePages(workspace,'P001',[])
  assert.equal(profile.definition,company.definition)
  assert.deepEqual(profile.targets,['P001'])
  assert.equal(readWorkspace.mock.callCount(),0)

  database.saveBusiness(workspace,{...state,items:[{...project,superseded_by:'replacement'},company]})
  assert.deepEqual(native.workspaceProfilePages(workspace,'P001',[]),[])
})
