import assert from 'node:assert/strict'
import {test} from 'node:test'
import {configureDirectory,directoryKey,directoryState,refreshDirectory} from '../lib/wiki/project-directory.mjs'
import {directoryInspectionState,inspectDirectory,maintainDirectories,reviewDirectoryFinding} from '../lib/wiki/directory-inspection.mjs'

const scope={workspace_id:'secretpagetile',project_id:'P000001'}
function fixture() {
  const records=new Map(), pages=[{path:'native/a',title:'付费用户留存',definition:'回访用有效事件判断。'}]
  const service={workspace:()=>({storage:'native'}),projectProfileScope:()=>scope,resolveProfile:()=>({pages}),
    database:{transaction:fn=>fn()},
    configRecord:(_,key)=>structuredClone(records.get(key)),
    saveConfigRecord:(_,key,value)=>records.set(key,structuredClone(value)),
    inspectionModel:{
      directoryBatch:async ({sources})=>({status:'ok',reply:{entries:sources.map(({id})=>
        ({id,topic:'充值留存',summary:'回访',quote:'【S1】'}))}}),
      recallEvidence:async job=>job.task==='directory_review' ? {status:'ok',reply:{decisions:job.input.map(({id})=>
        ({id,supported:true,reason:'原文明确使用有效事件'}))}} : {status:'ok',reply:{findings:[{
        id:'native/a',topic:'活跃留存',summary:'按有效事件判断回访',reason:'回访口径与主题不相符',quote:'【S1.1】'
      }]}}
    }}
  configureDirectory(service,{enabled:true,scopes:[scope],inspection:true})
  return {service,pages}
}
test('巡检提议经模型核验后自动发布修订',async()=>{
  const {service,pages}=fixture()
  assert.deepEqual(await maintainDirectories(service),{status:'updated'})
  const original=directoryState(service,scope)
  assert.equal(original.entries[0].topic,'充值留存')
  assert.deepEqual(await inspectDirectory(service,scope),{status:'inspected'})
  const updated=directoryState(service,scope)
  assert.notEqual(updated.version,original.version)
  assert.equal(updated.entries[0].topic,'活跃留存')
  assert.equal(pages[0].definition,'回访用有效事件判断。')
  assert.equal(directoryInspectionState(service,scope).findings[0].status,'applied')
})
test('原文变化使旧目录和待审建议失效，暂停后不调模型',async()=>{
  const {service,pages}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{}])
  const [issue]=directoryInspectionState(service,scope).findings
  pages[0].definition='统计窗口内首次回访。'
  assert.equal(directoryState(service,scope).stale,1)
  assert.equal(directoryInspectionState(service,scope).findings[0].status,'pending')
  assert.throws(()=>reviewDirectoryFinding(service,scope,{review_id:issue.review_id,decision:'accept'}),/已变化/)
  configureDirectory(service,{inspection:false})
  await assert.rejects(inspectDirectory(service,scope),/启用/)
  assert.equal(directoryState(service,scope).entries.length,0)
})

test('巡检收到知识页的可核验摘要，自动应用后重建受影响的页并保留记录',async()=>{
  const {service,pages}=fixture()
  pages.push({...pages[0],path:'native/b',title:'留存窗口'})
  const previous=service.inspectionModel.directoryBatch
  service.inspectionModel.directoryBatch=async job=>job.task==='directory_wiki' ? {status:'ok',reply:{
    overview:{summary:'复访口径',ids:job.input.sources.map(row=>row.id)},children:[{
      title:'窗口',summary:'用有效事件判断复访',ids:job.input.sources.map(row=>row.id)
    }]
  }} : previous(job)
  await refreshDirectory(service,scope,{hierarchy:true})
  assert.equal(directoryState(service,scope).wiki.groups.length,1)
  const original=service.inspectionModel.recallEvidence
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='directory_inspect') {
      assert.ok(job.input.knowledge_pages.pages.some(page=>page.title==='窗口'))
      assert.ok(job.input.knowledge_pages.sources.some(source=>source.quote.includes('有效事件')))
    }
    return original(job)
  }
  await inspectDirectory(service,scope)
  assert.equal(directoryState(service,scope).wiki.groups.length,0)
  assert.deepEqual(directoryState(service,scope).entries.map(row=>row.topic),['充值留存','充值留存'])
  assert.equal(await maintainDirectories(service).then(result=>result.status),'updated')
  assert.equal(directoryState(service,scope).wiki_pending,0)
  assert.equal(directoryInspectionState(service,scope).applied_findings,1)
  assert.equal(directoryInspectionState(service,scope).checked,2)
})

test('批次校验失败不前移游标，有自动重试计划时才报告等待重试',async()=>{
  const {service}=fixture()
  const valid=service.inspectionModel.recallEvidence
  service.inspectionModel.recallEvidence=async()=>({status:'ok',reply:{findings:[{id:'invalid'}]}})
  await refreshDirectory(service,scope)
  assert.equal((await inspectDirectory(service,scope,1000)).status,'retry_scheduled')
  const state=directoryInspectionState(service,scope)
  assert.equal(state.checked,0)
  assert.equal(state.retry_at,new Date(61000).toISOString())
  assert.equal(state.pending_findings,0)
  service.inspectionModel.recallEvidence=valid
  assert.equal((await inspectDirectory(service,scope,60000)).status,'retry_scheduled')
  assert.equal((await inspectDirectory(service,scope,61000)).status,'inspected')
  assert.equal(directoryInspectionState(service,scope).status,'checked')
})

test('自动巡检一轮跳过空范围、查完的范围和等待重试的范围',async()=>{
  const {service,pages}=fixture()
  const empty={...scope,project_id:'P000002'}
  const complete={...scope,project_id:'P000003'}
  const retry={...scope,project_id:'P000004'}
  service.resolveProfile=({project_id})=>({pages:project_id===empty.project_id ? [] : pages})
  configureDirectory(service,{scopes:[empty,complete,retry,scope]})
  for (const item of [complete,retry,scope]) await refreshDirectory(service,item)
  const week=7*24*60*60*1000, now=week+1000
  const saveAudit=(item,audit)=>service.saveConfigRecord('settings',directoryKey(item)+'/inspection',{
    version:directoryState(service,item).version,cursor:0,findings:[],...audit})
  saveAudit(complete,{cursor:1,completedAt:1001})
  saveAudit(retry,{retryAt:now+5000})
  const called=[]
  service.inspectionModel.recallEvidence=async job=>{
    called.push(job.scope.project_id)
    return {status:'ok',reply:{findings:[]}}
  }
  assert.equal((await maintainDirectories(service,now)).status,'inspected')
  assert.deepEqual(called,[scope.project_id])
  assert.equal(directoryState(service,empty).version,null)
  assert.equal((await maintainDirectories(service,now+1)).status,'inspected')
  assert.deepEqual(called,[scope.project_id,complete.project_id])
  assert.equal(await maintainDirectories(service,now+4999),undefined)
  assert.equal((await maintainDirectories(service,now+5000)).status,'inspected')
  assert.deepEqual(called,[scope.project_id,complete.project_id,retry.project_id])
})

test('一批最多八条，巡检只接受本条原文段号并保存原句',async()=>{
  const {service,pages}=fixture()
  pages[0].definition='只统计首日用户。回访用有效事件判断。'
  for (let i=1;i<9;i++) pages.push({...pages[0],path:'native/item-'+i})
  await refreshDirectory(service,scope)
  const sizes=[]
  const changes=[]
  const badQuotes=['【S2.2】','【S1.999】','回访用有效事件判断。']
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='directory_review') {
      changes.push(job.input[0].candidate.quote)
      return {status:'ok',reply:{decisions:job.input.map(({id})=>({id,supported:true,reason:'引文支持正文'}))}}
    }
    const entries=Array.isArray(job.input) ? job.input : job.input.entries
    sizes.push(entries.length)
    assert.match(entries[0].body,/【S1\.2】回访用有效事件判断。/)
    if (sizes.length===5) return {status:'ok',reply:{findings:[]}}
    const quote=badQuotes.shift() ?? '【S1.2】'
    return {status:'ok',reply:{findings:[{id:entries[0].id,topic:'活跃留存',summary:'按有效事件判断回访',
      reason:'回访口径与主题不相符',quote}]}}
  }
  for (const at of [1000,61000,121000]) {
    assert.equal((await inspectDirectory(service,scope,at)).status,'retry_scheduled')
    assert.equal(directoryInspectionState(service,scope).checked,0)
  }
  assert.equal((await inspectDirectory(service,scope,181000)).status,'inspected')
  assert.equal(directoryInspectionState(service,scope).checked,8)
  assert.equal((await inspectDirectory(service,scope,182000)).status,'inspected')
  assert.deepEqual(sizes,[8,8,8,8,1])
  assert.deepEqual(changes,['回访用有效事件判断。'])
  assert.equal(directoryInspectionState(service,scope).findings[0].quote,changes[0])
})

const auditKey=directoryKey(scope)+'/inspection'

function legacyFindings(service,findings) {
  const state=directoryState(service,scope)
  service.saveConfigRecord('settings',auditKey,{version:state.version,cursor:state.entries.length,
    completedAt:100,findings:findings.map((finding,i)=>({review_id:'old-'+i,id:state.entries[0].id,
      title:state.entries[0].title,version:state.entries[0].version,topic:'活跃留存',summary:'按有效事件判断回访',
      quote:'回访用有效事件判断。',reason:'标记口径',status:'pending',...finding}))})
}

test('已检查版本仍会自动处理历史待审，保留原文和处理记录',async()=>{
  const {service,pages}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{}])
  service.inspectionModel.recallEvidence=async job=>{
    assert.equal(job.task,'directory_review')
    assert.equal(job.input[0].body,pages[0].definition)
    return {status:'ok',reply:{decisions:[{id:'old-0',supported:true,reason:'原文支持按有效事件判断回访'}]}}
  }
  await inspectDirectory(service,scope,200)
  assert.equal(directoryState(service,scope).entries[0].topic,'活跃留存')
  assert.equal(pages[0].definition,'回访用有效事件判断。')
  const state=directoryInspectionState(service,scope)
  assert.equal(state.applied_findings,1)
  assert.equal(state.pending_findings,0)
  assert.equal(state.findings[0].resolution_reason,'原文支持按有效事件判断回访')
  assert.equal(state.checked,1)
})

test('旧版本、来源冲突和不受正文支持的候选都暂缓',async()=>{
  const {service}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{version:'old'}, {}, {summary:'必须再次充值'}])
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='directory_reconcile') {
      assert.equal(job.input[0].candidates.length,2)
      return {status:'ok',reply:{drafts:[{id:'old-1',action:'hold',reason:'现有材料无法裁定两个口径'}]}}
    }
    return {status:'ok',reply:{decisions:[{id:'old-1',supported:true,reason:'缺少记录区分两个口径'}]}}
  }
  await inspectDirectory(service,scope,200)
  assert.equal(directoryInspectionState(service,scope).deferred_findings,3)
  assert.equal(directoryState(service,scope).entries[0].topic,'充值留存')

  legacyFindings(service,[{summary:'必须再次充值'}])
  service.inspectionModel.recallEvidence=async()=>({status:'ok',reply:{decisions:[
    {id:'old-0',supported:false,reason:'引文只说明有效事件'}]}})
  await inspectDirectory(service,scope,200)
  const state=directoryInspectionState(service,scope)
  assert.equal(state.deferred_findings,1)
  assert.equal(state.findings[0].resolution_reason,'引文只说明有效事件')
  assert.equal(directoryState(service,scope).entries[0].topic,'充值留存')
})

test('校验失败保留待处理，恢复后继续且不重复应用',async()=>{
  const {service}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{}])
  let calls=0
  service.inspectionModel.recallEvidence=async()=>{
    calls++
    if(calls===1) return {status:'ok',reply:{decisions:[{id:'other',supported:true,reason:'错误编号'}]}}
    return {status:'ok',reply:{decisions:[{id:'old-0',supported:true,reason:'原文支持'}]}}
  }
  assert.equal((await inspectDirectory(service,scope,1000)).status,'retry_scheduled')
  assert.equal(directoryInspectionState(service,scope).pending_findings,1)
  assert.equal(directoryState(service,scope).entries[0].topic,'充值留存')
  await inspectDirectory(service,scope,61000)
  await inspectDirectory(service,scope,62000)
  assert.equal(calls,2)
  assert.equal(directoryInspectionState(service,scope).applied_findings,1)
})

test('137 条历史建议分批清空，应用不重置检查进度或丢失处理记录',async()=>{
  const {service,pages}=fixture()
  for (let index=1;index<137;index++) pages.push({...pages[0],path:'native/'+index})
  await refreshDirectory(service,scope)
  const entries=directoryState(service,scope).entries
  legacyFindings(service,entries.map(row=>({id:row.id,version:row.version})))
  const sizes=[]
  service.inspectionModel.recallEvidence=async ({input,task})=>{
    assert.equal(task,'directory_review')
    sizes.push(input.length)
    return {status:'ok',reply:{decisions:input.map(row=>({id:row.id,supported:true,reason:'当前原文支持'}))}}
  }
  for (let offset=0;offset<137;offset+=8) await inspectDirectory(service,scope,200+offset)
  const state=directoryInspectionState(service,scope)
  assert.equal(sizes.length,18)
  assert.ok(sizes.slice(0,-1).every(size=>size===8))
  assert.equal(sizes.at(-1),1)
  assert.equal(state.applied_findings,137)
  assert.equal(state.checked,137)
  assert.equal(state.status,'checked')
  assert.equal(state.pending_findings,0)
  assert.ok(pages.every(page=>page.definition==='回访用有效事件判断。'))
})

test('同源候选超过单批条数仍作为一个归并组核验',async()=>{
  const {service}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,Array.from({length:9},(_,i)=>({summary:'互相不同的口径 '+i})))
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='directory_reconcile') {
      assert.equal(job.input.length,1)
      assert.equal(job.input[0].candidates.length,9)
      return {status:'ok',reply:{drafts:[{id:'old-0',action:'hold',reason:'候选口径不同，原文未裁定'}]}}
    }
    return {status:'ok',reply:{decisions:[{id:'old-0',supported:true,reason:'缺少可区分的证据'}]}}
  }
  await inspectDirectory(service,scope,200)
  const state=directoryInspectionState(service,scope)
  assert.equal(state.deferred_findings,9)
  assert.equal(state.pending_findings,0)
  assert.equal(directoryState(service,scope).entries[0].topic,'充值留存')
})

test('模型核验期间原文变化时不发布，下一轮保留并暂缓旧建议',async()=>{
  const {service,pages}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{}])
  service.inspectionModel.recallEvidence=async()=>{
    pages[0].definition='新版只记录活跃日期。'
    return {status:'ok',reply:{decisions:[{id:'old-0',supported:true,reason:'旧原文支持'}]}}
  }
  await assert.rejects(inspectDirectory(service,scope,200),/目录已变化/)
  assert.equal(directoryInspectionState(service,scope).pending_findings,1)
  assert.equal((await inspectDirectory(service,scope,210)).status,'updated')
  service.inspectionModel.recallEvidence=async()=>assert.fail('过期的历史建议无需再次询问模型')
  await inspectDirectory(service,scope,220)
  assert.equal(directoryInspectionState(service,scope).deferred_findings,1)
  assert.equal(directoryState(service,scope).entries[0].topic,'充值留存')
})

test('同源候选只产生一个归并稿，独立核验后发布并保留全部候选依据',async()=>{
  const {service,pages}=fixture()
  await refreshDirectory(service,scope)
  legacyFindings(service,[{}, {topic:'事件活跃',summary:'将有效事件作为回访依据'}])
  const tasks=[]
  service.inspectionModel.recallEvidence=async job=>{
    tasks.push(job.task)
    if(job.task==='directory_reconcile') {
      assert.equal(job.input.length,1)
      assert.equal(job.input[0].candidates.length,2)
      return {status:'ok',reply:{drafts:[{id:'old-0',action:'dedup',topic:'活跃事件',summary:'有效事件用于判断回访',
        refs:['E1'],reason:'两条口径同义'}]}}
    }
    return {status:'ok',reply:{decisions:[{id:'old-0',supported:true,change_needed:true,reason:'原文支持'}]}}
  }
  await inspectDirectory(service,scope,200)
  const [record]=directoryInspectionState(service,scope).reconciliations
  assert.deepEqual(tasks,['directory_reconcile','directory_review'])
  assert.equal(record.status,'applied')
  assert.deepEqual(record.candidate_ids,['old-0','old-1'])
  assert.deepEqual(record.evidence,['回访用有效事件判断。'])
  assert.equal(directoryState(service,scope).entries[0].topic,'活跃事件')
  assert.equal(pages[0].definition,'回访用有效事件判断。')
})

test('验收稿重放应幂等，历史记录保持原样，变化的目录必须暂缓覆盖',async()=>{
  const {applyDirectoryPreview}=await import('../lib/wiki/directory-reconciliation.mjs')
  const {service,pages}=fixture()
  pages.push({path:'native/b',title:'观察窗口',definition:'满二十四小时再统计。'})
  await refreshDirectory(service,scope)
  const entries=directoryState(service,scope).entries
  const old=entries.flatMap(row=>['1','2'].map(n=>({review_id:row.id+'-'+n,id:row.id,version:row.version,
    status:'deferred',reason:'旧候选',topic:row.topic,summary:row.summary,quote:row.quote})))
  service.saveConfigRecord('settings',auditKey,{version:directoryState(service,scope).version,cursor:2,findings:old})
  const plans=entries.map((row,i)=>({id:'G'+i,source_id:row.id,version:row.version,context:row.source_context_id,
    review_ids:old.filter(item=>item.id===row.id).map(item=>item.review_id),action:'dedup',reason:'原文支持',update:true,
    current:{topic:row.topic,summary:i===1?'与当前目录不一致':row.summary,quote:row.quote},
    draft:{topic:'新主题',summary:'按各自的原文口径',evidence:[{text:row.quote}]}}))
  const run={batchId:'approved-test',plans}
  const first=applyDirectoryPreview(service,scope,run)
  assert.deepEqual(first.map(row=>row.status),['applied','deferred'])
  const current=directoryState(service,scope)
  const second=applyDirectoryPreview(service,scope,run)
  assert.deepEqual(second,first)
  assert.equal(directoryState(service,scope).version,current.version)
  assert.deepEqual(service.configRecord('settings',auditKey).findings,old)
  assert.equal(current.entries.find(row=>row.id===entries[0].id).topic,'新主题')
  assert.equal(current.entries.find(row=>row.id===entries[1].id).topic,entries[1].topic)
})
