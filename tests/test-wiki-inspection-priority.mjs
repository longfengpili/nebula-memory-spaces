import test from 'node:test'
import assert from 'node:assert/strict'
import {readWikiFeedback, recordWikiFeedback, wikiPriorityCandidates, finishWikiPriority, wikiPriorityWork} from '../lib/wiki/wiki-inspection-priority.mjs'
import {directoryInventory, directoryKey, directorySnapshot, publishDirectory} from '../lib/wiki/project-directory.mjs'
import {maintainDirectories, directoryInspectionState} from '../lib/wiki/directory-inspection.mjs'

const day=86_400_000
const now=20*day
const scope={workspace_id:'studio',project_id:'P1',context_id:'C001'}
const project={workspace_id:'studio',project_id:'P1'}
const first={id:'active',topic:'广告展示',scope:'全体活跃用户',version:'v1',source_context_id:'C001',
  ...project,title:'全体活跃人均广告展示',body:'全体活跃人均广告展示以活跃用户为分母。'}
const correct={...first,id:'fresh',scope:'首日新增用户',title:'首日新增人均广告展示',body:'首日新增人均广告展示以新增用户为分母。'}
const restricted={...correct,id:'restricted',source_context_id:'C002'}
const query='首日新增人均广告展示怎么计算？'
const service=()=>{
  const values=new Map()
  return {database:{transaction:run=>run()},
    workspace:()=>({storage:'native'}), bindings:()=>[{project_id:'P1',context_id:'C001'}],verifyBinding:(_,row)=>row,
    configRecord:(kind,key)=>structuredClone(values.get(key)),
    saveConfigRecord:(kind,key,value)=>values.set(key,structuredClone(value))}
}
const found=(reads=[correct],queries=[query],conditions=undefined)=>({
  status:'sufficient',citations:[{path:reads.at(-1).id,quote:reads.at(-1).body}],
  trace:{reads:reads.map(row=>({path:row.id,version:row.version})),queries,conditions,decisions:[
    ...reads.slice(1).map(()=>({enough:false,verification:'not_requested'})),{enough:true,verification:'supported'}]}
})
const missing=()=>({status:'insufficient',citations:[],trace:{queries:[query],reads:[{path:correct.id,version:correct.version}],
  decisions:[{enough:false}]}})
function record(store,evidence,task,at=now,options={}) {
  return recordWikiFeedback(store,{scope,query,task,evidence,pages:[first,correct,restricted],
    summaries:new Map([[correct.id,correct],[first.id,first],[restricted.id,restricted]]),...options},at)
}

test('补查需反复在独立任务恢复证据，同任务和连续网页点击不刷分',()=>{
  const store=service()
  const feedback=found([correct],[query,'补查一','补查二'])
  record(store,feedback,'one')
  record(store,feedback,'one',now+1)
  const mixed=service()
  record(mixed,feedback,'one')
  record(mixed,missing(),'two')
  assert.equal(wikiPriorityCandidates(mixed,now).length,0)
  record(store,feedback,'two')
  assert.equal(wikiPriorityCandidates(store,now+1).length,0)
  record(store,feedback,'three')
  assert.equal(wikiPriorityCandidates(store,now+1)[0].score,3)
  const web=service()
  record(web,feedback,undefined)
  record(web,feedback,undefined,now+100)
  assert.equal(readWikiFeedback(web,now+100).events.length,1)
})

test('明确首篇不适用可直接加急，多篇互补、假引文、失败和越权均不触发',()=>{
  const feedback=found([first,correct])
  const store=service()
  record(store,feedback,'one')
  assert.equal(wikiPriorityCandidates(store,now)[0].score,5)
  const negatives=service()
  record(negatives,found([{...first,scope:'首日新增用户',title:'首日新增次数'},correct]),'complement',
    now,{pages:[{...first,scope:'首日新增用户',title:'首日新增次数'},correct]})
  record(negatives,found([first,restricted]),'unauthorized')
  record(negatives,{...feedback,status:'incomplete',reason:'model_quota'},'failed')
  record(negatives,{...feedback,citations:[{path:correct.id,quote:'不存在的引文'}]},'forged')
  assert.equal(readWikiFeedback(negatives,now).events.length,0)
  assert.equal(wikiPriorityCandidates(negatives,now).length,0)
})

test('缺证据触发主题复核，未定位和历史条件单独累计',()=>{
  const store=service()
  record(store,missing(),'one')
  assert.equal(wikiPriorityCandidates(store,now).length,0)
  record(store,missing(),'two')
  assert.equal(wikiPriorityCandidates(store,now)[0].score,6)
  const other=service()
  record(other,missing(),'one',now,{query:'无法定位的人效问题',summaries:new Map()})
  record(other,found([first,correct],[query],{version:'13.1',as_of:'2026-10-02'}),'historical')
  assert.equal(wikiPriorityCandidates(other,now).length,0)
  const events=readWikiFeedback(other,now).events
  assert.equal(events.filter(event=>event.kind==='unlocated').length,1)
  assert.equal(events.filter(event=>event.conditions?.version==='13.1').length,1)
  assert(!JSON.stringify(events).includes(query))
})

test('领取时重查来源归属、历史版本和七天冷却，允许新证据重排',()=>{
  const store=service()
  record(store,found([first,correct]),'one')
  const [candidate]=wikiPriorityCandidates(store,now)
  const state={entries:[first,correct,restricted]}
  const work=wikiPriorityWork(candidate,state,now)
  assert.deepEqual(work.entries.map(row=>row.id),['fresh','active'])
  assert(!wikiPriorityWork(candidate,{entries:[first,{...correct,version:'v2'},restricted]},now))
  assert(!wikiPriorityWork(candidate,{entries:[{...first,version:'v2'},correct,restricted]},now))
  finishWikiPriority(store,work,now)
  assert(!wikiPriorityWork(wikiPriorityCandidates(store,now+1)[0],state,now+1))
  assert(wikiPriorityWork(wikiPriorityCandidates(store,now+1)[0],{entries:[first,correct,{...correct,id:'new-member'}]},now+1))
  record(store,found([first,correct]),'two',now+2)
  assert(!wikiPriorityWork(wikiPriorityCandidates(store,now+2)[0],state,now+2))
  const additional=found([first,correct])
  additional.citations[0].quote='以新增用户为分母。'
  record(store,additional,'three',now+3)
  assert(wikiPriorityWork(wikiPriorityCandidates(store,now+3)[0],state,now+3))
  assert.equal(wikiPriorityCandidates(store,now+15*day).length,0)
})

test('巡检结束保存进度时保留巡检过程中刚写入的反馈',()=>{
  const store=service()
  record(store,found([first,correct]),'one')
  const work=wikiPriorityWork(wikiPriorityCandidates(store,now)[0],{entries:[first,correct]},now)
  record(store,missing(),'in-flight',now+20)
  finishWikiPriority(store,work,now)
  assert.equal(readWikiFeedback(store,now+20).events.length,2)
})

test('自动巡检优先同一目录来源，三个优先批次后归还普通巡检进度',async()=>{
  const store=service()
  const mapped=[...Array.from({length:9},(_,i)=>({path:'a'+i,title:'普通巡检'+i,topic:'正常'+i})),
    ...Array.from({length:4},(_,i)=>({path:'z'+i,title:'优先检查广告'+i,topic:'广告'+i})),
    {path:'hidden',title:'其他目录私有材料',topic:'广告0',source_context_id:'C002'}]
    .map(row=>({...row,definition:row.title+'以实际事件为依据。',source_context_id:row.source_context_id ?? 'C001'}))
  const calls=[]
  Object.assign(store,{workspace:()=>({storage:'native'}),resolveProfile:()=>({pages:mapped}),
    bindings:()=>[{project_id:'P1',context_id:'C001'}],verifyBinding:(_,row)=>row,
    inspectionModel:{recallEvidence:async job=>{
      const batch=Array.isArray(job.input) ? job.input : job.input.entries
      calls.push(batch.map(row=>row.id))
      if (!batch.some(row=>row.id.startsWith('a'))) assert(!JSON.stringify(job.input).includes('其他目录私有材料'))
      return {status:'ok',reply:{findings:[]}}
    }}})
  store.saveConfigRecord('settings','ai-directory-settings',{enabled:true,scopes:[project],inspection:true})
  const sources=directoryInventory(store,project)
  const sourcesById=new Map(sources.map(row=>[row.id,row]))
  const entries=mapped.map(row=>({...sourcesById.get(row.path),topic:row.topic,summary:row.title,quote:row.definition}))
  publishDirectory(store,project,directorySnapshot(project,entries),null)
  for (const source of entries.filter(row=>row.id.startsWith('z'))) {
    const evidence={status:'insufficient',trace:{reads:[],queries:[source.title]}}
    for (const task of ['attempt-one','attempt-two']) recordWikiFeedback(store,{
      scope,query:source.title,task,evidence,pages:[source],summaries:new Map([[source.id,source]])
    },now)
  }
  for (let i=0;i<5;i++) await maintainDirectories(store,now+i)
  assert.deepEqual(calls.map(batch=>batch[0][0]),['z','z','z','a','z'])
  assert.equal(directoryInspectionState(store,project).checked,8)
  const audit=store.configRecord('settings',directoryKey(project)+'/inspection')
  assert.equal(audit.cursor,8)
})

import {prioritizeGap,blockedGap} from '../lib/wiki/wiki-inspection-priority.mjs'
test('缺口按来源版本和任务去重，过期、撤权、历史或停用时不进入当前巡检',()=>{
  const store=service()
  const evidence={...missing(),claims:[{status:'missing',required:true,gap:'缺少 ad_show 定义'}]}
  for(const task of ['a','a'])record(store,evidence,task)
  assert.equal(readWikiFeedback(store,now).events.length,1)
  assert.equal(wikiPriorityCandidates(store,now).length,0)
  record(store,evidence,'b')
  const [candidate]=wikiPriorityCandidates(store,now)
  assert.equal(candidate.rows.length,2)
  assert.equal(candidate.rows[0].gap.category,'字段')
  assert.ok(!JSON.stringify(candidate).includes('ad_show'))
  assert.ok(!wikiPriorityWork(candidate,{entries:[{...correct,version:'v2'}]},now))
  assert.equal(wikiPriorityCandidates(store,now+8*day).length,0)
  assert.equal(readWikiFeedback(store,now+91*day).events.length,0)
  store.saveConfigRecord('settings','ai-directory-settings',{navigation:{gap_inspection:false}})
  assert.equal(wikiPriorityCandidates(store,now).length,0)
  const old=service()
  for(const task of ['a','b'])record(old,{...evidence,trace:{...evidence.trace,conditions:{known_at:'2026-01-01'}}},task)
  assert.equal(wikiPriorityCandidates(old,now).length,0)
  const human=service()
  record(human,evidence,'a')
  assert.equal(prioritizeGap(human,{query,scope,evidence,task_id:'a'},now),1)
  assert.equal(wikiPriorityCandidates(human,now).length,1)
  const blocked=service()
  record(blocked,evidence,'b')
  assert.equal(blockedGap(blocked,scope,'b',['business:'+JSON.stringify(['studio',correct.id])],now),1)
  assert.equal(wikiPriorityCandidates(blocked,now).length,1)
})
