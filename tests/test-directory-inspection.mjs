import assert from 'node:assert/strict'
import {test} from 'node:test'
import {configureDirectory,directoryState,refreshDirectory} from '../lib/project-directory.mjs'
import {directoryInspectionState,inspectDirectory,maintainDirectories,reviewDirectoryFinding} from '../lib/directory-inspection.mjs'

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
      recallEvidence:async ()=>({status:'ok',reply:{findings:[{
        id:'native/a',topic:'活跃留存',summary:'按有效事件判断回访',reason:'回访口径与主题不相符',quote:'回访用有效事件判断。'
      }]}})
    }}
  configureDirectory(service,{enabled:true,scopes:[scope],inspection:true})
  return {service,pages}
}
test('从目录生成到巡检和审核，仅审核采纳才发布修订',async()=>{
  const {service,pages}=fixture()
  assert.deepEqual(await maintainDirectories(service),{status:'updated'})
  assert.deepEqual(await inspectDirectory(service,scope),{status:'inspected'})
  const original=directoryState(service,scope)
  const [issue]=directoryInspectionState(service,scope).findings
  assert.equal(original.entries[0].topic,'充值留存')
  assert.equal(issue.status,'pending')
  reviewDirectoryFinding(service,scope,{review_id:issue.review_id,decision:'accept'})
  const updated=directoryState(service,scope)
  assert.notEqual(updated.version,original.version)
  assert.equal(updated.entries[0].topic,'活跃留存')
  assert.equal(pages[0].definition,'回访用有效事件判断。')
  assert.equal(directoryInspectionState(service,scope).findings[0].status,'accepted')
})
test('原文变化使旧目录和待审建议失效，暂停后不调模型',async()=>{
  const {service,pages}=fixture()
  await refreshDirectory(service,scope)
  await inspectDirectory(service,scope)
  const [issue]=directoryInspectionState(service,scope).findings
  pages[0].definition='统计窗口内首次回访。'
  assert.equal(directoryState(service,scope).stale,1)
  assert.deepEqual(directoryInspectionState(service,scope).findings,[])
  assert.throws(()=>reviewDirectoryFinding(service,scope,{review_id:issue.review_id,decision:'accept'}),/已变化/)
  configureDirectory(service,{inspection:false})
  await assert.rejects(inspectDirectory(service,scope),/启用/)
  assert.equal(directoryState(service,scope).entries.length,0)
})

test('巡检收到知识页的可核验摘要，采纳后清除并重建受影响的页',async()=>{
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
    assert.ok(job.input.knowledge_pages.pages.some(page=>page.title==='窗口'))
    assert.ok(job.input.knowledge_pages.sources.some(source=>source.quote.includes('有效事件')))
    return original(job)
  }
  await inspectDirectory(service,scope)
  const [issue]=directoryInspectionState(service,scope).findings
  reviewDirectoryFinding(service,scope,{review_id:issue.review_id,decision:'accept'})
  assert.equal(directoryState(service,scope).wiki.groups.length,0)
  assert.equal(await maintainDirectories(service).then(result=>result.status),'updated')
  assert.equal(directoryState(service,scope).wiki_pending,0)
})
