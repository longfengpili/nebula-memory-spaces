import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'

test('SQLite 写入、画像选择、项目全文检索及更新时间浏览共用正式库', t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-sqlite-'))
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root)
  t.after(()=>service.database.close())
  const { workspace_id } = service.management.createWorkspace({ name:'测试空间' })
  const { project_id } = service.management.createProject({ workspace_id, name:'测试项目', project_type:'product' })
  const published = service.importProjectKnowledge({
    workspace_id,project_id,import_key:'release-01',confirm:true,confirmation_ref:'测试确认',
    original:{ filename:'original.xlsx',base64:'YWJj',sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    notes:[{ title:'麻将关卡漏斗',concept_key:'level-funnel',scope:'已确认适用范围',definition:'关卡漏斗使用 coin_num 字段核验' }],
  })
  assert.equal(published.added,1)
  const selected = service.savePersonalProfile({ scope:'personal_profile', text:'先给结论',tags:['交付'],importance:.7 })
  assert.equal(service.database.memory(selected.id).importance,.7)
  service.setPersonalProfile({ id:selected.id,enabled:true })
  assert.equal(service.personalProfile().items[0].id,selected.id)
  service.setPersonalProfile({ id:selected.id,enabled:false })
  assert.equal(service.personalProfile().items.length,0)
  assert.equal(service.catalogUpdates({ scope:'personal' }).hits[0].entry_type,'profile')
  const results = service.overviewSearch({ workspace_id,project_id,query:'coin_num' })
  assert.equal(results.hits[0].title,'麻将关卡漏斗')
  assert.equal(results.hits[0].owner_level,'project')
  const updated = service.catalogUpdates({ scope:'project',workspace_id,project_id }).hits[0]
  assert(updated.updated_at)
  assert.match(service.catalogSource({},updated.id).text,/coin_num/)
  assert.equal(service.overviewSearch({ workspace_id,project_id,query:'coin_num',updated_after:'2100-01-01T00:00:00.000Z' }).hits.length,0)
  assert.equal(fs.existsSync(path.join(root,'business-memory')),false)
  assert.equal(fs.existsSync(path.join(root,'ordinary')),false)
})

test('个人画像保留原修订和快照，更新时沿用选用状态',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-profile-crud-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {id}=service.savePersonalProfile({scope:'personal_profile',text:'旧版画像',enable_for_analysis:true})
  const current=service.personalProfile().items[0]
  assert.equal(current.id,id)
  const scope={workspace_id:'demo',project_id:'P001',context_id:'C001'}
  const profile={scope,personal:[current],workspace:[],project:[],conflicts:[]}
  const history=service.searchHistory.record({query:'画像修订前',scope:{kind:'directory',...scope},hits:[],
    profiles:[{name:'项目',profile}]})
  const updated=service.revisePersonalProfile({profile_id:id,text:'新版画像',expected_revision:current.source.revision})
  assert.equal(updated.id,id)
  assert.equal(service.personalProfile().items[0].definition,'新版画像')
  assert.deepEqual(service.personalProfileRevisions(id).revisions.map(item=>item.text),['新版画像','旧版画像'])
  assert.throws(()=>service.revisePersonalProfile({profile_id:id,text:'旧窗口修改',expected_revision:current.source.revision}),/已更新/)
  service.setPersonalProfile({id,enabled:false})
  assert.deepEqual(service.personalProfile().items,[])
  assert.equal(service.database.memory(id).body,'新版画像')
  assert.equal(service.searchHistory.loadProfiles(history)[0].profile.personal[0].definition,'旧版画像')
})

test('准备正式运行时拒绝旧库和未完成迁移', t=>{
  const old = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-legacy-'))
  fs.mkdirSync(path.join(old,'ordinary'))
  assert.throws(()=>MemoryDatabase.prepare(old),/迁移/)
  assert.equal(fs.existsSync(path.join(old,'nebula.sqlite3')),false)
  const pending = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-pending-'))
  MemoryDatabase.open(pending,{ migration:true }).close()
  assert.throws(()=>MemoryDatabase.prepare(pending),/尚未完成/)
})

test('空间和项目可直接写入独立画像，按选用状态读取并保留修订',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-authored-profile-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  t.after(()=>service.database.close())
  const {workspace_id}=service.management.createWorkspace({name:'测试空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'测试项目',project_type:'product'})
  const platform=path.join(root,'platform')
  const work_directory=path.join(platform,'project')
  const project_path=path.join(work_directory,'.data-agent')
  const scope={workspace_id,project_id,context_id:'C001'}
  fs.mkdirSync(project_path,{recursive:true})
  fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
    schema_version:1,project_id,context_id:'C001',nebula:{workspace_id,port:8898}
  }))
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  service.registerDataAgent({data_agent_root:platform,work_directory})
  const shared=service.createAuthoredProfile({layer:'workspace',workspace_id,title:'时区',text:'使用北京时间',enabled:true})
  const local=service.createAuthoredProfile({layer:'project',...scope,title:'金币',text:'使用 coin_num'})
  assert.deepEqual(service.analysisProfile(scope).workspace.map(x=>x.id),[shared.id])
  assert.deepEqual(service.analysisProfile(scope).project,[])
  service.updateAuthoredProfile({profile_id:local.id,enabled:true,expected_revision:local.revision})
  assert.deepEqual(service.analysisProfile(scope).project.map(x=>x.id),[local.id])
  service.updateAuthoredProfile({profile_id:shared.id,text:'统一使用北京时间',expected_revision:shared.revision})
  assert.deepEqual(service.authoredProfileRevisions(shared.id).revisions.map(x=>x.text),['统一使用北京时间','使用北京时间'])
  assert.throws(()=>service.updateAuthoredProfile({profile_id:shared.id,text:'旧操作',expected_revision:shared.revision}),/已更新/)
  service.native.save(workspace_id,service.native.load(workspace_id))
  assert.deepEqual(service.analysisProfile(scope).workspace.map(x=>x.definition),['统一使用北京时间'])
  assert.equal(service.profile({...scope,manage:true}).entries.find(x=>x.id===local.id).authored,true)
})
