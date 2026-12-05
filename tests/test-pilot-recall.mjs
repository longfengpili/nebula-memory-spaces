import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {directoryInventory,directoryKey,directorySnapshot} from '../lib/project-directory.mjs'
import {compileWiki} from '../lib/directory-wiki.mjs'
import {pilotRecall} from '../lib/pilot-recall.mjs'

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
  for(const result of [await run({project_id:'P000002'}),await run({},'web'),await run({version:'1.0.5'}),await run({evidence_pilot:'0'})]) {
    assert.equal(result.evidence,undefined)
  }
  assert.equal(reads.length,0)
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
  }
})

test('拟判够时复核引文，不能支持的结论不返回且预算仍为三篇',async t=>{
  const {run,service,reads}=fixture(t)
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
  service.configRecord=(_,key)=>key==='ai-directory-settings' ? {enabled:true,scopes:[project,space,{}]} : records.get(key)
  const calls=[]
  service.inspectionModel.recallEvidence=async job=>{
    if(job.task!=='recall_select') return {status:'ok',reply:{enough:false,answer:'仍缺项目证据',gap:'缺口',cites:['1.1']}}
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
  assert.equal(evidence.trace.directory[1].step,'fallback')
  assert.equal(evidence.citations[0].quote,'original three')
})
