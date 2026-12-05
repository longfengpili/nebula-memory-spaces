import {test} from 'node:test'
import assert from 'node:assert/strict'
import {directoryInventory,directoryKey,directorySnapshot,directoryState,migrateContextDirectories,projectDirectoryDraft} from '../lib/project-directory.mjs'

const scope={workspace_id:'space',project_id:'P1',context_id:'C1'}
const page={path:'native/1',title:'注册日',definition:'统计日按 UTC 计算。',scope:'产品'}
function fixture(change) {
  const pages=[page,{...page,path:'hidden',source_context_id:'C2'},{...page,path:'old',superseded_by:'native/1'}]
  return {resolve:()=>({native:true,pages}),inspectionModel:{async directoryBatch(job) {
    assert.deepEqual(job.sources.map(item=>[item.id,item.project_id]),[['native/1','P1']])
    const row={id:'native/1',topic:'统计日期',summary:'注册日使用 UTC。',quote:'统计日按 UTC 计算。'}
    change?.(row,pages)
    return {status:'ok',reply:{entries:[row]}}
  }}}
}
test('目录草稿逐项关联来源，排除其他目录和已替代记忆',async()=>{
  const draft=await projectDirectoryDraft(fixture(),scope)
  assert.equal(draft.source_count,1)
  assert.equal(draft.pages[0].sections[0].id,page.path)
  assert.equal(draft.index[0].topic,draft.pages[0].title)
})
test('目录草稿拒绝伪引文、未知来源和过期快照',async()=>{
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.quote='本地日期'}),scope),/引用无法核实/)
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.id='hidden'}),scope),/引用无法核实/)
  await assert.rejects(projectDirectoryDraft(fixture((row,pages)=>{pages.shift()}),scope),/已变更/)
})
test('上下文旧目录迁入项目，保留来源限制和巡检建议，可重复启动',()=>{
  const project={workspace_id:'secretpagetile',project_id:'P000001'}
  const legacy={...project,context_id:'C003'}
  const p3={...page,path:'native/local',source_context_id:'C003'}
  const p2={...page,path:'native/other',source_context_id:'C002'}
  const records=new Map()
  const service={
    workspace:()=>({storage:'native'}),projectProfileScope:()=>project,resolveProfile:()=>({pages:[p3,p2]}),
    database:{transaction:fn=>fn()},
    configRecord:(_,key)=>structuredClone(records.get(key)),
    configRecords:()=>[...records].map(([key,value])=>[key,structuredClone(value)]),
    saveConfigRecord:(_,key,value)=>records.set(key,structuredClone(value))
  }
  const [own,other]=directoryInventory(service,project)
  const entries=[own,other].map(source=>({id:source.id,title:source.title,version:source.version,
    topic:'统计日期',summary:'UTC',quote:source.body}))
  records.set('ai-directory-settings',{enabled:true,inspection:true,scopes:[legacy]})
  records.set(directoryKey(legacy),{...directorySnapshot(legacy,entries),version:'legacy'})
  records.set(directoryKey(legacy)+'/inspection',{version:'legacy',cursor:2,completedAt:100,
    findings:[{id:own.id,version:own.version,quote:own.body,status:'pending'}]})
  migrateContextDirectories(service)
  const state=directoryState(service,project)
  assert.deepEqual(records.get('ai-directory-settings').scopes,[project])
  assert.deepEqual(state.entries.map(row=>[row.id,row.source_context_id]),[[p3.path,'C003']])
  assert.equal(state.pending,1)
  assert.equal(records.get(directoryKey(project)+'/inspection').findings.length,1)
  assert.equal(records.get(directoryKey(legacy)).version,'legacy')
  migrateContextDirectories(service)
  assert.equal(directoryState(service,project).version,state.version)
})

test('AI 目录只使用各层记忆和资料，已收录的独立画像退出目录及知识页',()=>{
  const personal={...page,path:'personal/memory'}
  const workspace={...page,path:'native/workspace',level:'company'}
  const project={workspace_id:scope.workspace_id,project_id:scope.project_id}
  const records=new Map()
  const profileAccess=()=>assert.fail('AI 目录不应读取画像')
  const service={
    workspace:()=>({storage:'native'}),
    native:{personalPages:()=>[personal],overviewPages:()=>[workspace,{...page,level:'project'}]},
    personalKnowledge:()=>[],resolveProfile:()=>({pages:[page]}),resolve:()=>({native:true,pages:[page]}),
    personalProfile:profileAccess,workspaceProfile:profileAccess,profile:profileAccess,authoredBusinessProfiles:profileAccess,
    configRecord:(_,key)=>records.get(key)
  }
  assert.deepEqual(directoryInventory(service,{}).map(row=>row.id),[personal.path])
  assert.deepEqual(directoryInventory(service,{workspace_id:scope.workspace_id}).map(row=>row.id),[workspace.path])
  assert.deepEqual(directoryInventory(service,project).map(row=>row.id),[page.path])
  assert.deepEqual(directoryInventory(service,scope).map(row=>row.id),[page.path])

  const [source]=directoryInventory(service,project)
  const memory={id:source.id,version:source.version,title:source.title,topic:'日期',summary:'按 UTC 计算',quote:source.body}
  const profile={...memory,id:'profile-only',title:'独立画像',quote:'画像内容'}
  const wiki={schema:1,groups:[{topic:'日期',ids:[memory.id,profile.id],overview:{summary:'含画像的信息'},children:[]}]}
  records.set(directoryKey(project),{...directorySnapshot(project,[memory,profile]),wiki,version:'legacy'})
  const state=directoryState(service,project)
  assert.deepEqual(state.entries.map(row=>row.id),[memory.id])
  assert.equal(state.wiki.groups.length,0)
  assert.equal(state.stale,1)
})
