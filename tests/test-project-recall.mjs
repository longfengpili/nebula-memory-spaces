import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { globalRecall } from '../lib/recall/global-recall.mjs'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { projectRecallIntent } from '../lib/recall/project-recall.mjs'
import { readRecallSettings } from '../lib/recall/recall-settings.mjs'

import { reviewDecision, reviewQueue } from '../lib/reviews/review-resources.mjs'

function setup(t, { sqlite = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-project-recall-'))
  const directory = path.join(root, 'spaces')
  if (sqlite) MemoryDatabase.prepare(directory).close()
  const service = new ProjectMemory(directory)
  t.after(() => {
    service.database?.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const workspace_id = 'studio'
  const project_id = 'P001'
  const context_id = 'C001'
  const scope = { workspace_id, project_id, context_id, layered: true }
  const platform = path.join(root, 'platform')
  const projects = ['C001', 'C002'].map(context_id => {
    const work_directory = path.join(platform, context_id)
    const project_path = path.join(work_directory, '.data-agent')
    fs.mkdirSync(project_path, { recursive: true })
    fs.writeFileSync(path.join(project_path, 'memory-binding.json'), JSON.stringify({
      schema_version: 1, project_id, context_id, nebula: { workspace_id, port: 8898 }
    }))
    return { work_directory, project_path }
  })
  fs.writeFileSync(path.join(platform, 'project-index.json'), JSON.stringify({ schema_version: 1, projects }))
  service.createWorkspace({ workspace_id, name: workspace_id, storage: 'native' })
  for (const { work_directory } of projects) service.registerDataAgent({ data_agent_root: platform, work_directory })
  const file = service.native.file(workspace_id)
  const page = (id, title, note = {}) => ({
    id, title, concept_key: id, definition: '归档口径', scope: '漏斗业务',
    project_id, context_id, status: 'confirmed', level: 'project',
    confirmed_at: '2025-01-01T10:00:00Z', confirmation_ref: '测试依据', ...note
  })
  const items = [
    page('funnel', '关卡到达人数', { definition: '匹配专用词' }),
    page('denominator', '分母校验规则', { sources: ['funnel'] }),
    page('observation', '观察窗', { sources: ['denominator'] }),
    page('third', '三跳条目', { sources: ['observation'] }),
    page('hidden', '隔离目录内容', { context_id: 'C002', sources: ['funnel'] }),
    page('behind-hidden', '不可见路径后的条目', { sources: ['hidden'] }),
    page('pending', '待确认关系', { status:'pending', sources: ['funnel'] }),
    page('metric-old', '旧留存统计', { concept_key:'metric', definition: '旧版口径' }),
    page('metric-new', '新留存统计', {
      concept_key:'metric', definition: '新版口径', confirmed_at: '2025-02-02T10:00:00Z'
    }),
    page('unversioned', '留存统计无版本标记'),
    page('profile', '分析固定背景')
  ]
  if (sqlite) service.native.save(workspace_id,{ ...service.native.load(workspace_id), items })
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ policies:{}, types:{}, links:[], items }))
  }
  service.annotate({ ...scope, path:'native/metric-old', versions:['1.0.5'] })
  service.annotate({ ...scope, path:'native/metric-new', versions:['1.0.6'] })
  service.annotate({ ...scope, path:'native/profile', project_profile:true })
  return { service, scope, file }
}

test('全局同一空间的检索和补查共用标注，下一次检索读取其他连接提交的更新', t=>{
  const { service,scope } = setup(t,{sqlite:true})
  const path = 'native/funnel'
  service.annotate({ ...scope,path,aliases:['北斗归因'] })
  const lookup = t.mock.method(service.database,'records')
  const reads = () => lookup.mock.calls.filter(({arguments:args})=>
    args[0]==='context_annotations' && args[1]===scope.workspace_id).length
  const search = query => globalRecall(service,{ query,limit:10,preferences:{...readRecallSettings(service),graph:false,weak_retry:true},
    intent:projectRecallIntent({query}),graphConfig:{},sourceVisible:()=>true })
  assert.equal(search('北斗归因').hits[0]?.title,'关卡到达人数')
  assert.equal(reads(),1)
  lookup.mock.resetCalls()
  assert.ok(search('两个实验组对比均值，试验前要收集哪些参数？').query_analysis?.weak_retry?.queries.length)
  assert.equal(reads(),1)

  const writer = new ProjectMemory(service.root)
  try {
    writer.annotate({ ...scope,path,aliases:['星河核验'] })
    const { workspace_id,project_id,context_id } = scope
    const filename = createHash('sha256').update(path).digest('hex')
    const data = writer.database.readRecord('context_annotations',workspace_id,project_id+'_'+context_id+'/'+filename)
    writer.database.writeRecord('context_annotations',workspace_id,project_id+'_C002/'+filename,
      {...data,aliases:['流星预案']})

    assert.equal(search('星河核验').hits[0]?.title,'关卡到达人数')
    assert.equal(search('北斗归因').hits.length,0)
    assert.equal(search('流星预案').hits.length,0)
    const state = writer.native.load(workspace_id)
    const items = state.items.map(row=>row.id==='funnel' ? {...row,definition:'替换后的统计正文'} : row)
    writer.native.save(workspace_id,{...state,items})
    assert.equal(search('星河核验').hits.length,0)
    assert.equal(search('关卡到达人数').hits[0]?.excerpt,'替换后的统计正文')
  }
  finally { writer.database.close() }
})

test('全局热关系扩散复用已核验的反向邻居，并在关系或归档更新后立即刷新', t=>{
  const { service,scope } = setup(t,{sqlite:true})
  const id = key => 'business:' + JSON.stringify([scope.workspace_id,'native/'+key])
  const seed = id('funnel'), first = id('denominator'), second = id('observation')
  const reverse = { from:first,to:seed,type:'reference' }
  const next = { from:second,to:first,type:'same' }
  service.relations.write([reverse,next])
  const file = path.join(service.root,'图验证.md')
  fs.writeFileSync(file,'归档原件')
  const archive = 'source-archive:S000097:v001'
  service.sourceArchive.save({id:'S000097',version:'v001',title:'辅助证据',scope,
    files:[{source:file,name:'图验证.md'}]})
  service.sourceArchive.setChatSummary(archive,'辅助记录暂未附带来源链接。')

  const lookup = t.mock.method(service,'catalogOverview')
  const bodies = t.mock.method(service.database,'memoriesInWorkspace')
  const bindings = t.mock.method(service.database.relationMaintenance,'aiBindings')
  const query = '匹配专用词'
  const search = updatedAfter => globalRecall(service,{query,limit:5,preferences:{...readRecallSettings(service),graph:true,graph_hops:2},
    intent:projectRecallIntent({query}),graphConfig:{},updatedAfter,sourceVisible:service.sourceVisibility()})
  const firstResult = search()
  assert.deepEqual(firstResult.recall.graph.find(row=>row.id===second)?.graph_path,[seed,first,second])
  assert.deepEqual(firstResult.recall.graph.map(row=>row.id),[first,second])
  assert.equal(bodies.mock.calls.filter(({arguments:args})=>args[0]===scope.workspace_id).length,1)
  service.database.writeRecord('search_history','','graph-warmup',{
    id:'graph-warmup',at:'2026-01-01T00:00:00Z',scope:{kind:'all'},query,status:'hit'
  })
  service.recordSpaceSearch(scope.workspace_id)
  assert.deepEqual(search(),firstResult)
  assert.equal(lookup.mock.callCount(),1)
  assert.equal(bindings.mock.callCount(),0)
  assert.deepEqual(search('2024-01-01').recall.graph,firstResult.recall.graph)

  const writer = new ProjectMemory(service.root)
  try {
    writer.sourceArchive.setChatSummary(archive,'验核来源 [口径](/memories?memory='+encodeURIComponent(seed)+')')
    assert.deepEqual(search().recall.graph.find(row=>row.id===archive)?.graph_path,[seed,archive])
    writer.relations.write([{from:second,to:seed,type:'difference'}])
    const revised = search().recall.graph
    assert.deepEqual(revised.find(row=>row.id===second)?.graph_path,[seed,second])
    assert.ok(!revised.some(row=>row.id===first))
  } finally { writer.database.close() }
})

test('全库大量命中按空间读取正文，并保留每个空间完整的 BM25F 候选', t=>{
  const { service } = setup(t,{sqlite:true})
  const database = service.database
  const workspaces = ['large-a','large-b']
  const title = '光谱信号校准'
  const query = title
  const clock = '2026-01-01T00:00:00Z'
  for (const workspace_id of workspaces) {
    service.createWorkspace({workspace_id,name:workspace_id,storage:'native'})
    database.transaction(()=>{
      for (let i=0;i<520;i++) {
        const id = 'spectrum-'+i
        const record = {id,title,definition:i<518 ? '基线校准范围' : '校准范围与信号复核',scope:'实验验证',
          concept_key:id,level:'project',project_id:'P001',status:'confirmed',confirmed_at:clock}
        database.putMemory({id:JSON.stringify([workspace_id,id]),record_id:id,owner_level:'project',entry_type:'memory',
          workspace_id,project_id:'P001',title,body:record.definition,status:'published',updated_at:clock,record})
      }
    })
  }
  const calls = t.mock.method(database,'entriesById')
  const complete = t.mock.method(service,'searchPages')
  const result = service.globalBusinessRecall(query,5,undefined,{...readRecallSettings(service),bm25f:true})
  assert.deepEqual(calls.mock.calls.map(({arguments:[ids]})=>[...ids].length),[520,520])
  assert.deepEqual(complete.mock.calls.map(({arguments:[,,collection]})=>collection.pages.length),[520,520])
  assert.deepEqual(result.batches.map(batch=>batch.hits[0].workspace_id),workspaces)
  assert.ok(result.batches.every(batch=>batch.hits.length===5 && batch.recall.lexical.length===5))
  const writer = new ProjectMemory(service.root)
  const search = service.searchPages.bind(service)
  let withdrawn = false
  t.mock.method(service,'searchPages',(input,context,collection)=>{
    if (!withdrawn && context.scope.workspace_id===workspaces[0]) {
      writer.database.db.prepare("UPDATE memory_entries SET status='superseded' WHERE workspace_id=?").run(workspaces[1])
      withdrawn = true
    }
    return search(input,context,collection)
  })
  try {
    assert.deepEqual(service.globalBusinessRecall(query).batches.map(batch=>batch.hits[0].workspace_id),[workspaces[0]])
  } finally { writer.database.close() }
})

test('目录撤回后全局热关系图不再经过失去来源的空间记忆', t=>{
  const { service,scope } = setup(t,{sqlite:true})
  const { workspace_id } = scope
  const state = service.native.load(workspace_id)
  const company = {id:'promoted-note',level:'company',status:'confirmed',confirmed_at:'2025-01-01T10:00:00Z',
    title:'共享证据',scope:'全部项目',definition:'独立的证据条目',concept_key:'promoted-note',
    submission_source:'inspection_promotion',target_scope:'all_projects',promotion_sources:['funnel']}
  service.native.save(workspace_id,{...state,projects:{...state.projects,[scope.project_id]:{name:'演示项目'}},
    items:[...state.items,company]})
  const id = key => 'business:' + JSON.stringify([workspace_id,'native/'+key])
  service.relations.write([{from:id('promoted-note'),to:id('funnel'),type:'reference'}])
  const lookup = t.mock.method(service,'catalogOverview')
  const query = '匹配专用词'
  const search = () => globalRecall(service,{query,limit:5,preferences:{...readRecallSettings(service),graph:true},
    intent:projectRecallIntent({query}),graphConfig:{},sourceVisible:service.sourceVisibility()})
  assert.ok(search().recall.graph.some(item=>item.id===id('promoted-note')))
  assert.ok(search().recall.graph.some(item=>item.id===id('promoted-note')))
  assert.equal(lookup.mock.callCount(),1)
  const binding = service.bindings(workspace_id).find(row=>row.context_id===scope.context_id)
  const bindingFile = path.join(binding.work_directory,'.data-agent','memory-binding.json')
  const originalBinding = fs.readFileSync(bindingFile)
  fs.writeFileSync(bindingFile,JSON.stringify({schema_version:2,active:null}))
  const after = search()
  assert.ok(!after.hits.some(item=>item.id===id('promoted-note')))
  assert.ok(!after.recall.graph.some(item=>item.graph_path.includes(id('promoted-note'))))
  assert.equal(lookup.mock.callCount(),2)
  fs.writeFileSync(bindingFile,originalBinding)
  assert.ok(search().recall.graph.some(item=>item.id===id('promoted-note')))
  assert.equal(lookup.mock.callCount(),3)
})

test('构图中有其他连接提交关系时，重新读取后返回新路径', t=>{
  const { service,scope } = setup(t,{sqlite:true})
  const id = key => 'business:' + JSON.stringify([scope.workspace_id,'native/'+key])
  const seed = id('funnel'), old = id('denominator'), fresh = id('observation')
  service.relations.write([{from:old,to:seed,type:'reference'}])
  const writer = new ProjectMemory(service.root)
  writer.database.db.exec('PRAGMA busy_timeout=0')
  let pending = true
  const draw = service.catalogOverview
  const lookup = t.mock.method(service,'catalogOverview',function(...args){
    const result = draw.apply(this,args)
    if (pending) {
      pending = false
      writer.relations.write([{from:fresh,to:seed,type:'difference'}])
    }
    return result
  })
  const query = '匹配专用词'
  try {
    const result = globalRecall(service,{query,limit:5,preferences:{...readRecallSettings(service),graph:true},
      intent:projectRecallIntent({query}),graphConfig:{},sourceVisible:service.sourceVisibility()})
    assert.deepEqual(result.recall.graph.map(item=>item.id),[fresh])
    assert.equal(lookup.mock.callCount(),2)
  } finally { writer.database.close() }
})

test('生效日期登记跟随记忆修订，支持更新与清除', t=>{
  const { service, scope } = setup(t)
  const path = 'native/metric-old'
  const validity = { from:'2026-09-01', to:'2026-10-01', evidence:'审批记录 A' }
  service.annotate({ ...scope,path,validity })
  service.annotate({ ...scope,path,aliases:['历史留存'] })
  const query = '截至 2026 年 9 月 1 日 留存统计'
  assert.deepEqual(service.overviewSearch({workspace_id:scope.workspace_id,project_id:scope.project_id,query})
    .hits.map(hit=>hit.path),[path])
  assert.deepEqual(service.search({ ...scope,query,updated_after:'2026-01-01' }).hits,[])
  service.annotate({ ...scope,path,validity:null })
  assert.equal(service.search({ ...scope,query }).hits.length,0)
  assert.throws(()=>service.annotate({ ...scope,path,validity:{ from:'2026-09-01' } }),/依据/)
})

test('原生业务默认按批准关系扩散至两跳，且不途经不可见节点', t => {
  const { service, scope, file } = setup(t)
  const bytes = fs.readFileSync(file, 'utf8')
  const result = service.search({ ...scope, query:'匹配专用词', top_k:1 })
  assert.deepEqual(result.hits.map(hit => hit.path), ['native/funnel'])
  assert.deepEqual(result.profile.items.map(hit => hit.path), ['native/profile'])
  assert.deepEqual(result.recall.lexical.map(hit => hit.path), ['native/funnel'])
  assert.deepEqual(result.recall.time, [])
  assert.deepEqual(result.recall.graph, [])
  assert.deepEqual(result.recall.profile.map(hit => hit.path), ['native/profile'])
  const detailed = service.search({ ...scope, query:'匹配专用词' })
  const expanded = detailed.hits
  assert.deepEqual(expanded.map(hit => hit.path), ['native/funnel', 'native/denominator', 'native/hidden', 'native/behind-hidden', 'native/observation'])
  assert.match(expanded.find(hit => hit.path === 'native/observation').reason, /关系.*2 跳/)
  const path = detailed.recall.graph.find(item=>item.path==='native/observation')
  assert.deepEqual(path.graph_path,['native/funnel','native/denominator','native/observation'])
  assert.deepEqual(path.graph_edges,['source','source'])
  const summary = service.searchHistory.list({}).items.find(item=>item.options.top_k===5)
  const history = service.searchHistory.get(summary.id)
  assert.deepEqual(history.recall.graph.find(item=>item.path==='native/observation').graph_edges,path.graph_edges)
  assert.ok(expanded.every(hit => !['native/pending', 'native/third'].includes(hit.path)))
  const project = { workspace_id:scope.workspace_id, project_id:scope.project_id }
  const aggregated = service.overviewSearch({ ...project, query:'隔离目录内容' })
  assert.equal(aggregated.hits[0].path, 'native/hidden')
  assert.equal(aggregated.hits[0].source_context_id, 'C002')
  const { batches:global } = service.globalBusinessRecall('隔离目录内容')
  assert.ok(global.flatMap(batch => batch.hits).some(hit => hit.title === '隔离目录内容' && hit.workspace_id === scope.workspace_id))
  assert.ok(!global.flatMap(batch => batch.hits).some(hit => hit.title === '待确认关系'))
  const directories = service.overviewSearch({ ...project, query:'匹配专用词', compare_directories:true }).directory_results
  assert.equal(directories.length, 2)
  for (const { directory, result } of directories) {
    assert.equal(directory, result.scope.context_id)
    assert.deepEqual(result, service.search({ ...result.scope, layered:true, query:'匹配专用词' }))
  }
  assert.equal(service.search({ ...scope, query:'隔离目录内容' }).hits[0].source_context_id, 'C002')
  const lexical = service.search({ ...scope, query:'匹配专用词', mode:'lexical' })
  assert.deepEqual(lexical.hits.map(hit => hit.path), ['native/funnel'])
  assert.deepEqual(fs.readFileSync(file, 'utf8'), bytes)
})

test('四路设置改变项目召回和明细，正式画像保持独立', t=>{
  const { service, scope } = setup(t)
  const settings = { bm25f:true, weak_retry:true, recent:true, graph:true, graph_hops:1, profiles:false }
  service.saveConfigRecord('recall-settings','current',settings,{replace:true})
  const result = service.search({ ...scope,query:'匹配专用词' })
  assert.equal(result.recall_run.time.recent,true)
  assert.equal(result.recall_run.graph.max_hops,1)
  assert.equal(result.recall_run.lexical.algorithm,'bm25f')
  assert(result.recall.graph.length)
  assert(result.recall.graph.every(item=>item.graph_path.length===2))
  assert(result.recall.graph.every(item=>item.graph_titles.length===2))
  assert.deepEqual(result.recall.profile,[])
  assert.equal(service.profile(scope).items.length,1)
  assert.equal(service.search({ ...scope,query:'匹配专用词',recent:false }).recall_run.time.recent,false)
})

test('分析问句提取主题后召回同项目的已确认漏斗口径', t => {
  const { service, scope, file } = setup(t)
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  const funnel = { ...state.items[0], title:'registration-level-funnel', scope:'注册同期群关卡漏斗' }
  state.items = [funnel, { ...funnel, id:'other-directory', context_id:'C002' }]
  fs.writeFileSync(file, JSON.stringify(state))

  const result = service.search({ ...scope, query:'如何进行漏斗分析' })
  assert.deepEqual(result.hits.map(hit => hit.path), ['native/funnel', 'native/other-directory'])
  assert.match(result.hits[0].reason, /提取主题：漏斗/)
  assert.deepEqual(service.search({ ...scope, query:'如何进行留存分析' }).hits, [])
})

test('指定版本严格筛选，最近收录单独启用且保留同概念冲突', t => {
  const { service, scope } = setup(t)
  const old = service.search({ ...scope, query:'留存统计 1.0.5' })
  assert.deepEqual(old.hits.map(hit => hit.path), ['native/metric-old'])
  assert.match(old.hits[0].reason, /适用版本：1.0.5/)
  assert.deepEqual(old.recall.time, [{ path:'native/metric-old', reason:'适用版本：1.0.5' }])
  const missing = service.search({ ...scope, query:'留存统计', version:'9.0.0' })
  assert.deepEqual(missing.hits, [])
  assert.ok(missing.version_unverified.some(hit => hit.path === 'native/unversioned'))
  assert.ok(missing.version_unverified.every(hit => hit.versions.length === 0))
  const latest = service.search({ ...scope, query:'最近收录的留存统计' })
  assert.equal(latest.hits[0].path, 'native/metric-new')
  assert.match(latest.hits[0].reason, /最近收录：2025-02-02/)
  assert.equal(latest.conflicts[0].concept_key, 'metric')
  const broad = service.search({ ...scope, query:'最近收录', top_k:1 })
  assert.equal(broad.hits[0].path, 'native/metric-new')
  assert.ok(!service.search({ ...scope, query:'留存统计' }).hits.some(hit => hit.reason.includes('最近收录')))
})

test('历史引文与补查原文固定读取时的修订，撤回后不可回读',async t=>{
  const {service,scope}=setup(t,{sqlite:true})
  const {recallWikiEvidence}=await import('../lib/recall/wiki-evidence.mjs')
  const {readMemoryHistory}=await import('../lib/reviews/memory-revision-history.mjs')
  const state=service.native.load(scope.workspace_id)
  state.projects={...state.projects,[scope.project_id]:{name:'补查项目',type:'product'}}
  state.types={...state.types,[scope.project_id]:'product'}
  service.native.save(scope.workspace_id,state)
  const args={...scope,query:'原问',fallback_terms:JSON.stringify(['匹配专用词'])}
  const hit=service.search({...scope,query:'匹配专用词'}).hits[0]
  service.inspectionModel={recallEvidence:async ({task,input})=>({status:'ok',reply:task==='recall_verify'
    ? {supported:true,gap:''} : {enough:true,answer:'漏斗业务使用匹配专用词',gap:'',
      cites:['匹配专用词','漏斗业务'].map(quote=>input.documents[0].paragraphs.find(p=>p.line===quote).ref)}})}
  const original=service.search(args,'data-agent',{evidenceRequest:()=> 'test-request'})
  assert.deepEqual(original.hits,[])
  const result=await recallWikiEvidence(service,args,original,{
    searchFallback:()=>({hits:[hit]}),
    readSource:row=>service.source({...scope,path:row.id}).text
  })
  const {id,token}=original.evidence_request
  assert.equal(service.searchHistory.saveEvidence(id,token,result.evidence),true)
  const {evidence}=service.searchHistory.get(id)
  assert.equal(evidence.status,'sufficient',JSON.stringify(evidence))
  // 原文先列适用范围，再列正文。历史回读应保持原文顺序，即便模型逆序返回。
  assert.equal(evidence.citations.length,2)
  const [scopeCitation,citation]=evidence.citations
  assert.equal(scopeCitation.quote,'漏斗业务')
  assert.equal(scopeCitation.revision_id,citation.revision_id)
  assert.equal(citation.quote,'匹配专用词')
  assert.equal(citation.revision_id,hit.revision_id)
  assert.equal(citation.revision_number,hit.revision_number)
  assert.equal(evidence.trace.reads[0].revision_id,citation.revision_id)
  const [entry,track,version]=JSON.parse(citation.revision_id)
  const current=service.database.memory(JSON.stringify([scope.workspace_id,entry]))
  const changed={...current,body:'修改后的正文',record:{...current.record,scope:'修改后的范围',definition:'修改后的正文'}}
  service.database.putMemory(changed)
  assert.match(service.source({...scope,path:hit.path}).text,/修改后的正文/)
  const read=()=>readMemoryHistory(service,{id:citation.id,entry,track,version})
  const {snapshot}=read().revision
  assert.equal(snapshot.body,citation.quote)
  assert.equal(snapshot.scope,scopeCitation.quote)
  service.database.putMemory({...changed,status:'pending'})
  assert.throws(read,/找不到/)
})

test('历史 Wiki 网页证据可以重新打开授权旧版原文',async t=>{
  const {service,scope}=setup(t,{sqlite:true})
  const {configureDirectory}=await import('../lib/wiki/project-directory.mjs')
  const {recallWikiEvidence}=await import('../lib/recall/wiki-evidence.mjs')
  const {workspace_id,project_id}=scope
  const project={workspace_id,project_id}
  const state=service.native.load(workspace_id)
  state.items.find(row=>row.id==='metric-old').superseded_by='metric-new'
  state.projects={...state.projects,[project_id]:{name:'历史口径项目',type:'product'}}
  state.types={...state.types,[project_id]:'product'}
  service.native.save(workspace_id,state)
  service.annotate({...scope,path:'native/metric-old',versions:['1.0.5'],
    validity:{from:'2025-01-01',to:'2025-02-01',evidence:'旧版审批'}})
  configureDirectory(service,{enabled:true,scopes:[project]})
  const args={...project,query:'留存统计',version:'1.0.5',as_of:'2025-01-30',layered:true,include_personal:false}
  const original=service.overviewSearch(args)
  assert.deepEqual(original.hits.map(hit=>hit.path),['native/metric-old'])
  service.inspectionModel={recallEvidence:async ({task,input})=>({status:'ok',reply:task==='recall_select'
    ? {id:null} : task==='recall_verify' ? {supported:true,gap:''} :
      {enough:true,answer:'旧版口径',gap:'',cites:[input.documents[0].paragraphs.at(-1).ref]}})}
  const result=await recallWikiEvidence(service,args,original,{
    visiblePages:()=>[...service.overviewSearchInputs(args).pages.values()],
    readSource:(row,id)=>service.memoryDocument({},{id,...row.source_request}).text
  })
  assert.equal(result.evidence.status,'sufficient')
  assert.equal(result.evidence.trace.reads.length,1)
  const [citation]=result.evidence.citations
  assert.equal(citation.quote,'旧版口径')
  assert.match(service.memoryDocument({},{id:citation.id,...citation.source_request}).text,/仅供历史复核/)
  assert.throws(()=>service.memoryDocument({},{id:citation.id,...citation.source_request,context_id:'C999'}),/项目绑定/)
})


test('星图按最近正式收录和最近空间检索去重展开，零命中也记录', t => {
  const { service, scope } = setup(t)
  service.createWorkspace({ workspace_id:'newer', name:'最近更新', storage:'native' })
  const file = service.native.file('newer')
  const original = JSON.parse(fs.readFileSync(service.native.file(scope.workspace_id), 'utf8'))
  const row = { ...original.items[0], id:'company-note', level:'company', confirmed_at:'2026-03-01T09:00:00Z' }
  const pending = { ...row, id:'waiting', status:'pending', confirmed_at:'2026-04-01T00:00:00Z' }
  fs.writeFileSync(file, JSON.stringify({ policies:{}, types:{}, links:[], items:[row, pending] }))
  const expanded = () => service.galaxies(service.catalogOverview({}).items).expanded
  assert.deepEqual(expanded(), ['newer'])
  const miss = service.search({ ...scope, query:'xyzzyunmatchable' })
  assert.equal(miss.hits.length, 0)
  assert.deepEqual(expanded(), ['newer', 'studio'])
  service.globalBusinessRecall('漏斗')
  assert.deepEqual(expanded(), ['newer', 'studio'])
  assert.throws(() => service.overviewSearch({ workspace_id:'newer', query:'' }), /查询/)
  assert.deepEqual(expanded(), ['newer', 'studio'])
  const zero = service.overviewSearch({ workspace_id:'newer', query:'xyzzyunmatchable' })
  assert.equal(zero.hits.length, 0)
  assert.deepEqual(expanded(), ['newer'])
})

test('自动记忆隔离冲突候选，替代需确认并保留旧版本可复算', t => {
  const { service, scope } = setup(t)
  const execute = (action, values) => service.workflow(action, { ...scope, ...values })
  service.management.setAutomatic({...scope,enabled:true})
  execute('authorize', { authorization_ref:'隔离验收授权' })
  const candidate = { project_id:scope.project_id, context_id:scope.context_id, task_id:'revised',
    concept_key:'metric', scope:'漏斗业务', definition:'正式改用新分母', review_status:'self_checked',
    evidence_refs:['result.md'], review_ref:'result.md' }
  const out = execute('capture', { items:[candidate, { ...candidate, concept_key:'unrelated', definition:'全新口径' }] })
  assert.equal(out.published, 1)
  assert.equal(out.pending_conflicts.length, 1)
  const pending = execute('candidates', {}).items.find(item => item.requires_conflict_review)
  const id = pending.id
  const [conflict] = reviewQueue(service,{...scope,kind:'conflict'},false).items
  assert.deepEqual(conflict.allowed_actions,['coexist','replace','reject'])
  assert.throws(()=>reviewDecision(service,{review_id:conflict.review_id,decision:'confirm'},false,{isAdmin:true}),/不允许/)
  const proposed = execute('submit-note',{title:'独立规则',concept_key:'test-note',applicability:'测试',text:'独立口径'})
  const project = reviewQueue(service,{...scope,kind:'project'},false).items.find(row=>row.id===proposed.id)
  const reject = {review_id:project.review_id,decision:'reject',confirmation_ref:'本次不收录'}
  assert.throws(()=>reviewDecision(service,{...reject,decision:'unexpected'},false,{isAdmin:true}),/不允许/)
  assert.throws(()=>reviewDecision(service,{...reject,context_id:'C002'},false,{isAdmin:true}),/范围/)
  assert.equal(reviewDecision(service,reject,false,{isAdmin:true}).result.status,'rejected')
  assert.equal(reviewDecision(service,reject,false,{isAdmin:true}).result.status,'rejected')
  assert.throws(()=>reviewDecision(service,{...reject,decision:'confirm'},false,{isAdmin:true}),/不允许/)
  assert.deepEqual(pending.conflicts.map(item => item.id).sort(), ['metric-new', 'metric-old'])
  assert.ok(!service.search({ ...scope, query:'正式改用新分母' }).hits.some(hit => hit.path === 'native/' + id))
  assert.throws(() => execute('confirm', { id, title:'修订留存', confirmation_ref:'旧接口' }), /冲突/)
  const confirm = { id, title:'修订留存', confirmation_ref:'用户确认', decision:'replace' }
  assert.throws(() => execute('resolve-conflict', { ...confirm, expected_conflict_ids:['metric-old'] }), /变化/)
  reviewDecision(service,{...confirm,review_id:conflict.review_id,expected_conflict_ids:['metric-old','metric-new']},false,{isAdmin:true})
  assert.ok(service.search({ ...scope, query:'留存' }).hits.every(hit => !['native/metric-old','native/metric-new'].includes(hit.path)))
  assert.ok(service.search({ ...scope, query:'留存', version:'1.0.5' }).hits.some(hit => hit.path === 'native/metric-old'))
  assert.match(service.source({ ...scope, path:'native/metric-old' }).text, /已被替代/)
  assert.ok(!service.diagram().nodes.some(node => node.business?.path === 'native/metric-old'))

  const more = { ...candidate, task_id:'difference', definition:'第三套分母' }
  assert.equal(execute('capture', { items:[more] }).published, 0)
  const next = execute('candidates', {}).items.find(item => item.requires_conflict_review)
  execute('resolve-conflict', { id:next.id, decision:'reject', confirmation_ref:'暂不收录' })
  assert.equal(execute('capture', { items:[more] }).published, 0)
  assert.ok(!execute('candidates', {}).items.some(item => item.requires_conflict_review))
})

test('同一项目不同目录的冲突须确认，并存保留各目录口径', t => {
  const { service, scope } = setup(t)
  const target = { ...scope, context_id:'C002' }
  const execute = (action, values) => service.workflow(action, { ...target, ...values })
  service.management.setAutomatic({...scope,enabled:true})
  execute('authorize', { authorization_ref:'隔离验收授权' })
  const row = { project_id:target.project_id, context_id:target.context_id,
    task_id:'cross-context', concept_key:'metric', scope:'另一目录指标口径',
    definition:'另一目录使用进关用户', review_status:'self_checked', evidence_refs:['result.md'], review_ref:'result.md' }
  assert.equal(execute('capture', { items:[row] }).published, 0)
  const [pending] = execute('candidates', {}).items
  assert.equal(pending.replace_available, false)
  const payload = { id:pending.id, title:'目录专用留存口径', confirmation_ref:'用户明确确认不同目录并存',
    expected_conflict_ids:pending.conflicts.map(item => item.id) }
  assert.throws(() => execute('resolve-conflict', { ...payload, decision:'replace' }), /当前业务目录/)
  execute('resolve-conflict', { ...payload, decision:'coexist' })
  assert.equal(service.search({ ...target, query:'目录专用留存' }).hits[0].task_id, 'cross-context')
  assert.ok(service.search({ ...scope, query:'留存' }).hits.some(hit => hit.path === 'native/metric-old'))
  assert.ok(service.overviewSearch({ workspace_id:scope.workspace_id, project_id:scope.project_id,
    query:'留存' }).conflicts.some(conflict => conflict.concept_key === 'metric'))
})

test('项目默认检索个人方法并保留业务范围，支持跨层关联和原文', t => {
  const { service, scope, file } = setup(t)
  const note = path.join(path.dirname(file), 'method.md')
  fs.writeFileSync(note, '# 事件缺失推断方法\n用观测事件识别实际到达和推断到达。')
  service.sourceArchive.save({
    id:'S000010', version:'v001', title:'事件缺失推断方法',
    files:[{ source:note, name:'method.md' }],
    legacy:{ kind:'published_wiki', origin:'wiki/method.md', status:'published', references:[] }
  })
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.items[0].definition += '。另有事件缺失推断方法。'
  fs.writeFileSync(file, JSON.stringify(state))
  const archive = 'source-archive:S000010:v001'
  const project = 'business:' + JSON.stringify([scope.workspace_id, 'native/funnel'])
  const hidden = 'business:' + JSON.stringify([scope.workspace_id, 'native/hidden'])
  const records = service.catalogOverview({}, true).records
  service.relations.confirm(records, { from:project, to:archive, type:'reference' })
  service.relations.confirm(records, { from:archive, to:hidden, type:'related' })

  const definition = service.search({ ...scope, query:'关卡到达人数', top_k:10 })
  assert.equal(definition.hits[0].path, 'native/funnel')
  assert.ok(definition.recall.graph.some(hit => hit.path === archive))
  assert.ok(definition.hits.some(hit => hit.path === 'native/hidden' && hit.source_context_id === 'C002'))
  const method = service.search({ ...scope, query:'事件缺失推断方法' })
  assert.equal(method.hits[0].path, archive)
  assert.equal(method.hits[0].level, 'personal_knowledge')
  assert.equal(method.hits[0].usage, 'method_reference')
  assert.match(service.source({ ...scope, path:archive }).text, /区分|识别/)
  assert.throws(() => service.source({ ...scope, path:archive, include_personal:false }), /可用记忆/)
  assert.ok(!service.search({ ...scope, query:'事件缺失推断方法', include_personal:false })
    .hits.some(hit => hit.path === archive))
  assert.ok(service.search({ ...scope, query:'事件缺失推断方法', mode:'lexical' })
    .hits.some(hit => hit.path === archive))
})

test('旧目录离线后同项目新绑定仍能检索已确认记忆和原文', t => {
  const { service, scope, file } = setup(t)
  const prior = service.bindings(scope.workspace_id).find(row => row.context_id === scope.context_id)
  const working = { ...scope, context_id:'C002' }
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.items.find(row => row.id === 'funnel').task_id = 'offline-delivery'
  state.items.push({
    ...state.items[0], id:'isolated-project', project_id:'P002', title:'跨项目专用口径'
  })
  fs.writeFileSync(file, JSON.stringify(state))
  fs.unlinkSync(path.join(prior.work_directory, '.data-agent', 'memory-binding.json'))
  assert.throws(() => service.search({ ...scope, query:'关卡到达人数' }), /绑定|登记/)

  const result = service.search({ ...working, query:'关卡到达人数' })
  assert.equal(result.hits[0].path, 'native/funnel')
  assert.equal(result.hits[0].source_context_id, 'C001')
  const original = service.source({ ...working, path:'native/funnel' })
  assert.match(original.text, /关卡到达人数/)
  assert.equal(original.source_context_id, 'C001')
  assert.equal(original.evidence_status, 'origin_unavailable')
  assert.equal(original.archive_id, undefined)

  const overview = service.overviewSearch({
    workspace_id:scope.workspace_id, project_id:scope.project_id, query:'关卡到达人数'
  })
  assert.equal(overview.hits[0].source_context_id, 'C001')
  assert.equal(overview.hits[0].access_context_id, 'C002')
  assert.throws(() => service.source({ ...working, path:'native/isolated-project' }), /可用记忆/)
  assert.throws(() => service.source({ ...working, path:'native/pending' }), /可用记忆/)
})

test('换机时经确认可替换无有效绑定的平台安装路径', t => {
  const { service, scope } = setup(t)
  const platform = path.join(path.dirname(service.root), 'new-platform')
  const work = path.join(platform, 'new-work')
  const record = path.join(work, '.data-agent')
  fs.mkdirSync(record, { recursive:true })
  const project_id = scope.project_id
  const context_id = 'C003'
  const connection = { workspace_id:scope.workspace_id, port:8898 }
  fs.writeFileSync(path.join(record, 'memory-binding.json'), JSON.stringify({
    schema_version:1, project_id, context_id, nebula:connection
  }))
  fs.writeFileSync(path.join(platform, 'project-index.json'), JSON.stringify({
    schema_version:1, projects:[{ work_directory:work, project_path:record }]
  }))
  const input = { data_agent_root:platform, work_directory:work, storage:'native' }
  assert.throws(() => service.registerDataAgent(input), /已有其他/)
  assert.throws(() => service.registerDataAgent({ ...input, reattach_platform:true }), /有效绑定/)
  for (const old of service.bindings(scope.workspace_id)) {
    fs.unlinkSync(path.join(old.work_directory, '.data-agent', 'memory-binding.json'))
  }
  const registration = service.registerDataAgent({ ...input, reattach_platform:true })
  assert.deepEqual(registration, { workspace_id:scope.workspace_id, project_id, context_id })
  assert.equal(service.bindings(scope.workspace_id).find(row => row.context_id === context_id).data_agent_root, platform)
  assert.equal(service.search({ ...registration, query:'关卡到达人数' }).hits[0].source_context_id, 'C001')
})

test('目录绑定区分本机、其他电脑和未登记设备', t => {
  const { service, scope } = setup(t)
  const first = service.bindings(scope.workspace_id).find(row => row.context_id === 'C001')
  const second = service.bindings(scope.workspace_id).find(row => row.context_id === 'C002')
  assert.ok(first.device_id && first.device_name && first.data_agent_root)
  const other = new ProjectMemory(service.root, { deviceFile:path.join(service.root, '..', 'other-device.json') })
  const platform = path.join(path.dirname(service.root), 'other-platform')
  const work = path.join(platform, 'work')
  const record = path.join(work, '.data-agent')
  fs.mkdirSync(record, { recursive:true })
  fs.writeFileSync(path.join(platform, 'project-index.json'), JSON.stringify({
    schema_version:1, projects:[{ work_directory:work, project_path:record }]
  }))
  fs.writeFileSync(path.join(record, 'memory-binding.json'), JSON.stringify({
    schema_version:1, project_id:scope.project_id, context_id:'C003',
    nebula:{ workspace_id:scope.workspace_id, port:8898 }
  }))
  other.registerDataAgent({ data_agent_root:platform, work_directory:work, storage:'native' })
  assert.notEqual(other.bindings(scope.workspace_id).find(row => row.context_id === 'C003').device_id, first.device_id)
  assert.equal(other.search({ ...scope, context_id:'C003', query:'关卡到达人数' }).hits[0].source_context_id, 'C001')
  fs.unlinkSync(path.join(record, 'memory-binding.json'))
  assert.throws(() => service.search({ ...scope, context_id:'C003', query:'关卡到达人数' }), /其他电脑/)

  const bindingPath = path.join(service.root, 'bindings', scope.workspace_id, scope.project_id + '_C002.json')
  const { device_id, device_name, data_agent_root, ...legacy } = second
  fs.writeFileSync(bindingPath, JSON.stringify(legacy))
  assert.deepEqual(service.management.boundDirectories(scope).map(row => [row.context_id, row.status]),
    [['C001','local_valid'], ['C002','unknown_device'], ['C003','other_device']])
  assert.throws(() => service.search({ ...scope, context_id:'C002', query:'关卡到达人数' }), /设备未登记/)
  service.registerDataAgent({ data_agent_root, work_directory:legacy.work_directory, claim_device:true })
  assert.equal(service.management.boundDirectories(scope).find(row => row.context_id === 'C002').status, 'local_valid')
  assert.equal(other.management.boundDirectories(scope).find(row => row.context_id === 'C003').status, 'local_invalid')
})

test('confirmed import recalls a project without a directory and preserves its original', t => {
  const { service, scope } = setup(t)
  const { workspace_id } = scope
  const { project_id } = service.management.createProject({ workspace_id, name:'Unbound', project_type:'product' })
  const input = {
    workspace_id, project_id, import_key:'rules-v1', confirm:true, confirmation_ref:'Approved import',
    original:{ filename:'original.xlsx', base64:'YWJj', sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    notes:[{ title:'Test telemetry rules', concept_key:'rules', scope:'Test product', definition:'### level_reward\n\nEvent fields' }]
  }
  assert.throws(() => service.importProjectKnowledge({ ...input, confirm:false }))
  assert.throws(() => service.importProjectKnowledge({ ...input, original:{ ...input.original, base64:'YWJk' } }))
  assert.equal(service.native.projectPages({ workspace_id, project_id }, { projectWide:true }).length, 0)
  const imported = service.importProjectKnowledge(input)
  assert.equal(imported.added, 1)
  assert.equal(service.importProjectKnowledge(input).added, 0)
  assert.throws(() => service.importProjectKnowledge({ ...input, import_key:'rules-v2',
    notes:[{ ...input.notes[0], definition:'Changed definition' }] }))
  const hits = service.overviewSearch({ workspace_id, project_id, query:'level_reward' }).hits
  assert.equal(hits[0].title, input.notes[0].title)
  assert.equal(service.overviewSearch({ workspace_id, project_id:scope.project_id, query:'level_reward' }).hits
    .some(item => item.path === hits[0].path), false)
  assert.equal(service.overviewSearch({ workspace_id, query:'level_reward' }).hits[0].source_project_id, project_id)
  const id = 'business:' + JSON.stringify([workspace_id, hits[0].path])
  const source = service.catalogSource({}, id)
  assert.match(source.text, /### level_reward/)
  assert.equal(source.archive_id, imported.archive_id)
  service.assertArchiveVisible(source.archive_id)
  assert.equal(source.files[0].sha256, input.original.sha256)
  assert.equal(fs.readFileSync(service.sourceArchive.file(source.archive_id, '0').path, 'utf8'), 'abc')
  assert.equal(service.management.projects(workspace_id).items.find(item => item.project_id === project_id).contexts, 0)
})

test('confirmed project import preserves Markdown and requires summaries for chat transcripts', t => {
  const { service, scope:{ workspace_id } } = setup(t)
  const { project_id } = service.management.createProject({ workspace_id, name:'Markdown', project_type:'product' })
  const file = (filename, text) => ({
    filename, base64:Buffer.from(text).toString('base64'),
    sha256:createHash('sha256').update(text).digest('hex')
  })
  const input = {
    workspace_id, project_id, import_key:'markdown-rules', confirm:true, confirmation_ref:'Approved import',
    notes:[{ title:'Tracking rules', concept_key:'markdown', scope:'Test product', definition:'Approved rule summary' }]
  }
  assert.throws(() => service.importProjectKnowledge({
    ...input, original:file('chat.md', '## 用户 · 2026-11-29T01:00:00\n\nHello\n\n## 助手 · 2026-11-29T01:00:01\n\nHi')
  }), /聊天总结/)
  assert.throws(() => service.importProjectKnowledge({
    ...input, original:file('unsafe.html', '<html>Test</html>')
  }), /原件名称/)
  const text = '# Tracking rules\n\n- New event name\n'
  const { ids, archive_id } = service.importProjectKnowledge({ ...input, original:file('rules.md', text) })
  const id = 'business:' + JSON.stringify([workspace_id, 'native/' + ids[0]])
  assert.equal(service.catalogSource({}, id).files[0].name, 'rules.md')
  assert.equal(service.catalogSource({}, archive_id).text, text)
  assert.equal(fs.readFileSync(service.sourceArchive.file(archive_id, '0').path, 'utf8'), text)
})

test('workspace candidate archives evidence and requires review before publication', t => {
  const { service, scope:{ workspace_id, project_id:boundProject } } = setup(t)
  const project = name => service.management.createProject({ workspace_id, name, project_type:'product' }).project_id
  const state = service.native.load(workspace_id)
  state.projects = { [boundProject]:{ name:'Applicable bound project' } }
  fs.writeFileSync(service.native.file(workspace_id), JSON.stringify(state))
  const target = project('Applicable unbound project')
  const other = project('Different project')
  const markdown = '# Cross-product evidence\n'
  const input = {
    workspace_id, import_key:'workspace-telemetry-v1', concept_key:'workspace-telemetry',
    title:'跨产品队列触发口径', scope:'指定的产品', definition:'跨产品队列触发口径', proposer:'Author',
    targets:[boundProject, target],
    original:{ filename:'original.md', base64:Buffer.from(markdown).toString('base64'),
      sha256:createHash('sha256').update(markdown).digest('hex') }
  }
  assert.throws(() => service.importWorkspaceCandidate({ ...input, targets:[other, 'P999999'] }), /登记/)
  const { id, archive_id, status } = service.importWorkspaceCandidate(input)
  assert.equal(status, 'pending')
  assert.equal(service.importWorkspaceCandidate(input).id, id)
  assert.throws(() => service.importWorkspaceCandidate({ ...input, definition:'改稿' }), /已登记/)
  assert.equal(service.workspaceCandidates({ workspace_id }).items[0].id, id)
  assert.equal(service.workspaceCandidateSource({ workspace_id, id }).text, markdown)
  assert.throws(() => service.assertArchiveVisible(archive_id), /待确认/)
  const options = { workspace_id, project_id:target, query:input.title }
  const page = 'native/' + id
  const recalled = args => service.overviewSearch({ ...options, ...args }).hits.some(hit => hit.path === page)
  assert.equal(recalled({}), false)
  assert.equal(service.native.overviewPages(workspace_id).some(item => item.path === page), false)
  const publish = { workspace_id, id, confirm:true, confirmation_ref:'User approval' }
  assert.throws(() => service.workspaceCandidateDecision('promote', publish), /审核/)
  const review = { workspace_id, id, reviewer:'Reviewer', decision:'PASS', evidence_ref:'review/001' }
  assert.throws(() => service.workspaceCandidateDecision('review', { ...review, decision:'FAIL', evidence_ref:undefined }), /不通过原因/)
  const archived = service.sourceArchive.file(archive_id, '0').path
  fs.writeFileSync(archived, markdown.replace('Cross', 'False'))
  assert.throws(() => service.workspaceCandidateDecision('review', review), /校验/)
  fs.writeFileSync(archived, markdown)
  assert.throws(() => service.workspaceCandidateDecision('promote', { ...publish, confirm:false }), /确认/)
  assert.equal(service.workspaceCandidateDecision('review', review).status, 'confirmed')
  assert.equal(service.workspaceCandidateDecision('review', review).id, id)
  assert.equal(service.workspaceCandidates({ workspace_id }).items.length, 0)
  assert.equal(recalled({}), true)
  assert.equal(recalled({ project_id:other }), false)
  assert.equal(recalled({ project_id:undefined }), true)
  assert.equal(service.search({ workspace_id, project_id:boundProject, context_id:'C001',
    layered:true, query:input.title }).hits.some(hit => hit.path === page), true)
  const source = service.catalogSource({}, 'business:' + JSON.stringify([workspace_id, page]))
  assert.equal(source.archive_id, archive_id)
  assert.equal(source.files[0].sha256, input.original.sha256)
  service.assertArchiveVisible(archive_id)
})

test('a workspace candidate revision supersedes the failed draft without inheriting review', t => {
  const { service, scope:{ workspace_id } } = setup(t)
  const project = name => service.management.createProject({ workspace_id, name, project_type:'product' }).project_id
  const first = project('First product')
  const second = project('Second product')
  const input = {
    workspace_id, import_key:'ad-monitoring-v1', concept_key:'ad-monitoring', title:'广告监控试跑',
    scope:'一个产品试跑', definition:'广告监控规则', proposer:'Author', targets:[first],
    original:{ filename:'original.md', base64:'YWJj', sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
  }
  const original = service.importWorkspaceCandidate(input)
  const review = { workspace_id, id:original.id, reviewer:'Reviewer', decision:'FAIL', evidence_ref:'review/v1' }
  service.workspaceCandidateDecision('review', review)
  const revision = { ...input, import_key:'ad-monitoring-v2', scope:'两个产品', targets:[first, second], supersedes_id:original.id }
  assert.throws(() => service.importWorkspaceCandidate({ ...revision, concept_key:'different-topic' }), /同一概念/)
  assert.equal(service.workspaceCandidates({ workspace_id }).items.length, 0)
  assert.equal(service.memoryReviewQueue({workspace_id,status:'review_failed'}).items[0].id, original.id)
  const updated = service.importWorkspaceCandidate(revision)
  assert.equal(service.importWorkspaceCandidate(revision).id, updated.id)
  const { items } = service.workspaceCandidates({ workspace_id })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, updated.id)
  assert.deepEqual(items[0].targets, [first, second])
  assert.deepEqual(items[0].reviews, [])
  const publish = { workspace_id, id:original.id, confirm:true, confirmation_ref:'User approval' }
  assert.throws(() => service.workspaceCandidateDecision('promote', publish), /待发布/)
  assert.throws(() => service.workspaceCandidateDecision('review', review), /待发布/)
  assert.throws(() => service.workspaceCandidateDecision('promote', { ...publish, id:updated.id }), /缺少审核/)
  assert.throws(() => service.importWorkspaceCandidate({ ...revision, import_key:'ad-monitoring-v3' }), /待审核或未通过/)
  const old = service.native.load(workspace_id).items.find(row => row.id === original.id)
  assert.equal(old.superseded_by, updated.id)
  assert.equal(old.reviews[0].evidence_ref, 'review/v1')
  assert.equal(service.workspaceCandidateSource({ workspace_id, id:original.id }).archive_id, original.archive_id)
})

test('workspace memory follows newly registered projects within its dynamic scope', async t => {
  for (const target_scope of ['all_products', 'all_projects']) {
    await t.test(target_scope, t => {
      const { service, scope:{ workspace_id } } = setup(t)
      const project = (name, project_type) => service.management.createProject({ workspace_id, name, project_type }).project_id
      const product = project('Current product', 'product')
      const scene = project('Current scene', 'scene')
      const input = {
        workspace_id, import_key:'all-products-monitoring-v1', concept_key:'all-products-monitoring',
        title:'所有产品广告预警口径', scope:'当前和未来的产品', definition:'所有产品广告预警口径', proposer:'Author',
        target_scope,
        original:{ filename:'original.md', base64:'YWJj', sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
      }
      assert.throws(() => service.importWorkspaceCandidate({ ...input, targets:[product] }), /无需指定项目/)
      assert.throws(() => service.importWorkspaceCandidate({ ...input, target_scope:'everything' }), /适用范围/)
      const { id } = service.importWorkspaceCandidate(input)
      assert.equal(service.importWorkspaceCandidate(input).id, id)
      const pending = service.workspaceCandidates({ workspace_id }).items.find(row => row.id === id)
      const includeScenes = target_scope === 'all_projects'
      assert.equal(pending.target_scope, target_scope)
      assert.deepEqual(pending.targets, includeScenes ? [product, scene].sort() : [product])
      assert.equal(service.overviewSearch({ workspace_id, project_id:product, query:input.title }).hits.length, 0)
      service.workspaceCandidateDecision('review', { workspace_id, id, reviewer:'Reviewer', decision:'PASS', evidence_ref:'review/v1' })
      const nextProduct = project('Future product', 'product')
      const nextScene = project('Future scene', 'scene')
      const row = service.native.load(workspace_id).items.find(row => row.id === id)
      assert.equal(row.target_scope, target_scope)
      assert.equal(Object.hasOwn(row, 'targets'), false)
      const recalled = project_id => service.overviewSearch({ workspace_id, project_id, query:input.title })
        .hits.some(item => item.path === 'native/' + id)
      assert.equal(recalled(product), true)
      assert.equal(recalled(nextProduct), true)
      assert.equal(recalled(scene), includeScenes)
      assert.equal(recalled(nextScene), includeScenes)
      assert.equal(recalled(undefined), true)
      const shared = project_id => service.native.sharedPages({ workspace_id, project_id, context_id:'C001' }, false, [])
        .pages.some(item => item.path === 'native/' + id)
      assert.equal(shared(nextProduct), true)
      assert.equal(shared(nextScene), includeScenes)
    })
  }
})

test('project and workspace imports preserve PDF originals and reject a mislabeled file', t => {
  const { service, scope:{ workspace_id } } = setup(t)
  const { project_id } = service.management.createProject({ workspace_id, name:'PDF archive', project_type:'scene' })
  const bytes = Buffer.from('%PDF-1.4\n%%EOF\n')
  const original = raw => ({ filename:'architecture.pdf', base64:raw.toString('base64'),
    sha256:createHash('sha256').update(raw).digest('hex') })
  const input = { workspace_id, import_key:'pdf-architecture', concept_key:'pdf-architecture', title:'Architecture',
    scope:'Imported reference only', definition:'A concise architecture summary', proposer:'Author',
    target_scope:'all_projects', original:original(bytes) }
  assert.throws(() => service.importWorkspaceCandidate({ ...input, original:original(Buffer.from('not a PDF')) }), /PDF 格式/)
  const candidate = service.importWorkspaceCandidate(input)
  const source = service.workspaceCandidateSource({ workspace_id, id:candidate.id })
  assert.equal(source.archive_id, candidate.archive_id)
  assert.equal(source.files[0].name, 'architecture.pdf')
  assert.deepEqual(fs.readFileSync(service.sourceArchive.file(candidate.archive_id, '0').path), bytes)
  const { archive_id } = service.importProjectKnowledge({ workspace_id, project_id, import_key:'project-pdf',
    confirm:true, confirmation_ref:'User approval', notes:[{ ...input }], original:original(bytes) })
  assert.deepEqual(fs.readFileSync(service.sourceArchive.file(archive_id, '0').path), bytes)
})

test('workspace candidate import preserves a Word original and rejects an unrelated ZIP package', t => {
  const { service, scope:{ workspace_id } } = setup(t)
  // Minimal Word package with content types, a root relationship, and an empty document.
  const bytes = Buffer.from([
    'UEsDBBQAAAAIALWLfV10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPAC',
    'Vuq2EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVord',
    'La/ZBF+rRJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/',
    'tcUUNDEb3ztbfhWHxn/ugOfbmgdQSwMEFAAAAAgAtYt9XWF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQ',
    'DrCzWlgYoLLZ1ngBAsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+',
    'ng9AW4MrsTXZYiWnxe44uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsDBBQAAAAIALWLfV05qW7i',
    'YAAAAHcAAAARAAAAd29yZC9kb2N1bWVudC54bWxFjTEOgCAMAL9ifIA1Dg4E+QsCooltCcWgv1cH43S53HC6Ks/uwEClOXEn',
    'UXVq11KSAhC3BrTScQr0tIUz2vJojlA5+5TZBZGNIu4w9P0IaDdqja5qZn+9TGA0fAr/ytxQSwECFAAUAAAACAC1i31ddCSc',
    'U7sAAAA+AQAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUABQAAAAIALWLfV1hey9DiQAAAPIA',
    'AAALAAAAAAAAAAAAAACAAewAAABfcmVscy8ucmVsc1BLAQIUABQAAAAIALWLfV05qW7iYAAAAHcAAAARAAAAAAAAAAAAAACA',
    'AZ4BAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAAAtAgAAAAA='
  ].join(''), 'base64')
  const unrelatedZip = Buffer.from(bytes.toString('latin1').replaceAll('word/document.xml', 'misc/document.xml'), 'latin1')
  const original = raw => ({ filename:'验证报告.docx', base64:raw.toString('base64'),
    sha256:createHash('sha256').update(raw).digest('hex') })
  const input = { workspace_id, import_key:'docx-checklist', concept_key:'docx-checklist', title:'验证报告',
    scope:'历史参考', definition:'待验证假设', proposer:'Author', target_scope:'all_projects' }
  const candidate = service.importWorkspaceCandidate({ ...input, original:original(bytes) })
  const source = service.workspaceCandidateSource({ workspace_id, id:candidate.id })
  assert.equal(source.archive_id, candidate.archive_id)
  assert.equal(source.files[0].name, '验证报告.docx')
  assert.deepEqual(fs.readFileSync(service.sourceArchive.file(candidate.archive_id, '0').path), bytes)
  assert.throws(() => service.importWorkspaceCandidate({ ...input, import_key:'unrelated-zip',
    original:original(unrelatedZip) }), /DOCX 格式/)
})

test('正式分析加载全部适用画像，独立于关键词名额，冲突不进入背景', t => {
  const { service, scope, file } = setup(t)
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.projects = { P001:{ name:'适用产品' }, P002:{ name:'其他项目' } }
  state.types.P001 = 'product'
  state.items.push(...Array.from({length:6}, (_, index) => ({
    ...state.items[0], id:'workspace-' + index, title:'空间规则 ' + index, level:'company',
    project_id:null, context_id:null, concept_key:index === 4 ? 'funnel' : 'workspace-' + index,
    definition:'空间规则 ' + index, sources:[], submission_source:'workspace_import',
    ...(index === 3 ? { targets:['P002'] } : { target_scope:'all_products' })
  })))
  fs.writeFileSync(file, JSON.stringify(state))
  for (const id of ['funnel', 'profile', 'observation', 'denominator', 'third']) {
    service.setProjectProfile({ ...scope, path:'native/' + id, enabled:true, confirmation_ref:'用户确认' })
  }
  for (let index = 0; index < 6; index++) {
    service.setWorkspaceProfile({ workspace_id:scope.workspace_id, id:'native/workspace-' + index,
      enabled:true, confirmation_ref:'用户确认' })
  }
  const loaded = service.analysisProfile(scope)
  assert.deepEqual(loaded.scope, {workspace_id:'studio',project_id:'P001',context_id:'C001'})
  assert.equal(loaded.project.length, 4)
  assert.equal(loaded.workspace.length, 4)
  assert.equal(loaded.personal.length, 0)
  assert.deepEqual(loaded.conflicts.map(row => row.concept_key), ['funnel'])
  assert.ok(loaded.workspace.every(item => item.source.id && item.source.revision &&
    item.applicability.policy==='all_products' && item.applicability.project_id==='P001'))
  assert.ok(loaded.project.every(item=>item.applicability.context_id==='C001' &&
    item.applicability.policy==='project_context' && item.source.selection.confirmation_ref==='用户确认'))
  const conflict=loaded.conflicts[0]
  assert.equal(conflict.reason,'同一概念存在不同的有效定义')
  assert.deepEqual(conflict.variants.map(item=>item.profile_kind).sort(),['project','workspace'])
  assert.ok(conflict.variants.every(item=>item.source.path && item.source.revision && Array.isArray(item.source.versions)))
  assert.equal(service.profile(scope).items.length, 5)
  const result = service.search({ ...scope, query:'匹配专用词', top_k:1 })
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].profile_kind, 'project')
  const changed = JSON.parse(fs.readFileSync(file, 'utf8'))
  changed.items.find(item => item.id === 'workspace-0').definition = '修改后的正文'
  fs.writeFileSync(file, JSON.stringify(changed))
  assert.equal(service.analysisProfile(scope).workspace.length, 3)
  const managed = service.workspaceProfile({ workspace_id:'studio', manage:'true' })
  assert.equal(managed.entries.find(item => item.path === 'native/workspace-0').state, 'stale')
})

test('全库命中多个项目时只有唯一有效上下文会固定画像', t=>{
  const {service,scope} = setup(t)
  const workspace = scope.workspace_id
  const accesses = service.profileAccess({},[
    { workspace_id:workspace,project_id:scope.project_id },
    { workspace_id:workspace,project_id:scope.project_id },
    { workspace_id:workspace,project_id:'P002' },
  ])
  assert.deepEqual(accesses.map(item=>item.project_id),[scope.project_id,'P002'])
  assert.deepEqual(accesses[0].contexts.map(item=>item.context_id).sort(),['C001','C002'])
  assert.deepEqual(service.captureApplicableProfiles(accesses),[])
  const exact = service.profileAccess(scope,[])
  assert.equal(exact[0].context_id,'C001')
  assert.deepEqual(exact[0].contexts.map(item=>item.context_id),['C001'])
})

test('专用画像按上下文核对适用性和冲突，版本限定不阻断长期规则', t => {
  const { service, scope, file } = setup(t)
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.projects = { P001:{ name:'产品' }, P002:{ name:'其他产品' } }
  state.types.P001 = 'product'
  const baseline = state.items.find(item => item.id === 'funnel')
  state.items.push({ ...baseline, id:'strict-version', definition:'仅用于新版' })
  for (const [id, target, definition] of [
    ['workspace-first','P001','空间默认口径'],
    ['workspace-conflict','P001','另一种空间口径'],
    ['workspace-other','P002','其他项目口径']
  ]) {
    state.items.push({ ...baseline, id, title:id, definition, level:'company',
      concept_key:'shared-conflict', project_id:null, context_id:null,
      submission_source:'workspace_import', targets:[target], sources:[] })
  }
  fs.writeFileSync(file, JSON.stringify(state))
  for (const id of ['workspace-first','workspace-conflict','workspace-other']) {
    service.setWorkspaceProfile({workspace_id:'studio',id:'native/' + id,enabled:true,confirmation_ref:'用户确认'})
  }
  service.annotate({...scope,path:'native/strict-version',versions:['1.1']})
  service.setProjectProfile({...scope,path:'native/funnel',enabled:true,confirmation_ref:'用户确认'})
  service.setProjectProfile({...scope,context_id:'C002',path:'native/hidden',enabled:true,confirmation_ref:'用户确认'})
  assert.ok(service.profile(scope).items.some(item => item.path === 'native/funnel'))
  assert.equal(service.workspaceProfile({workspace_id:'studio'}).items.length, 3)
  const selected = service.workspaceProfile({workspace_id:'studio',project_id:'P001'})
  assert.equal(selected.items.length,0)
  assert.equal(selected.conflicts[0].variants.length,2)
  const overview = service.overviewSearch({workspace_id:'studio',project_id:'P001',query:'隔离目录内容'})
  assert.equal(overview.hits.find(item => item.path === 'native/hidden').profile_kind, 'project')
  assert.ok(!service.analysisProfile(scope).project.some(item => item.path === 'native/hidden'))
})

test('项目检索仅提示本项目需要重新接入的目录', t => {
  const { service, scope } = setup(t)
  const input = { workspace_id:scope.workspace_id, project_id:scope.project_id, query:'匹配专用词', compare_directories:true }
  assert.equal(service.overviewSearch(input).unavailable_directory_count, undefined)
  const binding = service.bindings(scope.workspace_id).find(row => row.context_id === 'C002')
  fs.writeFileSync(path.join(binding.work_directory,'.data-agent','memory-binding.json'), '{}')
  const result = service.overviewSearch(input)
  assert.equal(result.unavailable_directory_count, 1)
  assert.deepEqual(result.directory_results.map(row=>row.result.scope.context_id), ['C001'])
  assert.equal(service.overviewSearch({...input,project_id:undefined}).unavailable_directory_count, undefined)
})
test('项目查询按准确口径命中，旧版本查询频次不改变指定版本', t => {
  const {service, scope, file} = setup(t)
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  const base = data.items[0]
  data.items.push(
    {...base, id:'exact', title:'关卡漏斗', concept_key:'exact', confirmed_at:'2026-01-01T00:00:00Z'},
    {...base, id:'weekly', title:'周报', definition:'本周查看关卡漏斗', concept_key:'weekly', confirmed_at:'2026-04-01T00:00:00Z'}
  )
  fs.writeFileSync(file, JSON.stringify(data))
  const search = query => service.overviewSearch({...scope, query}).hits.map(hit=>hit.path)
  const hits = search('关卡漏斗')
  assert.equal(hits[0], 'native/exact')
  assert.ok(hits.includes('native/weekly'))
  const updates = service.catalogUpdates({...scope, scope:'project',limit:100}).hits
  assert.equal(updates[0].title, '周报')
  for (let i=0; i<3; i++) assert.deepEqual(search('留存统计 1.0.5'), ['native/metric-old'])
  assert.deepEqual(search('留存统计 1.0.6'), ['native/metric-new'])
  assert.deepEqual(search('留存统计 1.0.5'), ['native/metric-old'])
})

test('版本条件与询问版本适用性分开，显式条件优先',()=>{
  for(const query of ['11 月 23–24 日 UTC 原始注册入组关卡漏斗，文件夹写着 1.0.5+，实际是否限制版本？',
    '漏斗是否只适用于 v3？','v2 是否适用？','文件夹写的是 1.0.5+，怎么解释？','报表限定在 1.0.5 版本吗？','目录名标注「1.0.5+」是什么意思？',
    '该指标适用于 v2 吗','这个漏斗是否限定版本 1.0.5']){
    assert.equal(projectRecallIntent({query}).version,'',query)
    assert.equal(projectRecallIntent({query}).query,query)
    assert.equal(projectRecallIntent({query,version:'v9'}).version,'v9')
  }
  for(const query of ['只查 1.0.5 是否适用该规则','只看 1.0.5 版本的漏斗','1.0.5 的广告是否展示？','按 1.0.5 查询，是否限制版本？',
    '文件夹内查 1.0.5 的漏斗','1.0.5+ 漏斗','文件夹写着 v2，实际只查 1.0.5 的漏斗'])
    assert.equal(projectRecallIntent({query}).version,'1.0.5',query)
  assert.equal(projectRecallIntent({query:'对比 v1 和 v2'}).version,'')
  assert.equal(projectRecallIntent({query:'s123456/v3 的原文'}).version,'')
})
