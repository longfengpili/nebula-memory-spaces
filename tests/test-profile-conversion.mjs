import './test-support/isolated-data-agent.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from '../lib/node-sqlite.mjs'
import { MemoryDatabase, memoryDatabaseFile } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { reviewDecision, reviewDetail, reviewQueue } from '../lib/reviews/review-resources.mjs'
import { convertProfile } from '../lib/profiles/profile-conversion.mjs'
import { globalRecall } from '../lib/recall/global-recall.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-conversion-'))
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root)
  t.after(()=>service.database.close())
  return service
}

const request = ({id,revision})=>({profile_id:id,expected_revision:revision,confirm:true})
const convert = (service,profile)=>convertProfile(service,request(profile))
const version = (service,profile)=>service.authoredProfileRevisions(profile.id).revisions[0]
const approve = (service,conversion)=>reviewDecision(service,{review_id:conversion.review_id,decision:'PASS'},true,{isAdmin:true})

for (const [layer,decision] of [['personal','reject'],['project','reject'],['workspace','FAIL']]) {
  test(layer+' 画像转换驳回后可回看审核依据和时间，兼容无依据的旧记录',t=>{
    const service=fixture(t)
    const scope={layer}
    if (layer!=='personal') {
      const {workspace_id}=service.management.createWorkspace({name:'审核空间'})
      scope.workspace_id=workspace_id
      if (layer==='project') scope.project_id=service.management.createProject({workspace_id,name:'审核项目',project_type:'product'}).project_id
      else scope.target_scope='all_projects'
    }
    const create=text=>service.createAuthoredProfile({...scope,title:'统计周期',text,enabled:true})
    if (layer!=='workspace') convert(service,create('按自然月统计'))
    const {id,review_id}=convert(service,create('按自然周统计'))
    const detail=()=>reviewDetail(service,{review_id},true)
    // 审核页从队列行渲染审核记录，详情接口只补充审计事件。
    const queued=status=>reviewQueue(service,{status},true).items.find(row=>row.review_id===review_id)
    const status=layer==='workspace'?'review_failed':'rejected'
    assert.equal(queued('pending').reviews,undefined)
    assert.equal(detail().reviews,undefined)
    const evidence='已核对原始报表，周期不符'
    reviewDecision(service,{review_id,decision,...(layer==='workspace'?{evidence_ref:evidence}:{confirmation_ref:evidence})},true,{isAdmin:true})
    const db=service.database.db
    const stored=JSON.parse(db.prepare('SELECT value FROM profile_memory_conversions WHERE id=?').get(id).value)
    assert.ok(Number.isFinite(Date.parse(stored.decided_at)))
    assert.deepEqual(detail().reviews,[{decision,evidence_ref:evidence,at:stored.decided_at,channel:'web'}])
    assert.deepEqual(queued(status).reviews,detail().reviews)
    db.prepare("UPDATE profile_memory_conversions SET value=json_remove(value,'$.evidence_ref') WHERE id=?").run(id)
    const [legacy]=detail().reviews
    assert.equal(legacy.decision,decision)
    assert.equal(legacy.at,stored.decided_at)
    assert.equal(legacy.evidence_ref,undefined)
    assert.deepEqual(queued(status).reviews,[legacy])
  })
}

test('个人画像发布后停用，保留转换来源和原修订，同版重复请求返回同一记忆', t=>{
  const service=fixture(t)
  const profile=service.createAuthoredProfile({layer:'personal',title:'界面评审偏好',text:'删去重复的提示',enabled:true})
  const edited=service.updateAuthoredProfile({profile_id:profile.id,expected_revision:profile.revision,text:'删去重复的界面提示文字'})
  assert.throws(()=>convert(service,profile),/已更新/)
  assert.equal(version(service,profile).enabled,true)
  const result=convert(service,edited)
  assert.equal(result.status,'published')
  assert.equal(version(service,profile).enabled,false)
  assert.equal(convert(service,edited).memory_id,result.memory_id)
  assert.equal(convert(service,{id:profile.id,revision:version(service,profile).revision}).memory_id,result.memory_id)
  const query='界面评审偏好'
  const hit=globalRecall(service,{query,limit:15,archiveLevel:'personal_knowledge',
    preferences:{},intent:{query,recent:false},graphConfig:{},sourceVisible:()=>true}).hits.find(item=>item.id===result.memory_id)
  assert.equal(hit.title,'界面评审偏好')
  const detail=service.catalogSource({},result.memory_id)
  assert.equal(detail.profile_sources[0].revision_number,2)
  assert.equal(detail.profile_sources[0].profile_id,profile.id)
  assert.deepEqual(service.authoredProfileRevisions(profile.id).revisions.map(item=>[item.text,item.enabled]),[
    ['删去重复的界面提示文字',false],['删去重复的界面提示文字',true],['删去重复的提示',true]
  ])
})

test('停用失败会回滚正式收录和转换记录，解除故障后可重试',t=>{
  const service=fixture(t)
  const profile=service.createAuthoredProfile({layer:'personal',title:'事务验证',text:'确认后才停用原画像',enabled:true})
  service.database.db.exec("CREATE TEMP TRIGGER simulate_disable_failure BEFORE UPDATE ON profiles BEGIN SELECT RAISE(ABORT,'模拟停用失败'); END;")
  assert.throws(()=>convert(service,profile),/模拟停用失败/)
  assert.equal(version(service,profile).enabled,true)
  assert.equal(service.sourceArchive.entries().some(item=>item.title==='事务验证'),false)
  assert.equal(service.database.db.prepare('SELECT count(*) AS total FROM profile_memory_conversions').get().total,0)
  service.database.db.exec('DROP TRIGGER simulate_disable_failure')
  assert.equal(convert(service,profile).status,'published')
  assert.equal(version(service,profile).enabled,false)
})

test('个人画像复用已发布的等价同层记忆，冲突驳回时画像继续加载',t=>{
  const service=fixture(t)
  const title='唯一排版说明', text='表格标题须标注时区'
  const existing=service.sourceArchive.savePersonalKnowledge({title,text})
  const equivalent=service.createAuthoredProfile({layer:'personal',title,text,enabled:true})
  const result=convert(service,equivalent)
  assert.deepEqual([result.status,result.memory_id],['reused',existing.id])
  assert.equal(service.catalogSource({},existing.id).profile_sources[0].profile_id,equivalent.id)
  const conflict=service.createAuthoredProfile({layer:'personal',title,text:'表格标题须标注时间窗口',enabled:true})
  const pending=convert(service,conflict)
  assert.equal(pending.status,'pending')
  assert.equal(version(service,conflict).enabled,true)
  reviewDecision(service,{review_id:pending.review_id,decision:'reject'},true,{isAdmin:true})
  assert.equal(version(service,conflict).enabled,true)
  assert.equal(convert(service,conflict).status,'rejected')
})

test('空间候选经现有审核发布，保留适用项目并保护送审后更新的画像', t=>{
  const service=fixture(t)
  const {workspace_id}=service.management.createWorkspace({name:'共享空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'目标产品',project_type:'product'})
  const other=service.management.createProject({workspace_id,name:'其他产品',project_type:'product'}).project_id
  const profile=service.createAuthoredProfile({layer:'workspace',workspace_id,title:'上报核对口径',text:'逐份核对上报来源',enabled:true,
    target_scope:'selected_projects',targets:[project_id]})
  const pending=convert(service,profile)
  assert.equal(pending.status,'pending')
  assert.equal(convert(service,profile).review_id,pending.review_id)
  assert.equal(version(service,profile).enabled,true)
  assert.equal(service.native.workspaceProfilePages(workspace_id,project_id,[]).length,0)
  assert(reviewQueue(service,{workspace_id},true).items.some(item=>item.review_id===pending.review_id))
  assert.throws(()=>reviewDecision(service,{review_id:pending.review_id,decision:'PASS'},false,{isAdmin:true}),/网页/)
  const published=approve(service,pending)
  assert.equal(published.status,'published')
  assert.equal(version(service,profile).enabled,false)
  assert.equal(approve(service,pending).memory_id,published.memory_id)
  assert.equal(service.native.workspaceProfilePages(workspace_id,project_id,[]).length,1)
  assert.equal(service.native.workspaceProfilePages(workspace_id,other,[]).length,0)
  const searchSpace=id=>service.overviewSearch({workspace_id,project_id:id,query:'上报核对口径'}).hits
  assert(searchSpace(project_id).some(item=>item.title==='上报核对口径'))
  assert(!searchSpace(other).some(item=>item.title==='上报核对口径'))
  const revised=service.createAuthoredProfile({layer:'workspace',workspace_id,title:'另外一条规则',text:'送审正文',enabled:true})
  const waiting=convert(service,revised)
  service.updateAuthoredProfile({profile_id:revised.id,expected_revision:revised.revision,text:'送审后修改的正文'})
  const older=approve(service,waiting)
  assert.equal(older.profile_state,'changed')
  assert.equal(version(service,revised).enabled,true)
  assert.equal(service.catalogSource({},older.memory_id).profile_sources[0].revision_number,1)
})

test('项目转换沿用项目和目录范围，口径冲突时等待审核', t=>{
  const service=fixture(t)
  const {workspace_id}=service.management.createWorkspace({name:'项目空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'目标项目',project_type:'product'})
  const other=service.management.createProject({workspace_id,name:'另一个项目',project_type:'product'}).project_id
  const profile=service.createAuthoredProfile({layer:'project',workspace_id,project_id,title:'项目金币口径',text:'使用 coin_num',
    concept_key:'coin-amount',enabled:true})
  const result=convert(service,profile)
  assert.equal(result.status,'published')
  assert.equal(version(service,profile).enabled,false)
  assert.equal(service.native.projectPages({workspace_id,project_id},{projectWide:true}).length,1)
  assert.equal(service.native.projectPages({workspace_id,project_id:other},{projectWide:true}).length,0)
  assert(service.overviewSearch({workspace_id,project_id,query:'项目金币口径'}).hits.some(item=>item.title==='项目金币口径'))
  assert(!service.overviewSearch({workspace_id,project_id:other,query:'项目金币口径'}).hits.some(item=>item.title==='项目金币口径'))
  const next=service.createAuthoredProfile({layer:'project',workspace_id,project_id,title:'项目金币口径',text:'使用 coin_count',
    concept_key:'coin-amount',enabled:true})
  const pending=convert(service,next)
  assert.equal(pending.status,'pending')
  assert.equal(version(service,next).enabled,true)
  const item=reviewQueue(service,{workspace_id,project_id,kind:'conflict'},true).items.find(row=>row.review_id===pending.review_id)
  const decided=reviewDecision(service,{review_id:pending.review_id,decision:'coexist',
    expected_conflict_ids:item.conflicts.map(row=>row.id),expected_conflict_revision:item.conflict_revision},true,{isAdmin:true})
  assert.equal(decided.status,'published')
  assert.equal(reviewDetail(service,{review_id:pending.review_id},true).reviews[0].decision,'coexist')
  assert.equal(version(service,next).enabled,false)
})

for (const [field,value] of [['definition','按自然日统计'],['scope','仅适用月报'],['id','replacement']]) {
  test('项目画像并存前校验审核时的冲突快照 · '+field,t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-conflict-'))
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
    // ProjectMemory 依靠数据库文件是否存在选择存储方式。
    fs.writeFileSync(memoryDatabaseFile(root),'')
    t.mock.method(MemoryDatabase,'open',()=>new MemoryDatabase(new DatabaseSync(':memory:')),{times:1})
    const service=new ProjectMemory(root)
    t.after(()=>service.database.close())
    const {workspace_id}=service.management.createWorkspace({name:'统计空间'})
    const {project_id}=service.management.createProject({workspace_id,name:'报表项目',project_type:'product'})
    const create=text=>service.createAuthoredProfile({workspace_id,project_id,layer:'project',title:'统计周期',text,enabled:true})
    convert(service,create('按自然月统计'))
    const profile=create('按自然周统计')
    const {review_id}=convert(service,profile)
    const before=reviewQueue(service,{kind:'conflict'},true).items.find(row=>row.review_id===review_id)
    const submit=item=>reviewDecision(service,{review_id,decision:'coexist',
      expected_conflict_ids:item.conflicts.map(row=>row.id),expected_conflict_revision:item.conflict_revision},true,{isAdmin:true})
    const state=service.native.load(workspace_id)
    state.items.find(row=>row.id===before.conflicts[0].id)[field]=value
    service.native.save(workspace_id,state)
    assert.throws(()=>submit(before),/刷新/)
    assert.equal(convert(service,profile).status,'pending')
    assert.equal(version(service,profile).enabled,true)
    assert.equal(service.native.load(workspace_id).items.length,1)
    const fresh=reviewDetail(service,{review_id},true)
    assert.deepEqual(fresh.conflicts,[{...before.conflicts[0],[field]:value}])
    assert.throws(()=>submit({...fresh,conflict_revision:undefined}),/刷新/)
    assert.equal(submit(fresh).status,'published')
    assert.equal(version(service,profile).enabled,false)
    assert.equal(service.native.load(workspace_id).items.length,2)
  })
}

test('目录画像转换只进入原目录的业务检索',t=>{
  const service=fixture(t)
  const {workspace_id}=service.management.createWorkspace({name:'目录验证空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'目录验证项目',project_type:'product'})
  const platform=path.join(service.root,'platform')
  const contexts=['C001','C002'].map(context_id=>{
    const work_directory=path.join(platform,context_id)
    const project_path=path.join(work_directory,'.data-agent')
    fs.mkdirSync(project_path,{recursive:true})
    fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
      schema_version:1,project_id,context_id,nebula:{workspace_id,port:8898}
    }))
    return {work_directory,project_path,context_id}
  })
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects:contexts}))
  for (const {work_directory} of contexts) service.registerDataAgent({data_agent_root:platform,work_directory})
  const profile=service.createAuthoredProfile({layer:'project',workspace_id,project_id,context_id:'C001',
    title:'目录独有埋点口径',text:'使用 cohort_debug_code',enabled:true})
  const result=convert(service,profile)
  const search=context_id=>service.search({workspace_id,project_id,context_id,query:'cohort_debug_code'},'api',{record:false}).hits
  assert.equal(result.status,'published')
  assert.equal(version(service,profile).enabled,false)
  assert(search('C001').some(item=>item.title==='目录独有埋点口径'))
  assert(!search('C002').some(item=>item.title==='目录独有埋点口径'))
})
