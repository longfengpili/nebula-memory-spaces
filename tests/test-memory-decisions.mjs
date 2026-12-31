import test from 'node:test'
import assert from 'node:assert/strict'
import {guardCapture,memoryIntent} from '../lib/decisions/intent.mjs'

test('临时要求、偏好和禁止保存不能混入正式交付',()=>{
  for(const [value,expected] of [['这次报告不用图表','task'],['以后周报写三条','preference'],['不要保存地址','private']]){
    assert.equal(memoryIntent(value),expected)
    assert.throws(()=>guardCapture({definition:value}))
  }
  guardCapture({definition:'指标按本次登录时间分组'})
})

import {usagePolicy,selectContext} from '../lib/decisions/context.mjs'
test('条件和按需画像只在已有权限内选择，保留冲突',()=>{
  const g={personal:[{id:'a',usage_policy:{key:'layout'}},{id:'rule'}],conflicts:[1],
    workspace:[{id:'b',usage_policy:usagePolicy({mode:'conditional',domains:['design'],key:'layout'})}],
    project:[{id:'c',usage_policy:{mode:'on_demand',key:'layout'}}]}
  const r=selectContext(g,{domains:['design'],requested:['other']})
  assert.deepEqual(r.personal,[{id:'rule'}])
  assert.deepEqual(r.workspace,g.workspace)
  assert.deepEqual(r.conflicts,[1])
  assert.deepEqual(selectContext(g,{domains:['design'],requested:['c']}).workspace,[])
  assert.throws(()=>usagePolicy({mode:'conditional',domains:[]}))
})

import {usageTrace} from '../lib/decisions/context.mjs'
test('候选、精简返回、阅读、输入与任务回执分别取证',()=>{
  const row={hits:[{id:'a'},{id:'b'}],replay:{compact:true,returned:{hits:[{id:'b'}]}}}
  assert.equal(usageTrace(row).task_matches,null)
  row.evidence={trace:{reads:[{id:'a'}],model_steps:[{sent:false,document_numbers:[1]}]}}
  assert.equal(usageTrace(row).model_documents,null)
  row.evidence.trace.model_document_numbers=[1]
  assert.deepEqual(usageTrace(row,['a','b']).task_matches,['b'])
  assert.equal(usageTrace(row).model_documents,1)
  Object.assign(row.evidence.trace,{reused:true,model_calls:0})
  assert.equal(usageTrace(row).model_documents,0)
  assert.equal(usageTrace(row).wiki_reads,0)
})

test('版本、任务与半开时间窗只收窄，不用现行画像冒充历史',()=>{
  const from='2026-01-01T00:00:00Z',until='2026-01-02T00:00:00Z'
  const policy=usagePolicy({mode:'always',versions:['104'],task_id:'T002',context_id:'c1',from,until})
  const groups={scope:{context_id:'c1'},personal:[{id:'x',usage_policy:policy}]}
  const select=extra=>selectContext(groups,{version:'104',task_id:'T002',as_of:from,...extra}).personal.length
  assert.equal(select({}),1)
  for(const extra of [{version:'1041'},{task_id:'T003'},{as_of:until},{known_at:from}])assert.equal(select(extra),0)
  assert.throws(()=>usagePolicy({...policy,context_id:undefined}))
  assert.throws(()=>usagePolicy({...policy,until:from}))
  assert.throws(()=>usagePolicy({...policy,from:'2026-02-30T00:00:00Z'}))
})

import {DatabaseSync} from 'node:sqlite'
import {inspectChange} from '../lib/decisions/receipt.mjs'
test('未找到不推断物理删除，旧修订不冒认当前状态',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec("CREATE TABLE profiles(origin,entry_id,attributes,owner_level,selection,status);CREATE TABLE personal_profile_revisions(profile_id)")
    assert.equal(inspectChange(db,'profile','p','old').physical_deletion,'unknown')
    db.prepare("INSERT INTO profiles VALUES('text','p',?,'personal',?,'published')").run(
      JSON.stringify({profile_revision:'new',enabled:true}),JSON.stringify({enabled:false}))
    const check=inspectChange(db,'profile','p','old')
    assert.equal(check.enabled,false)
    assert.equal(check.version_matches,false)
  }finally{db.close()}
})

import {adoptionTieBreak,choosePriority} from '../lib/wiki/adoption-priority.mjs'
test('仅同分同范围有效版本受正式采用影响，旧证据和跨目录不计',()=>{
  const scope={workspace_id:'w',project_id:'p',context_id:'ctx'}
  const entries=[{id:'m',version:'v1'}]
  const priority={scope,rows:[{request_context:scope}],entries,score:3,at:2}
  const event={...scope,at:3,sources:entries}
  assert.equal(adoptionTieBreak(priority,[{...event,context_id:'elsewhere'},
    {...event,workspace_id:'other'},{...event,at:6},{...event,at:-2e9},
    {...event,sources:[{id:'m',version:'v0'}]}],5),0)
  assert.equal(adoptionTieBreak(priority,Array(5).fill(event),5),3)
  const service={configRecord:()=>[event]}
  const earlier={priority:{...priority,entries:[],at:1}},used={priority}
  assert.equal(choosePriority(service,[earlier,used],5),used)
  earlier.priority.score=4
  assert.equal(choosePriority(service,[earlier,used],5),earlier)
})

import {ProfileSelections,priorProfileSelections} from '../lib/profiles/profile-selections.mjs'
test('引用画像的策略保留在选用记录，取消选用后重选仍有效',()=>{
  const rows=new Map()
  const store=new ProfileSelections('.',null,{records:()=>[...rows],writeRecord:(_,owner,id,row)=>rows.set(id,row)})
  const item={id:'a',title:'规则',definition:'test',source:{revision:'v1'},memory_reference:true}
  const set=(enabled,usage_policy)=>store.set('personal',null,item,{id:item.id,enabled,usage_policy})
  set(true)
  set(true,{mode:'on_demand'})
  set(false)
  set(true)
  assert.equal(store.resolve('personal',null,[item]).items[0].usage_policy.mode,'on_demand')
  assert.equal(priorProfileSelections(rows.get('a'))[1].enabled,false)
  assert.equal(item.usage_policy,undefined)
  assert.throws(()=>set(true,{mode:'conditional'}))
})

import {appendInputReport,reportLocalInput} from '../lib/decisions/input-report.mjs'
test('输入声明只认本轮实际返回，去重、拒绝改写、丢弃越界请求',()=>{
  const row={hits:[{id:'a'},{id:'b'}],replay:{run:'r',compact:true,returned:{hits:[{id:'b'}]}}}
  const data={navigation_ref:'id.r',call_id:'call1',positions:[1,1]}
  const result=appendInputReport(row,data)
  assert.deepEqual(result.positions,[1])
  assert.equal(usageTrace(row).client_input[0].id,"b")
  assert.deepEqual(appendInputReport(row,data),result)
  assert.equal(row.input_reports.length,1)
  for(const change of [{positions:[]},{positions:[2]},{prompt:'bad'},{positions:[-1]}])
    assert.throws(()=>appendInputReport(row,{...data,...change}))
  assert.throws(()=>reportLocalInput({updateRun:(id,fn)=>fn(row)},{...data,navigation_ref:'id.old'}))
  assert.equal(usageTrace(row).task_matches,null)
})

import {rememberAdoption} from '../lib/wiki/adoption-priority.mjs'
test('空间与个人的正式采用只影响对应层当前版本，同一任务多来源只计一次',()=>{
  let events=[]
  const service={configRecord:()=>events,saveConfigRecord:(_,__,value)=>{events=value}}
  const scope={workspace_id:'w',project_id:'p',context_id:'ctx'}
  const pages=[
    {level:'company',path:'native/a'},{level:'company',path:'native/b'},
    {level:'personal',path:'personal/c'},{level:'personal_knowledge',path:'source-archive:d:v001'},
    {level:'linked_scene',path:'native/e'},{level:'company',path:'native/f',workspace_id:'outside'},
    {level:'project',path:'native/g',origin_project_id:'elsewhere'},
    {level:'company',path:'native/h',superseded_by:'i'}]
  const ids=pages.map(({level,path})=>path.startsWith('source-archive:')?path:
    'business:'+JSON.stringify([level==='personal'?'personal':'w',path]))
  rememberAdoption(service,scope,ids,pages,1)
  const entries=events[0].sources
  assert.deepEqual(entries.map(e=>e.layer),['workspace','workspace','personal','personal'])
  const count=(owner,items=entries)=>adoptionTieBreak({scope:owner,entries:items,rows:[]},events,2)
  assert.equal(count({workspace_id:'w'}),1)
  assert.equal(count({workspace_id:'z'}),0)
  assert.equal(count({}),1)
  assert.equal(count({},entries.slice(0,2)),0)
  assert.equal(count({workspace_id:'w'},entries.slice(2)),0)
  assert.equal(count({},entries.map(e=>({...e,version:'changed'}))),0)
  assert.equal(count({workspace_id:'w',project_id:'q'}),0)
})

test('零命中时可回报 Wiki 引用，精简返回按实际序号，正式采用独立去重',()=>{
  const row={hits:[],replay:{compact:true,returned:{hits:[],citation_positions:[2]}},
    evidence:{citations:[{id:'hidden'},{id:'b'}],trace:{reads:[{id:'b'}],model_document_numbers:[1]}}}
  const report={call_id:'agent1',positions:[],citation_positions:[1,1]}
  assert.equal(usageTrace(row).client_citations,null)
  assert.deepEqual(appendInputReport(row,report).citation_positions,[1])
  appendInputReport(row,report)
  assert.equal(row.input_reports.length,1)
  for(const positions of [[2],[0],['1'],null,[]])
    assert.throws(()=>appendInputReport(row,{...report,citation_positions:positions}))
  assert.throws(()=>appendInputReport(row,{...report,call_id:'bad',positions:[1]}))
  assert.equal(usageTrace(row).task_match_count,null)
  assert.equal(usageTrace(row,['hidden','b']).task_match_count,1)
  assert.deepEqual(usageTrace(row).client_citations,[1])
  assert.equal(usageTrace(row).returned,0)
  assert.equal(usageTrace(row).returned_citations,1)
  const mixed={hits:[{id:'b'}],evidence:row.evidence,navigation:[{action:'source'}]}
  assert.equal(usageTrace(mixed).source_reads,1)
  assert.equal(usageTrace(mixed,['b']).task_match_count,1)
})
