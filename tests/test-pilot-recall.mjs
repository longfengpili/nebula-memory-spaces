import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {directoryInventory,directoryKey,directorySnapshot} from '../lib/wiki/project-directory.mjs'
import {compileWiki} from '../lib/wiki/directory-wiki.mjs'
import {pilotRecall,recallWikiEvidence} from '../lib/recall/wiki-evidence.mjs'
import {readWikiFeedback,wikiPriorityCandidates} from '../lib/wiki/wiki-inspection-priority.mjs'

const project={workspace_id:'secretpagetile',project_id:'P000001'}
const scope={...project,context_id:'C003'}
function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-recall-pilot-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const pages=['one','two','three','four'].map(id=>({path:id,title:id,definition:'original '+id}))
  pages.push({path:'private-other',title:'另一业务目录',definition:'original hidden',source_context_id:'C002'})
  const reads=[]
  const service={root:path.join(tmp,'data'),workspace:()=>({storage:'native'}),projectProfileScope:()=>project,
    resolveProfile:()=>({pages}),
    search:args=>({scope:{...scope,project_id:args.project_id,context_id:args.context_id},hits:[{path:'one'}]}),
    source:args=>{reads.push(args.path);return {text:'original '+args.path}},
    inspectionModel:{recallEvidence:async job=>({status:'ok',reply:job.task==='recall_select'?
      {id:job.input.catalog[0].id}:{enough:false,answer:'部分依据',gap:'缺口',cites:['1.1']}})}}
  const rows=directoryInventory(service,project)
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project]} :
    {scope:project,version:'test',source_count:rows.length,pages:[{title:'group',sections:rows}]}
  const run=(extra={},owner='data-agent')=>pilotRecall(service,{...scope,query:'ordinary question',evidence_pilot:'1',...extra},'data-agent',owner)
  return {service,pages,reads,run}
}

test('目录仅在获准项目启用，普通客户端与历史口径沿用原结果',async t=>{
  const {run,reads}=fixture(t)
  for(const result of [await run({project_id:'P000002'}),await run({},'web'),await run({recent:'true'}),await run({evidence_pilot:'0'})]) {
    assert.equal(result.evidence,undefined)
  }
  assert.equal(reads.length,0)
})
test('原问无结果时，补查词沿用 data-agent 身份并读到首个命中的原文',async t=>{
  const {run,service,reads}=fixture(t)
  const queries=[]
  service.search=(args,client)=>{
    queries.push([args.query,client])
    return {scope,hits:args.query==='有效补查词'?[{path:'two'}]:[]}
  }
  service.inspectionModel.recallEvidence=async ({task})=>({status:'ok',reply:task==='recall_verify' ?
    {supported:true,gap:''} : {enough:true,answer:'已找到原文',gap:'',cites:['1.1']}})
  const {evidence}=await run({fallback_terms:JSON.stringify(['空补查词','有效补查词','不应查这个词'])})
  assert.deepEqual(queries,[
    ['ordinary question','data-agent'],['空补查词','data-agent'],['有效补查词','data-agent']
  ])
  assert.deepEqual(reads,['two'])
  assert.equal(evidence.status,'sufficient')
})


test('一次项目证据检索把补查、原文和最终引用存到同一条历史',async t=>{
  const {run,service}=fixture(t)
  const {ProjectMemory}=await import('../lib/project-memory.mjs')
  const {SearchHistory}=await import('../lib/recall/search-history.mjs')
  const {MemoryDatabase}=await import('../lib/memory-database.mjs')
  const {DatabaseSync}=await import('node:sqlite')
  service.database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>service.database.close())
  const published=service.configRecord
  service.configRecord=(kind,key)=>key==='wiki-inspection-feedback' ? service.database.readRecord(kind,'',key) : published(kind,key)
  service.saveConfigRecord=(kind,key,value)=>service.database.writeRecord(kind,'',key,value,true)
  service.bindings=()=>[scope]
  service.verifyBinding=(_,binding)=>binding
  service.searchHistory=new SearchHistory(service.root,service.database)
  const work=path.dirname(service.root)
  for (const task_id of ['T101','T102','T103']) {
    const folder=path.join(work,'.data-agent','analysis-runs',task_id,'planning')
    fs.mkdirSync(folder,{recursive:true})
    fs.writeFileSync(path.join(folder,'task-registration.json'),JSON.stringify({task_id,started_at:'2026-01-01T00:00:00Z'}))
  }
  service.resolve=()=>({scope,pages:service.resolveProfile().pages,work_directory:work})
  service.layered=()=>({pages:service.resolveProfile().pages})
  service.search=ProjectMemory.prototype.search.bind(service)
  service.searchRevisionSnapshot=ProjectMemory.prototype.searchRevisionSnapshot.bind(service)
  service.profileAccess=()=>[]
  service.captureApplicableProfiles=ProjectMemory.prototype.captureApplicableProfiles.bind(service)
  service.searchPages=args=>({scope,hits:args.query==='补查词'?[{id:'two',path:'two',title:'two'}]:[]})
  service.recordSpaceSearch=()=>{}
  service.saveProjectSearch=(args,result,resolved,client,operation,token)=>service.searchHistory.record({
    query:args.query,client,operation,scope,options:{},...result,evidence_request:token
  })
  service.inspectionModel.recallEvidence=async ({task})=>({status:'ok',reply:task==='recall_verify' ?
    {supported:true,gap:''} : {enough:true,answer:'已找到口径',gap:'',cites:['1.1']}})
  const fallback_terms=JSON.stringify(['补查词'])
  const result=await run({fallback_terms,task_id:'T101'})
  const rows=service.searchHistory.rows()
  assert.equal(rows.length,1)
  assert.equal(rows[0].query,'ordinary question')
  assert.deepEqual(rows[0].evidence,result.evidence)
  assert.deepEqual(rows[0].evidence.trace.queries,['ordinary question','补查词'])
  assert.equal(rows[0].evidence.trace.model_calls,2)
  assert.deepEqual(rows[0].evidence.trace.model_document_numbers,[1])
  const steps=rows[0].evidence.trace.model_steps
  assert.deepEqual(steps.map(s=>s.purpose),['judge','verify'])
  assert.ok(steps.every(s=>s.sent && Number.isInteger(s.elapsed_ms) && s.elapsed_ms>=0))
  assert.deepEqual(Object.keys(steps[0]).sort(),['elapsed_ms','purpose','result','sent'])
  assert.ok(rows[0].evidence.trace.elapsed_ms>=0)
  assert.equal(rows[0].evidence.citations[0].path,'two')
  assert.equal(result.evidence_request,undefined)
  await run({fallback_terms,task_id:'T101'})
  await run({fallback_terms,task_id:'T102'})
  await run({fallback_terms,task_id:'T103'})
  assert.equal(service.searchHistory.rows().length,1)
  assert.equal(readWikiFeedback(service,Date.now()).events.length,3)
  assert.equal(wikiPriorityCandidates(service,Date.now())[0].score,3)
})


test('三篇共享预算排除旧版本目录项，引用指向实际已读原文',async t=>{
  const {run,pages,reads}=fixture(t)
  pages[1].definition='changed'
  const {hits,evidence}=await run()
  assert.deepEqual(reads,['one','four','three'])
  assert.deepEqual(hits,[{path:'one'}])
  assert.equal(evidence.status,'partial')
  assert.equal(evidence.citations[0].quote,'original one')
})
test('服务无法判断或段号无效时返回原始命中及未完成状态',async t=>{
  const {run,service}=fixture(t)
  for(const reply of [{status:'busy'},{status:'ok',reply:{enough:true,answer:'yes',gap:'',cites:['9.9']}}]){
    service.inspectionModel.recallEvidence=async()=>reply
    const {hits,evidence}=await run()
    assert.equal(hits.length,1)
    assert.equal(evidence.status,'incomplete')
    assert.equal(evidence.trace.reads.length,1)
    assert.equal(evidence.trace.model_calls,reply.status==='busy'?0:1)
    assert.equal(evidence.trace.model_steps[0].result,reply.status==='busy'?'busy':'invalid_citation')
  }
})

test('发送后失败计入调用，保留耗时且不保存服务错误正文',async t=>{
  const {run,service}=fixture(t)
  service.inspectionModel.recallEvidence=async (_,dispatch)=>{dispatch();throw Error('private-response')}
  const {evidence}=await run()
  assert.equal(evidence.trace.model_calls,1)
  assert.equal(evidence.trace.model_steps[0].result,'failed')
  assert.ok(evidence.trace.model_steps[0].elapsed_ms>=0)
  assert.doesNotMatch(JSON.stringify(evidence.trace),/private-response/)
})

test('拟判够时复核引文，不能支持的结论不返回且预算仍为三篇',async t=>{
  const {run,service,reads}=fixture(t)
  // 单独验证三篇阅读上限，为逐篇选页、判断与复核预留调用次数。
  const config=service.configRecord
  service.configRecord=(k,id)=>id==='ai-directory-settings'?{...config(k,id),navigation:{call_limit:12}}:config(k,id)
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='recall_select') return {status:'ok',reply:{id:job.input.catalog[0].id}}
    if (job.task==='recall_verify') return {status:'ok',reply:{supported:false,gap:'缺少正式口径'}}
    return {status:'ok',reply:{enough:true,answer:'猜测公式',gap:'',cites:['1.1']}}
  }
  const {evidence}=await run()
  assert.equal(reads.length,3)
  assert.equal(evidence.status,'insufficient')
  assert.equal(evidence.answer,'')
  assert.ok(evidence.trace.decisions.every(d=>d.verification==='rejected'))
})

test('复核仅驳回额外限定时，用同一原文修订并再次复核',async t=>{
  const {run,service,reads}=fixture(t)
  const calls=[]
  service.inspectionModel.recallEvidence=async ({task,input,id})=>{
    calls.push({task,id})
    assert.deepEqual(reads,['one'])
    if (task==='recall_verify') return {status:'ok',reply:input.answer.endsWith('仅用于裁剪') ?
      {supported:false,can_revise:true,gap:'只有附加限定缺少依据'} : {supported:true,gap:''}}
    if (input.revision) {
      assert.equal(input.revision.feedback,'只有附加限定缺少依据')
      assert.equal(input.documents.length,1)
      return {status:'ok',reply:{enough:true,answer:'使用事件时间限定观察',gap:'',cites:['1.1']}}
    }
    return {status:'ok',reply:{enough:true,answer:'使用事件时间限定观察，分区字段仅用于裁剪',gap:'',cites:['1.1']}}
  }
  const {evidence}=await run()
  assert.deepEqual(reads,['one'])
  assert.equal(evidence.status,'sufficient')
  assert.equal(evidence.answer,'使用事件时间限定观察')
  assert.equal(evidence.citations[0].quote,'original one')
  assert.deepEqual(calls.map(call=>call.task),['recall_judge','recall_verify','recall_judge','recall_verify'])
  assert.equal(new Set(calls.map(call=>call.id)).size,4)
  assert.deepEqual(evidence.trace.model_steps.map(s=>[s.purpose,s.result]),[
    ['judge','sufficient'],['verify','revise_needed'],['revise','sufficient'],['reverify','supported']])
})

test('模型复核期间来源版本变化时，保留原召回且不返回旧引文',async t=>{
  const {run,service,pages,reads}=fixture(t)
  const calls=[]
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    calls.push(task)
    if (task==='recall_verify') {
      assert.equal(input.citations[0].quote,'original one')
      pages[0].definition='修订后的原文'
      return {status:'ok',reply:{supported:true,gap:''}}
    }
    return {status:'ok',reply:{enough:true,answer:'原版的计算口径',gap:'',cites:['1.1']}}
  }
  const {hits,evidence}=await run()
  assert.deepEqual(hits,[{path:'one'}])
  assert.deepEqual(calls,['recall_judge','recall_verify'])
  assert.deepEqual(reads,['one'])
  assert.equal(evidence.status,'incomplete')
  assert.equal(evidence.reason,'source_changed')
  assert.equal(evidence.answer,'')
  assert.deepEqual(evidence.citations,[])
  assert.deepEqual(evidence.trace.decisions,[])
})

test('来源可见性在判答与补读的交界变化时，不返回部分答案中的旧引文',async t=>{
  const {service,pages}=fixture(t)
  let visible=pages
  let revokeAfterSnapshot=false
  const tasks=[]
  service.inspectionModel.recallEvidence=async ({task})=>{
    tasks.push(task)
    if (task==='recall_judge') {
      revokeAfterSnapshot=true
      return {status:'ok',reply:{enough:false,answer:'部分依据',gap:'缺口',cites:['1.1']}}
    }
    assert.equal(task,'recall_select')
    return {status:'ok',reply:{id:'two'}}
  }
  const hits=[{path:'one'}]
  const result=await recallWikiEvidence(service,{...scope,query:'ordinary question'},{scope,hits},{
    visiblePages:()=>{
      if (revokeAfterSnapshot) {
        revokeAfterSnapshot=false
        queueMicrotask(()=>{visible=[]})
      }
      return visible
    },
    readSource:row=>service.source({path:row.id}).text
  })
  assert.deepEqual(result.hits,hits)
  assert.equal(result.evidence.status,'incomplete')
  assert.equal(result.evidence.reason,'source_changed')
  assert.deepEqual(result.evidence.citations,[])
  assert.deepEqual(tasks,['recall_judge','recall_select'])
})


test('跨业务目录的私有标题、摘要和原文在交给模型前被排除',async t=>{
  const {run,service,reads}=fixture(t)
  const seen=[]
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='recall_select') {
      seen.push(job.input.catalog.map(r=>r.id))
      return {status:'ok',reply:{id:job.input.catalog.find(row=>row.id==='private-other')?.id ?? job.input.catalog[0].id}}
    }
    return {status:'ok',reply:{enough:false,answer:'部分依据',gap:'缺口',cites:['1.1']}}
  }
  await run()
  assert.ok(seen.length>0)
  assert.ok(seen.every(ids=>!ids.includes('private-other')))
  assert.ok(!reads.includes('private-other'))
  seen.length=0
  reads.length=0
  await run({context_id:'C002'})
  assert.ok(seen[0].includes('private-other'))
  assert.ok(reads.includes('private-other'))
})

test('首篇读取前用项目目录比较首个命中，不把其他上下文的项目材料交给模型',async t=>{
  const {run,service,reads}=fixture(t)
  const entries=directoryInventory(service,project).map(row=>({...row,topic:row.title,summary:'口径 '+row.title,quote:row.body}))
  const wiki=await compileWiki(entries,null,()=>assert.fail('每个主题只有一篇原文'))
  const snapshot={...directorySnapshot(project,entries,wiki),version:'v2'}
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project]} : snapshot
  const selections=[]
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if (task==='recall_select') {
      selections.push(input)
      assert.equal(reads.length,0)
      assert.equal(input.initialCandidate.title,'one')
      assert.ok(!JSON.stringify(input).includes('另一业务目录'))
      return {status:'ok',reply:{id:input.step==='topic' ?
        input.catalog.find(row=>row.title==='two').id : 'two'}}
    }
    if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    return {status:'ok',reply:{enough:true,answer:'已找到口径',gap:'',cites:['1.1']}}
  }
  const {hits,evidence}=await run()
  assert.deepEqual(hits,[{path:'one'}])
  assert.deepEqual(reads,['two'])
  assert.deepEqual(selections.map(row=>row.step),['topic','source'])
  assert.equal(evidence.citations[0].route,'directory')

  reads.length=0
  service.inspectionModel.recallEvidence=async ({task})=>({status:'ok',reply:task==='recall_select' ?
    {id:null} : task==='recall_verify' ? {supported:true,gap:''} : {enough:true,answer:'使用原命中',gap:'',cites:['1.1']}})
  await run()
  assert.deepEqual(reads,['one'])
})


test('按主题、子主题、原文逐层选择，有缺口才跨范围，三路共用三篇',async t=>{
  const {run,service,reads}=fixture(t)
  const space={workspace_id:project.workspace_id}
  const publicPage={path:'shared',title:'空间规范',definition:'original shared',level:'company'}
  const personalPage={path:'method',title:'个人方法',definition:'original method'}
  service.resolve=()=>({native:true,pages:service.resolveProfile().pages})
  service.native={overviewPages:()=>[publicPage],personalPages:()=>[personalPage]}
  service.workspaceProfile=service.personalProfile=()=>({items:[]})
  service.personalKnowledge=()=>[]
  service.layered=args=>({pages:[...service.resolveProfile().pages,publicPage,...(args.include_personal==='true'?[personalPage]:[])]})
  const records=new Map()
  for (const s of [project,space,{}]) {
    const rows=directoryInventory(service,s).map(row=>({...row,topic:'口径',summary:row.title,quote:row.body}))
    const wiki=await compileWiki(rows,null,async ({sources})=>({
      overview:{summary:'项目概况',ids:sources.map(row=>row.id)},
      children:[{title:'项目留存',summary:'可核验的口径',ids:sources.map(row=>row.id)}]
    }))
    records.set(directoryKey(s),{...directorySnapshot(s,rows,wiki),version:'test'})
  }
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project,space,{}],navigation:{call_limit:16}} : records.get(key)
  const calls=[]
  service.inspectionModel.recallEvidence=async job=>{
    if(job.task!=='recall_select') return {status:'ok',reply:{enough:false,answer:'仍缺项目证据',gap:'缺口',cites:['1.1']}}
    if(job.input.initialCandidate) return {status:'ok',reply:{id:null}}
    calls.push({step:job.input.step,scope:job.input.range,catalog:job.input.catalog})
    const match=job.input.range==='project' && reads.includes('four') && ['source','fallback'].includes(job.input.step) ?
      null : job.input.catalog[0].id
    return {status:'ok',reply:{id:match}}
  }
  const {evidence}=await run({layered:'true',include_personal:'true'})
  assert.deepEqual(reads,['one','four','shared'])
  assert.deepEqual(calls.slice(0,3).map(row=>row.step),['topic','subtopic','source'])
  assert.deepEqual(evidence.trace.reads.map(row=>row.range),['project','project','workspace'])
  assert.ok(calls.every(row=>!JSON.stringify(row).includes('另一业务目录')))
  assert.ok(calls.every(row=>row.scope!=='personal'))

  reads.length=0
  calls.length=0
  const select=service.inspectionModel.recallEvidence
  service.inspectionModel.recallEvidence=job=>job.task==='recall_select' && job.input.range!=='personal' ?
    {status:'ok',reply:{id:null}} : select(job)
  const personal=await run({layered:'true',include_personal:'true'})
  assert.deepEqual(reads,['one','method'])
  assert.equal(personal.evidence.trace.reads[1].range,'personal')
  assert.equal(personal.evidence.status,'partial')
  reads.length=0
  await run({layered:'true',include_personal:'false'})
  assert.deepEqual(reads,['one'])
})

test('逐层选页拒选时，仍能从同范围条目找直接证据，保持三篇预算',async t=>{
  const {run,service,reads}=fixture(t)
  const entries=directoryInventory(service,project).map(row=>({...row,topic:'口径',summary:row.title,quote:row.body}))
  const wiki=await compileWiki(entries,null,async ({sources})=>({
    overview:{summary:'待分类目录',ids:sources.map(row=>row.id)},children:[]
  }))
  const snapshot={...directorySnapshot(project,entries,wiki),version:'v2'}
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project]} : snapshot
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if (task==='recall_select') return {status:'ok',reply:{
      id:input.step==='fallback' ? input.catalog.find(row=>row.id==='three')?.id ?? null : null}}
    if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    const found=input.documents.some(row=>row.title==='three')
    return {status:'ok',reply:{enough:found,answer:found?'已有依据':'',gap:found?'':'缺少直接依据',
      cites:found?['2.1']:[]}}
  }
  const {evidence}=await run()
  assert.deepEqual(reads,['one','three'])
  assert.equal(evidence.status,'sufficient')
  assert.deepEqual(evidence.trace.directory.map(step=>step.step),['topic','topic','fallback'])
  assert.equal(evidence.citations[0].quote,'original three')
})

test('历史 Wiki 只向模型发送符合版本和生效期的授权原文，能找回未收录目录的已替代条目',async t=>{
  const {run,service,pages,reads}=fixture(t)
  const old=pages.find(page=>page.path==='one')
  Object.assign(old,{level:'project',title:'旧版留存',versions:['1.0.5'],source_context_id:'C003',
    superseded_by:'two',validity:{from:'2025-01-01',to:'2025-02-01',evidence:'历史报告'}})
  const future=pages.find(page=>page.path==='two')
  Object.assign(future,{level:'project',title:'新版留存',versions:['1.0.5'],source_context_id:'C003',
    validity:{from:'2025-02-01',evidence:'新报告'}})
  Object.assign(pages.find(page=>page.path==='private-other'),{
    level:'project',versions:old.versions,validity:old.validity
  })
  service.resolve=()=>({native:true,pages})
  service.layered=()=>({pages})
  const entries=directoryInventory(service,project).map(row=>({...row,topic:row.title,summary:row.title,quote:row.body}))
  const wiki=await compileWiki(entries,null,()=>assert.fail('每个主题只有一个原文'))
  const snapshot={...directorySnapshot(project,entries,wiki),version:'v2'}
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project]} : snapshot
  const queries=[]
  service.search=args=>{queries.push(args);return {scope,hits:[]}}
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if (task==='recall_select') {
      assert.deepEqual(input.catalog.map(row=>row.id),['one'])
      assert.ok(!JSON.stringify(input).includes('新版留存'))
      return {status:'ok',reply:{id:'one'}}
    }
    if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    return {status:'ok',reply:{enough:true,answer:'按旧版计算',gap:'',cites:['1.1']}}
  }
  const {evidence}=await run({query:'当时 2025-01-31 适用的 1.0.5 留存口径',fallback_terms:'["留存"]'})
  assert.equal(evidence?.status,'sufficient')
  assert.deepEqual(reads,['one'])
  assert.equal(queries[1].version,'1.0.5')
  assert.equal(queries[1].as_of,'2025-01-31')
  assert.equal(evidence.citations[0].path,'one')
  assert.deepEqual(evidence.citations[0].source_request,{scope:'context',...scope,layered:true})
  const missing=await run({query:'留存口径',version:'9.0.0'})
  assert.equal(missing.evidence.status,'insufficient')
  assert.deepEqual(reads,['one'])
})


test('网页复用已有命中和证据流程，并排除其他不可见目录',async t=>{
  const {service,reads}=fixture(t)
  const {wikiEvidenceEligible}=await import('../lib/recall/wiki-evidence.mjs')
  const args={...project,query:'ordinary question'}
  const original={scope:project,hits:[{path:'one'}],recall:{lexical:[],time:[],graph:[],profile:[]}}
  service.search=()=>assert.fail('已有四路命中不应再查一次')
  assert.equal(wikiEvidenceEligible(service,args,project),true)
  assert.equal(wikiEvidenceEligible(service,{...args,updated_after:'2026-01-01'},project),false)
  const result=await recallWikiEvidence(service,args,original,{
    visiblePages:()=>service.resolveProfile().pages.filter(row=>['one','two'].includes(row.path)),readSource:row=>service.source({path:row.id}).text
  })
  assert.deepEqual(reads,['one','two'])
  assert.deepEqual(result.hits,original.hits)
  assert.equal(result.evidence.status,'partial')
  assert.equal(result.evidence.citations[0].quote,'original one')
})

test('网页四路结果先返回，证据请求受同源保护并更新同一条历史',async t=>{
  const {createServer}=await import('node:http')
  const {once}=await import('node:events')
  const {MemoryDatabase}=await import('../lib/memory-database.mjs')
  const {configureDirectory,publishDirectory}=await import('../lib/wiki/project-directory.mjs')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-wiki-web-'))
  const database=path.join(root,'data')
  const previous=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=database
  MemoryDatabase.prepare(database).close()
  const {activateSqliteProjectMemory,handleProjectMemory}=await import('../lib/project-memory-http.mjs')
  const service=activateSqliteProjectMemory()
  const listener=createServer((req,res)=>handleProjectMemory(req,res,new URL(req.url,'http://'+req.headers.host)))
  t.after(async ()=>{
    listener.closeAllConnections()
    listener.close()
    await service.inspectionModel.stop()
    service.database.close()
    if (previous===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  const {workspace_id}=service.management.createWorkspace({name:'Wiki 验收空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'Wiki 验收项目',project_type:'product'})
  const projectScope={workspace_id,project_id}
  const original='按 UTC 日去重活跃用户'
  const {createHash}=await import('node:crypto')
  service.importProjectKnowledge({...projectScope,import_key:'metric-test',confirm:true,confirmation_ref:'fixture',
    original:{filename:'rule.md',base64:Buffer.from(original).toString('base64'),sha256:createHash('sha256').update(original).digest('hex')},
    notes:[{title:'活跃人数',concept_key:'active-users',scope:'UTC 日',definition:'按 UTC 日去重活跃用户'}]})
  configureDirectory(service,{enabled:true,scopes:[projectScope]})
  const operations=[]
  const duplicateRead=Promise.withResolvers()
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    operations.push(task)
    if (operations.length===1) await duplicateRead.promise
    if (task==='recall_select') return {status:'ok',reply:{id:input.catalog[0].id}}
    if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    return {status:'ok',reply:{enough:true,answer:'按 UTC 日去重活跃用户',gap:'',cites:[input.documents[0].paragraphs.at(-1).ref]}}
  }

  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  const origin='http://127.0.0.1:'+listener.address().port
  const get=async (query,extra={})=>{
    const qs=new URLSearchParams({scope:'project',...projectScope,query,client_source:'web',...extra})
    const response=await fetch(origin+'/api/memories/search?'+qs,{headers:{'sec-fetch-site':'same-origin'}})
    assert.equal(response.status,200,await response.clone().text())
    return response.json()
  }
  const read=async (request,headers={})=>fetch(origin+'/api/search-history/'+request.id+'/evidence',{
    method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({token:request.token}),
    signal:AbortSignal.timeout(5000)})
  const sameOrigin={origin,'sec-fetch-site':'same-origin'}
  const first=await get('活跃人数')
  assert.equal(first.hits[0].title,'活跃人数')
  assert.ok(first.recall.lexical.length)
  assert.ok(first.evidence_request)
  assert.equal(first.evidence_automatic,true)
  assert.deepEqual(operations,[])
  assert.equal((await read(first.evidence_request)).status,403)
  const history=service.searchHistory
  const readSaved=history.get.bind(history)
  let tokenReads=0
  history.get=id=>{
    const row=readSaved(id)
    if (id===first.evidence_request.id && ++tokenReads===2) duplicateRead.resolve()
    return row
  }
  const [result,duplicate]=await Promise.all([read(first.evidence_request,sameOrigin),read(first.evidence_request,sameOrigin)])
    .finally(()=>{ history.get=readSaved; duplicateRead.resolve() })
  assert.equal(result.status,200,await result.clone().text())
  assert.equal(duplicate.status,200,await duplicate.clone().text())
  const {evidence,verification}=await result.json()
  assert.equal(verification.level,'required')
  assert.equal(verification.adoption_allowed,true)
  assert.deepEqual(await duplicate.json(),{evidence,verification})
  assert.deepEqual(history.get(first.evidence_request.id).verification,verification)
  assert.equal(tokenReads,2)
  assert.equal(evidence.status,'sufficient',JSON.stringify(evidence))
  assert.equal(evidence.citations[0].quote,'按 UTC 日去重活跃用户')
  const document=await fetch(origin+'/api/memories/'+encodeURIComponent(evidence.citations[0].id))
  assert.equal(document.status,200,await document.clone().text())
  assert.match((await document.json()).text,/按 UTC 日去重活跃用户/)
  assert.deepEqual(service.searchHistory.get(first.evidence_request.id).evidence,evidence)
  assert.equal(service.searchHistory.list({workspace_id}).total,1)
  assert.equal((await read(first.evidence_request,sameOrigin)).status,200)
  assert.deepEqual(operations,['recall_judge','recall_verify'])
  assert.equal((await get('活跃人数',{recent:'true'})).evidence_request,undefined)
  const globalResponse=await fetch(origin+'/api/memories/search?'+new URLSearchParams({
    scope:'global',query:'活跃人数',client_source:'web'}),{headers:{'sec-fetch-site':'same-origin'}})
  assert.equal(globalResponse.status,200,await globalResponse.clone().text())
  const globalResult=await globalResponse.json()
  assert.equal(globalResult.evidence_request,undefined)
  assert.deepEqual(globalResult.wiki_evidence_projects,[JSON.stringify([workspace_id,project_id])])
  const repeated=await get('活跃人数')
  assert.equal(repeated.evidence_request.id,first.evidence_request.id)
  assert.equal((await read(first.evidence_request,sameOrigin)).status,400)
  const entries=directoryInventory(service,projectScope)
    .map(row=>({...row,topic:row.archive ? '资料原件' : '活跃统计',summary:row.body,quote:row.body}))
  const wiki=await compileWiki(entries,null,()=>assert.fail('单条来源无需模型编译'))
  publishDirectory(service,projectScope,directorySnapshot(projectScope,entries,wiki),null)
  const saved=await fetch(origin+'/api/settings/ai-directories',{method:'PATCH',
    headers:{'content-type':'application/json',...sameOrigin},body:JSON.stringify({web_trigger:'manual'})})
  assert.equal(saved.status,200)
  const noHits=await get('zz-unmatched-example')
  assert.deepEqual(noHits.hits,[])
  assert.equal(noHits.evidence_automatic,false)
  const off=await get('仅普通词法',{evidence_mode:'off'})
  assert.equal(off.evidence_request,undefined)
  const compact=await get('活跃人数',{response_mode:'compact',top_k:'2'})
  assert.equal(compact.response_mode,'compact')
  assert.equal(compact.hits[0].title,'活跃人数')
  const compactRow=history.rows().find(row=>row.replay?.compact)
  assert.equal(compactRow.replay.trigger,'compact')
  assert.ok(compact.verification)
  assert.deepEqual(compactRow.replay.returned.verification,compact.verification)
  const disabled=await get('仅普通词法',{response_mode:'compact',evidence_mode:'off'})
  assert.equal(disabled.verification,undefined)
  assert.equal(compactRow.replay.returned.hits.length,compact.hits.length)
  assert.equal(history.get(noHits.evidence_request.id).replay.trigger,'manual')
  assert.equal(history.rows().find(row=>row.query==='仅普通词法').replay.trigger,'off')
  const detail=await (await fetch(origin+'/api/search-history/'+compactRow.id)).json()
  assert.equal(detail.replay.run,undefined)
  assert.equal(detail.replay.returned.hits[0].path,compact.hits[0].path)
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<=12*1024)
  assert.deepEqual(operations,['recall_judge','recall_verify'])
  const fallback=await read(noHits.evidence_request,sameOrigin)
  assert.equal(fallback.status,200,await fallback.clone().text())
  const wikiEvidence=(await fallback.json()).evidence
  assert.equal(wikiEvidence.status,'sufficient')
  assert.equal(wikiEvidence.citations[0].route,'directory')
  assert.deepEqual(wikiEvidence.trace.model_steps.map(s=>s.purpose),['source','judge','verify'])
  assert.deepEqual(wikiEvidence.trace.directory.map(step=>step.step),['source'])
  assert.deepEqual(operations,['recall_judge','recall_verify','recall_select','recall_judge','recall_verify'])
  const withGap=await get('活跃统计的证据缺口')
  const feedbackEvidence=[]
  const writeConfig=service.saveConfigRecord.bind(service)
  service.saveConfigRecord=(kind,key,...args)=>{
    if (key==='wiki-inspection-feedback') feedbackEvidence.push(history.get(withGap.evidence_request.id).evidence)
    return writeConfig(kind,key,...args)
  }
  service.inspectionModel.recallEvidence=async ({task,input})=>task==='recall_select'
    ? {status:'ok',reply:{id:input.catalog[0].id}}
    : {status:'ok',reply:{enough:false,answer:'',gap:'缺少支持这一限定的证据',cites:[]}}
  const reportedGap=await read(withGap.evidence_request,sameOrigin)
  assert.equal(reportedGap.status,200,await reportedGap.clone().text())
  const missingEvidence=(await reportedGap.json()).evidence
  assert.equal(missingEvidence.status,'insufficient')
  assert.deepEqual(feedbackEvidence,[missingEvidence])
  configureDirectory(service,{enabled:false,scopes:[projectScope]})
  assert.deepEqual(await (await read(repeated.evidence_request,sameOrigin)).json(),{evidence:null})
  assert.equal((await get('活跃人数')).evidence_request,undefined)
})

test('默认六次模型调用预算包含目录选择，不额外发起第七次',async t=>{
  const {run,service}=fixture(t)
  service.inspectionModel.recallEvidence=async ({task,input})=>({status:'ok',reply:
    task==='recall_select'?{id:input.catalog[0].id}:task==='recall_verify'?{supported:false,gap:'不足'}:
    {enough:true,answer:'猜测',gap:'',cites:['1.1']}})
  const {evidence}=await run()
  assert.equal(evidence.trace.model_calls,6)
  assert.equal(evidence.reason,'model_call_limit')
})

test('缺口补证保留首轮引用，严格范围不扩展，补证后复核全部必要项',async t=>{
  const {run,pages,service,reads}=fixture(t)
  pages[1].definition='ad_show 统计展示事件'
  service.source=({path})=>{reads.push(path);return {text:pages.find(row=>row.path===path).definition}}
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    const full=(input.documents??input.citations).length===2
    const gap=full?'':'缺少 ad_show'
    const claims=[{id:'C1',required:true,cites:['1.1'],text:'original one'},
      {id:'C2',required:true,cites:full?['2.1']:[],text:'展示事件'}]
    return {status:'ok',reply:task==='recall_verify'?{supported:full,gap,
      reviews:claims.map(c=>({id:c.id,status:c.cites.length?'verified':'missing',required:true,gap:c.cites.length?'':gap}))}:
      {enough:full,answer:'核对两项',gap,cites:claims.flatMap(c=>c.cites),claims}}
  }
  const strict=await run({source_ids:['one']})
  assert.equal(strict.evidence.status,'partial')
  assert.deepEqual(reads,['one'])
  const {evidence}=await run({source_ids:['one'],source_mode:'preferred'})
  assert.equal(evidence.status,'sufficient')
  assert.deepEqual(evidence.citations.map(c=>c.quote),['original one','ad_show 统计展示事件'])
  assert.equal(evidence.trace.model_calls,4)
  assert.equal(evidence.trace.supplement.read,1)
})

test('补查输出无效时保留首轮已核验事实及引文，不能当作完整结论',async t=>{
  const {run,pages,service}=fixture(t)
  pages[1].definition='ad_show 展示事件'
  const claims=[{id:'C1',required:true,cites:['1.1'],text:'original one'},
    {id:'C2',required:true,cites:[],text:'缺少 ad_show'}]
  service.inspectionModel.recallEvidence=async ({task,input})=>({status:'ok',reply:
    task==='recall_verify'?{supported:false,gap:'缺少 ad_show',reviews:claims.map(c=>({
      id:c.id,status:c.cites.length?'verified':'missing',required:true,gap:''}))}:
    input.documents.length===1?{enough:false,answer:'original one',gap:'缺少 ad_show',cites:['1.1'],claims}:{}})
  const {evidence}=await run({source_ids:['one'],source_mode:'preferred'})
  assert.equal(evidence.trace.supplement.stop,'invalid_judgment')
  assert.equal(evidence.status,'partial')
  assert.equal(evidence.answer,'original one')
  assert.equal(evidence.citations[0].quote,'original one')
})

test('逐篇补读，首篇解决即停，否则只按剩余缺项再选一篇',async t=>{
  for(const limit of [2,3]){
    const {service,pages,run,reads}=fixture(t)
    pages[1].title='ad_show'
    pages[2].definition='ad_show click_rate'
    pages[3].title='click_rate'
    service.source=({path})=>{reads.push(path);return {text:pages.find(p=>p.path===path).definition}}
    service.inspectionModel.recallEvidence=async ({task,input})=>{
      const done=reads.length===limit
      const gap=done?'':reads.length===1?'ad_show':'click_rate'
      const claims=[{id:'C1',required:true,cites:['1.1'],text:'original one'},
        {id:'C2',required:true,cites:done?[limit+'.1']:[],text:gap||'完整'}]
      return {status:'ok',reply:task==='recall_verify'?{supported:done,gap,
        reviews:claims.map(c=>({id:c.id,status:c.cites.length?'verified':'missing',required:true,gap:''}))}:
        {enough:done,answer:'核验',gap,cites:claims.flatMap(c=>c.cites),claims}}
    }
    const {evidence}=await run({source_ids:['one'],source_mode:'preferred'})
    assert.deepEqual(reads,['one','two','four'].slice(0,limit))
    assert.equal(evidence.trace.supplement.read,limit-1)
    assert.equal(evidence.trace.model_calls,limit*2)
    assert.equal(evidence.status,'sufficient')
  }
})

test('复核主答案仅含必要事实，补充材料保留冲突检查和审核明细',async t=>{
  const {run,service}=fixture(t)
  const claims=[{id:'C1',required:true,text:'主结论',cites:['1.1']},
    {id:'C2',required:false,text:'旁证',cites:['2.1']}]
  let checked
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if(task==='recall_verify'){
      checked=input
      return {status:'ok',reply:{supported:true,gap:'',reviews:claims.map(c=>({
        id:c.id,required:c.required,status:c.required?'verified':'missing',gap:c.required?'':'题外缺口'}))}}
    }
    return {status:'ok',reply:{enough:true,answer:'主结论和旁证',gap:'',cites:['1.1','2.1'],claims}}
  }
  const {evidence}=await run({source_ids:['one','two']})
  assert.equal(checked.answer,'主结论')
  assert.equal(checked.citations.length,2)
  assert.equal(evidence.status,'sufficient')
  assert.equal(evidence.citations.length,1)
  assert.deepEqual(evidence.trace.decisions.at(-1).supplementary,[{id:'C2',status:'missing'}])
})

test('补查复核逐项裁决，附加解释缺证仍保留主项引文',async t=>{
  const {run,service,pages}=fixture(t)
  pages[1].title='注册时长'
  pages[1].definition='注册时长以全体报名者为分母'
  service.source=({path})=>({text:pages.find(p=>p.path===path).definition})
  let reviewed
  service.inspectionModel.recallEvidence=async ({task,input})=>{
    if(task==='recall_judge'){
      const found=input.documents.length>1
      const claims=[{id:'C1',text:'原事实',required:true,cites:['1.1']},
        {id:'C2',text:found?'注册时长分母是全体报名者，包括尚未签到的报名者。':'注册时长',required:true,cites:found?['2.1']:[]}]
      return {status:'ok',reply:{enough:found,answer:'拟答',claims,cites:claims.flatMap(c=>c.cites),gap:found?'':'注册时长'}}
    }
    reviewed=input.claims
    const done=reviewed.length===3
    return {status:'ok',reply:{supported:done,gap:done?'':'注册时长',reviews:reviewed.map((c,i)=>({
      id:c.id,status:i<2&&c.cites.length?'verified':'missing',required:i<2,outside_question:i===2,gap:i===2?'尚未签到者缺证':''}))}}
  }
  const {evidence}=await run({source_ids:['one'],source_mode:'preferred'})
  assert.equal(reviewed.length,3)
  assert.equal(evidence.status,'sufficient')
  assert.ok(evidence.answer.includes('全体报名者'))
  assert.ok(!evidence.answer.includes('签到'))
  assert.deepEqual(evidence.citations.map(c=>c.ref),['1.1','2.1'])
})

test('名称关联缺证时保留独立核实的方法，不放行整体或带回无关引用',async t=>{
  const {run,service}=fixture(t)
  const claims=[{id:'C1',text:'先核对来源',required:true,cites:['1.1']},
    {id:'C2',text:'名称对应',required:true,cites:[]}]
  for(const reportedBy of ['recall_judge','recall_verify']){
    service.inspectionModel.recallEvidence=async({task,instruction})=>{
      assert.match(instruction,/general_only/)
      return {status:'ok',reply:{general_only:task===reportedBy,gap:'',
        ...(task==='recall_verify'?{supported:true,can_revise:true,reviews:claims.map(c=>({
          id:c.id,status:c.cites.length?'verified':'missing',gap:'',required:true}))}:
          {enough:true,answer:'待审',claims,cites:['1.1','2.1']})}}
    }
    const {evidence}=await run({query:'Example Wiki',source_ids:['one','two']})
    assert.equal(evidence.status,'partial')
    assert.match(evidence.answer,/未核实名称对应关系.*\n先核对来源/)
    assert.match(evidence.gap,/名称与方法/)
    assert.deepEqual(evidence.citations.map(c=>c.ref),['1.1'])
    assert.equal(evidence.trace.model_calls,2)
  }
})

test('案例复核发现漏答建议后补齐，保留实测项，不给只问结果的请求补建议',async t=>{
  const {run,service}=fixture(t)
  service.source=()=>({text:'流量增长。建议分开验证渠道与素材。'})
  const observed={id:'C1',text:'流量增长',required:true,cites:['1.1']}
  const advice={...observed,id:'C2',text:'建议分开验证渠道与素材'}
  service.inspectionModel.recallEvidence=async({task,input,instruction})=>{
    const revised=input.step==='revision'
    const only=input.question.includes('只看')
    const claims=revised?[observed,advice]:[observed]
    if(task==='recall_judge'){
      if(revised)assert.match(instruction,/补入独立建议项/)
      return {status:'ok',reply:{enough:true,answer:'拟答',claims,cites:['1.1'],gap:''}}
    }
    assert.equal(instruction.includes('逐条检查同一案例'),!only)
    const supported=only||revised
    return {status:'ok',reply:{supported,can_revise:!supported,gap:supported?'':'漏答原文建议',
      reviews:claims.map(c=>({id:c.id,status:'verified',required:true,gap:''}))}}
  }
  for(const query of ['研究案例','研究案例只看结果']){
    const {evidence}=await run({query,source_ids:['one']})
    assert.equal(evidence.status,'sufficient')
    assert.equal(evidence.answer,query.includes('只看')?observed.text:observed.text+'\n'+advice.text)
    assert.equal(evidence.claims[0].round,1)
  }
})

test('修订丢失逐项编号时保留已独立复核的答案与原引用，禁止自由文本放行',async t=>{
  const {run,service}=fixture(t)
  const claims=[{id:'C1',text:'original one',required:true,cites:['1.1']},
    {id:'C2',text:'缺少条件',required:true,cites:[]}]
  service.inspectionModel.recallEvidence=async ({task,input})=>({status:'ok',reply:
    task==='recall_verify'?{supported:false,can_revise:true,gap:'缺少条件',reviews:claims.map(c=>({
      id:c.id,status:c.cites.length?'verified':'missing',required:true,gap:''}))}:
    input.step==='revision'?{enough:true,answer:'强行改写',gap:'',cites:['1.1']}:
    {enough:false,answer:'original one',gap:'缺少条件',cites:['1.1'],claims}})
  const {evidence}=await run({source_ids:['one']})
  assert.equal(evidence.status,'partial')
  assert.equal(evidence.trace.stop,'invalid_judgment')
  assert.equal(evidence.answer,'original one')
  assert.equal(evidence.citations[0].quote,'original one')
})
