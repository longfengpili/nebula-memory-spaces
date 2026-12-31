import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'

function fixture(t) {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(() => database.close())
  database.registerWorkspace('studio')
  return database
}

function memory(level, extra = {}) {
  return { id:level, owner_level:level, entry_type:'memory', status:'published',
    title:'旧标题', body:'旧正文', updated_at:'2026-01-01T00:00:00Z',
    ...(level !== 'personal' && {workspace_id:'studio'}),
    ...(level === 'project' && {project_id:'P001',context_id:'C001'}),
    record:{ id:level, scope:'原范围', confirmed_at:'2026-01-01T00:00:00Z',
      sources:['origin'], task_id:'T1', confirmation_ref:'首次审核' }, ...extra }
}

test('三层正式记忆记录初版和后续变更，忽略运行状态和重复提交', t => {
  const db = fixture(t)
  for (const level of ['personal','workspace','project']) {
    const entry = memory(level)
    db.putMemory(entry)
    const next = { ...entry, body:'新正文', updated_at:'2026-01-02T00:00:00Z',
      record:{ ...entry.record, scope:'新范围', validity:{from:'2026-01-02'}, confirmation_ref:'口径修改' } }
    db.putMemory(next)
    db.putMemory({ ...next, updated_at:'2026-01-03T00:00:00Z', record:{ ...next.record, review_view_count:5 } })
    const versions = db.memoryRevisions(entry.id)
    assert.deepEqual(versions.map(item=>[item.version,item.kind,item.snapshot.body]),[[1,'published','旧正文'],[2,'updated','新正文']])
    assert.equal(versions[1].snapshot.scope,'新范围')
    assert.deepEqual(versions[1].snapshot.validity,{from:'2026-01-02'})
    assert.equal(versions[1].reason,'口径修改')
    assert.deepEqual(versions[0].snapshot.source_ids,['origin'])
  }
})

test('候选在发布后才产生初版，版本随事务回滚，替代保留旧条目', t => {
  const db = fixture(t)
  const entry = memory('project')
  db.putMemory({ ...entry,status:'pending' })
  db.putMemory({ ...entry,status:'pending',body:'候选正文' })
  assert.deepEqual(db.memoryRevisions(entry.id),[])
  db.putMemory(entry)
  assert.throws(()=>db.transaction(()=>{
    db.putMemory({ ...entry,body:'未提交正文' })
    throw Error('回滚')
  }),/回滚/)
  assert.equal(db.memory(entry.id).body,'旧正文')
  assert.equal(db.memoryRevisions(entry.id).length,1)
  db.putMemory({ ...entry,status:'superseded',
    record:{ ...entry.record,superseded_by:'new',superseded_at:'2026-01-03T00:00:00Z' } })
  assert.deepEqual(db.memoryRevisions(entry.id).map(item=>item.kind),['published','superseded'])
  assert.equal(db.memoryRevisions(entry.id)[1].snapshot.superseded_by,'new')
})

test('生效区间按目录上下文留存，其他目录和全局正文版本不受影响', t => {
  const db = fixture(t)
  db.putMemory(memory('project'))
  const before = {entry:db.memory('project'),versions:[],validity:null}
  const after = {versions:['v2'],validity:{from:'2026-01-02',evidence:'验证报告'}}
  db.transaction(()=>db.revisions.annotate('project','C001',before,after,'验证报告'))
  db.transaction(()=>db.revisions.annotate('project','C001',{...before,...after},after,'重复确认'))
  const items = db.memoryRevisions('project','C001')
  assert.deepEqual(items.map(item=>item.kind),['baseline','updated'])
  assert.deepEqual(items[1].snapshot.validity,after.validity)
  assert.equal(items[1].reason,'验证报告')
  assert.deepEqual(db.memoryRevisions('project','C002'),[])
  assert.equal(db.memoryRevisions('project').length,1)
})

test('记忆修订读取旧库基线和明确替代链，历史正文需通过可见条目访问', async t => {
  const { ProjectMemory } = await import('../lib/project-memory.mjs')
  const { readMemoryHistory } = await import('../lib/reviews/memory-revision-history.mjs')
  const db = fixture(t)
  const service = Object.create(ProjectMemory.prototype)
  service.database = db
  service.workspace = () => ({storage:'native'})
  service.native = {overviewPages:()=>[{path:'native/new'}]}
  const old = memory('project',{id:'["studio","old"]',record:{id:'old',level:'project',status:'confirmed',scope:'旧口径'}})
  db.putMemory(old)
  db.db.exec('DELETE FROM memory_revisions')
  db.putMemory({...old,status:'superseded',record:{...old.record,superseded_by:'new'}})
  const next = memory('project',{id:'["studio","new"]',body:'新口径',record:{id:'new',level:'project',status:'confirmed'}})
  db.putMemory(next)
  const other = memory('project',{id:'["studio","other"]',project_id:'P002',
    record:{id:'other',level:'project',status:'confirmed',superseded_by:'new'}})
  db.putMemory({...other,status:'superseded'})
  const id = 'business:["studio","native/new"]'
  const result = readMemoryHistory(service,{id})
  assert.deepEqual(result.revisions.map(item=>[item.entry,item.kind]),[['new','published'],['old','superseded'],['old','baseline']])
  assert.equal(Object.hasOwn(result.revisions[0].snapshot,'body'),false)
  assert.equal(readMemoryHistory(service,{id,entry:'old',track:'memory',version:'1'}).revision.snapshot.body,'旧正文')
  assert.equal(readMemoryHistory(service,{id:'business:["studio","native/old"]',entry:'old',track:'memory',version:'1'}).revision.snapshot.body,'旧正文')
  assert.throws(()=>readMemoryHistory(service,{id,entry:'other',track:'memory',version:'1'}),/找不到/)
  assert.throws(()=>readMemoryHistory(service,{id:'business:["studio","native/old"]'}),/找不到/)
})

test('检索历史固定已命中记忆和实际加载画像的版号，旧记录不猜测', async t => {
  const {SearchHistory} = await import('../lib/recall/search-history.mjs')
  const {memoryRevisionInfo} = await import('../lib/reviews/memory-revision-history.mjs')
  const db = fixture(t)
  const history = new SearchHistory('.',db)
  const entry = memory('personal')
  db.putMemory(entry)
  const id = 'business:["personal","personal/personal"]'
  const hit = {id,title:entry.title,...memoryRevisionInfo(db,id)}
  db.putMemory({...entry,body:'新正文'})
  history.record({query:'首次报告',client:'web',scope:{kind:'global'},options:{},hits:[hit],
    profiles:[{name:'项目',profile:{scope:{workspace_id:'studio',project_id:'P001'},personal:[{revision_number:1,title:'项目背景'}]}}]})
  const [record] = history.rows()
  assert.equal(history.get(record.id).hits[0].revision_number,1)
  assert.equal(history.get(record.id).hits[0].revision_id,'["personal","memory",1]')
  assert.equal(history.loadProfiles(record)[0].profile.personal[0].revision_number,1)
  history.record({query:'旧引擎',client:'web',scope:{kind:'global'},options:{},hits:[{id:'ordinary:old',title:'旧条目'}]})
  assert.equal(history.rows().find(row=>row.query==='旧引擎').hits[0].revision_number,undefined)
})

test('评分后发现 SQLite 外部写入时，保留命中但省略不能确定的版号', async t=>{
  const {ProjectMemory} = await import('../lib/project-memory.mjs')
  const service=Object.create(ProjectMemory.prototype)
  const db=fixture(t)
  service.database=db
  service.captureApplicableProfiles=()=>[{name:'画像快照'}]
  const entry=memory('personal')
  db.putMemory(entry)
  const id='business:["personal","personal/personal"]'
  const result={hits:[{id,title:entry.title}],profile_access:[]}
  const before=db.dataVersion()
  db.dataVersion=()=>before+1
  assert.deepEqual(service.searchRevisionSnapshot(result,{},before),[])
  assert.equal(result.hits[0].revision_number,undefined)
  assert.equal(result.hits[0].title,entry.title)
})

test('逐行差异保留未修改行并标记增删，长正文有界', async () => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const source = readFileSync(new URL('../web/shared/memory-revision-view.js',import.meta.url),'utf8')
  const diff = runInNewContext(source+'\nmemoryRevisionDiff')
  assert.deepEqual(Array.from(diff('首行\r\n旧行\n尾行','首行\n新行\n尾行'),row=>row.kind),
    ['same','removed','added','same'])
  assert(diff('共用正文','共用正文').every(row=>row.kind==='same'))
  const removed='原行\n'.repeat(1200), added='新行\n'.repeat(1200)
  const result=diff(removed,added)
  assert.equal(result.filter(row=>row.kind==='removed').length,1200)
  assert.equal(result.filter(row=>row.kind==='added').length,1200)
})

test('空间记忆仅调整适用产品时仍保存一版', t => {
  const db = fixture(t)
  const entry = memory('workspace')
  db.putMemory({ ...entry,record:{ ...entry.record,target_scope:'all_products' } })
  db.putMemory({ ...entry,record:{ ...entry.record,target_scope:'selected_projects',targets:['P001'] } })
  assert.deepEqual(db.memoryRevisions(entry.id).map(({snapshot})=>[snapshot.target_scope,snapshot.targets]),
    [['all_products',[]],['selected_projects',['P001']]])
})


test('手动修订保留原证据、历史和异议，来源变化后画像需复核', async t => {
  const { ProjectMemory } = await import('../lib/project-memory.mjs')
  const { memoryRevisionDraft, submitMemoryRevision } = await import('../lib/reviews/manual-memory-revisions.mjs')
  const historyModule = await import('../lib/reviews/memory-revision-history.mjs')
  const { reviewQueue, reviewDecision } = await import('../lib/reviews/review-resources.mjs')
  const { ProfileSelections } = await import('../lib/profiles/profile-selections.mjs')
  const db = fixture(t)
  const service = Object.create(ProjectMemory.prototype)
  service.database = db
  service.workspace = () => ({storage:'native'})
  service.native = {
    metadata:()=>({projects:{P001:{}}}),
    overviewPages:()=>['original','peer','shared'].map(id=>({
      path:'native/'+id,level:id==='shared'?'company':'project',origin_project_id:'P001'
    })),
    personalPages:()=>db.personalKnowledge().map(item=>({...item,path:'personal/'+item.id}))
  }
  service.memoryReviewQueue = () => ({items:[]})
  service.profileSelections = new ProfileSelections('.',null,db)
  service.personalKnowledge = () => []

  const project = memory('project',{id:'["studio","original"]',record:{
    id:'original',level:'project',scope:'适用范围',concept_key:'shared-concept',review_status:'independent_reviewed',
    evidence_refs:['original.sql'],confirmed_at:'2026-01-01',task_id:'T1'
  }})
  const projectId='business:["studio","native/original"]'
  db.putMemory(project)
  const draft=memoryRevisionDraft(service,projectId)
  const input={id:projectId,expected_revision:draft.expected_revision,title:'修订标题',body:'更新后的口径',
    scope:'适用范围',reason:'核对了边界',evidence:'报告第 3 节'}
  assert.equal(submitMemoryRevision(service,input).status,'published')
  const [initial,updated]=db.memoryRevisions(project.id)
  assert.equal(initial.snapshot.body,'旧正文')
  assert.equal(updated.reason,'核对了边界')
  assert.equal(updated.snapshot.manual_revision.evidence,'报告第 3 节')
  assert.deepEqual(updated.snapshot.evidence_refs,['original.sql'])
  assert.equal(updated.snapshot.archive_id,initial.snapshot.archive_id)
  assert.equal(db.memory(project.id).record.review_status,'independent_reviewed')
  assert.throws(()=>submitMemoryRevision(service,input),/已更新/)

  db.putMemory({...project,id:'["studio","peer"]',record:{...project.record,id:'peer'}})
  const request={...input,body:'第三版口径',expected_revision:memoryRevisionDraft(service,projectId).expected_revision}
  const pending=submitMemoryRevision(service,request)
  assert.equal(pending.status,'pending')
  assert.equal(historyModule.memoryRevisionInfo(db,projectId,{pending:true}).revision_number,2)
  assert.equal(historyModule.memoryRevisionInfo(db,projectId,{pending:true}).pending_revision_number,3)
  assert.equal(historyModule.memoryRevisionInfo(db,projectId).pending_revision_number,undefined)
  assert.deepEqual(submitMemoryRevision(service,request),pending)
  assert.equal(db.memory(project.id).body,input.body)
  assert.equal(reviewQueue(service,{kind:'conflict',workspace_id:'other'},true).items.length,0)
  const [row]=reviewQueue(service,{kind:'conflict',workspace_id:'studio',project_id:'P001'},true).items
  const decision={review_id:row.review_id,decision:'coexist',confirmation_ref:'并存已核对'}
  assert.throws(()=>reviewDecision(service,decision,false,{isAdmin:true}),/不允许/)
  assert.equal(reviewDecision(service,decision,true,{isAdmin:true}).status,'confirmed')
  assert.equal(db.memory(project.id).body,request.body)
  assert.equal(historyModule.memoryRevisionInfo(db,projectId,{pending:true}).revision_number,3)
  assert.equal(historyModule.memoryRevisionInfo(db,projectId,{pending:true}).pending_revision_number,undefined)
  assert.equal(db.memory('["studio","peer"]').body,'旧正文')

  for (const [id,entry] of [
    ['business:["studio","native/shared"]',memory('workspace',{id:'["studio","shared"]',record:{
      id:'shared',level:'company',scope:'适用范围',confirmed_at:'2026-01-01'
    }})],
    ['business:["personal","personal/method"]',memory('personal',{id:'method',record:{
      id:'method',level:'personal',scope:'适用范围',confirmed_at:'2026-01-01'
    }})]
  ]) {
    db.putMemory(entry)
    if (entry.owner_level==='personal') {
      const [profile]=service.personalMemoryProfileEntries()
      service.setPersonalProfile({id:profile.id,enabled:true,expected_revision:profile.source.revision})
      assert.equal(service.personalMemoryProfileEntries()[0].selected,true)
      assert.equal(service.personalProfile().items[0].revision_number,1)
      assert.equal(service.personalProfile().items[0].source.revision_number,1)
    }
    assert.equal(submitMemoryRevision(service,{...input,id,expected_revision:memoryRevisionDraft(service,id).expected_revision}).status,'published')
    if (entry.owner_level==='personal') {
      const [stale] = service.personalMemoryProfileEntries()
      assert.equal(stale.state,'stale')
      assert.equal(stale.revision_number,1)
      assert.equal(stale.source.revision_number,2)
      assert.equal(stale.selected_snapshot.revision_number,1)
      assert.deepEqual(service.personalProfile().items,[])
      service.setPersonalProfile({id:stale.id,enabled:true,expected_revision:stale.source.revision})
      assert.equal(service.personalProfile().items[0].revision_number,2)
      assert.equal(service.personalProfile().items[0].source.revision_number,2)
    }
  }
})

test('空间画像复用记忆修订读取，保留旧正文且支持相邻版本对比', async t => {
  const { ProjectMemory } = await import('../lib/project-memory.mjs')
  const { readMemoryHistory } = await import('../lib/reviews/memory-revision-history.mjs')
  const database = fixture(t)
  const service = Object.create(ProjectMemory.prototype)
  service.database = database
  service.workspace = () => ({storage:'native'})
  const old = service.createAuthoredProfile({layer:'workspace',workspace_id:'studio',
    title:'报告模板',text:'保留目录\n原件 v005',enabled:true})
  const updated = service.updateAuthoredProfile({profile_id:old.id,expected_revision:old.revision,
    text:'保留目录\n原件 v006\n新增指标口径'})
  const exact = service.authoredProfileRevisions(old.id).revisions
  assert.deepEqual(exact.map(row=>row.revision_number),[2,1])
  assert.deepEqual(exact.map(row=>row.revision),[updated.revision,old.revision])

  const {supported,revisions} = readMemoryHistory(service,{id:old.id})
  assert.equal(supported,true)
  assert.deepEqual(revisions.map(row=>[row.entry,row.track,row.version,row.kind,row.current]),
    [[old.id,'profile',2,'updated',true],[old.id,'profile',1,'published',false]])
  assert.equal(Object.hasOwn(revisions[0].snapshot,'body'),false)
  assert.equal(revisions[0].snapshot.target_scope,'all_projects')
  const compared = readMemoryHistory(service,{id:old.id,entry:old.id,track:'profile',version:'2'})
  assert.equal(compared.revision.snapshot.body,'保留目录\n原件 v006\n新增指标口径')
  assert.equal(compared.revision.snapshot.enabled,true)
  assert.equal(compared.previous.snapshot.body,'保留目录\n原件 v005')
  assert.equal(readMemoryHistory(service,{id:old.id,entry:old.id,track:'profile',version:'1'}).previous,null)
  assert.throws(()=>readMemoryHistory(service,{id:old.id,entry:'another',track:'profile',version:'2'}),/找不到/)
  assert.deepEqual(readMemoryHistory(service,{id:'unknown'}),{supported:false,revisions:[]})
  assert.deepEqual(service.authoredProfileRevisions(old.id).revisions,exact)
})

test('Wiki 补证必须先审核，原文变动后不能发布旧建议',async t=>{
  const {suggestWikiRevision,decideManualRevision}=await import('../lib/reviews/manual-memory-revisions.mjs')
  const database=fixture(t)
  const service={database}
  const ref=id=>'business:'+JSON.stringify(['personal','personal/'+id])
  const source=memory('personal',{id:'peer',body:'按事件统计'})
  database.putMemory(memory('personal'))
  database.putMemory(source)
  const suggest=()=>suggestWikiRevision(service,ref('personal'),ref('peer'),'按事件统计','分子')
  const result=suggest()
  assert.equal(result.status,'pending')
  assert.equal(database.memory('personal').body,'旧正文')
  assert.equal(suggest(),undefined)
  const decide=(id,decision)=>decideManualRevision(service,{id,decision,confirmation_ref:'管理员确认'})
  database.putMemory({...source,body:'按人数统计'})
  assert.throws(()=>decide(result.id,'coexist'),/补证原文已变化/)
  decide(result.id,'reject')
  database.putMemory(source)
  decide(suggest().id,'coexist')
  assert.equal(database.memoryRevisions('personal').length,2)
  assert.ok(database.memory('personal').body.endsWith('按事件统计'))
})

test('两次独立缺口经完整性巡检进入管理员修订，不自动发布',async t=>{
  const {directoryInventory,directoryKey,directorySnapshot,publishDirectory}=await import('../lib/wiki/project-directory.mjs')
  const {recordWikiFeedback,wikiPriorityCandidates}=await import('../lib/wiki/wiki-inspection-priority.mjs')
  const {maintainDirectories}=await import('../lib/wiki/directory-inspection.mjs')
  const {manualRevisionReviews}=await import('../lib/reviews/manual-memory-revisions.mjs')
  const database=fixture(t),values=new Map()
  database.putMemory(memory('personal'))
  database.putMemory(memory('personal',{id:'peer',body:'按实际展示事件统计',title:'补充依据'}))
  const service={database,native:{personalPages:()=>['personal','peer'].map(id=>{
    const row=database.memory(id)
    return {path:'personal/'+id,title:row.title,definition:row.body,scope:row.record.scope}
  })},personalKnowledge:()=>[],configRecord:(k,id)=>structuredClone(values.get(id)),
    saveConfigRecord:(k,id,value)=>values.set(id,structuredClone(value)),
    inspectionModel:{recallEvidence:async job=>{
      assert.match(job.instruction,/知识完整性检查/)
      return {status:'ok',reply:{findings:[],supplement:{id:'personal/peer',quote:'S2.1'}}}
    }}}
  values.set('ai-directory-settings',{enabled:true,inspection:true,scopes:[{}]})
  const pages=directoryInventory(service,{})
  const items=pages.map(p=>({...p,topic:'展示事件',summary:p.title,quote:p.body}))
  publishDirectory(service,{},directorySnapshot({},items),null)
  const target=items.find(row=>row.id==='personal/personal')
  const evidence={status:'partial',claims:[{required:true,status:'missing',gap:'缺少分子'}],
    trace:{reads:[{path:target.id,version:target.version}]}}
  for(const task of ['A','B'])recordWikiFeedback(service,{task,scope:{},query:'旧标题如何统计',pages,
    summaries:new Map(items.map(item=>[item.id,item])),evidence})
  assert.equal(wikiPriorityCandidates(service,Date.now()).length,1)
  await maintainDirectories(service,Date.now()+100)
  assert.equal(database.memory('personal').body,'旧正文')
  const [row]=manualRevisionReviews(service,{status:'pending'})
  assert.ok(row?.wikiSource?.quote.includes('实际展示事件'))
  assert.equal(values.get(directoryKey({})+'/inspection').cursor,0)
})
