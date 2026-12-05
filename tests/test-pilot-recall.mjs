import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {directoryInventory} from '../lib/project-directory.mjs'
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
