import {test} from 'node:test'
import assert from 'node:assert/strict'
import {directoryInventory,directoryKey,directoryLibrary,directorySnapshot,directoryState,migrateContextDirectories,projectDirectoryDraft,publishDirectory,refreshDirectory} from '../lib/wiki/project-directory.mjs'

import {modelRequest} from '../lib/inspection/inspection-model-provider.mjs'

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
test('个人 Wiki 仅重试未通过校验的来源，用可定位段号还原原文',async()=>{
  const personal=[{...page,path:'personal/1'},{...page,path:'personal/2',definition:'此规则适用于个人分析。'}]
  const calls=[]
  const service={native:{personalPages:()=>personal},personalKnowledge:()=>[],inspectionModel:{
    async directoryBatch(job) {
      calls.push(job)
      return {status:'ok',reply:{entries:job.sources.map(({id})=>({id,topic:'个人知识',summary:'核对口径。',
        quote:id==='personal/2' && calls.length===1 ? '【S99】' : ' [S1] '}))}}
    }
  }}
  const draft=await projectDirectoryDraft(service,{})
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1].sources.map(row=>row.id),['personal/2'])
  assert.deepEqual(calls[1].corrections,[{id:'personal/2',reason:'引用段号超出原文范围'}])
  assert.deepEqual(draft.pages[0].sections.map(row=>row.quote),personal.map(row=>row.definition))
})

test('引用校验在重试后仍拒绝无效字段，并给出安全的失败原因',async()=>{
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.summary='字'.repeat(481)}),scope),
    /摘要须为 1 至 480 字；已重试一次/)
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.quote='【S99】'}),scope),
    /引用段号超出原文范围；已重试一次/)
})

test('目录请求的系统及任务指令统一使用段号，展示长度覆盖可选段号',async()=>{
  const many={...page,definition:'原。\n'.repeat(2000)}
  const service={native:{personalPages:()=>[many]},personalKnowledge:()=>[],inspectionModel:{
    async directoryBatch(job) {
      const reply=await modelRequest({settings:{base_url:'http://localhost',model:'fake'},job,
        fetchImpl:async(_url,request)=>{
          const [system,task]=JSON.parse(request.body).messages
          assert.match(system.content,/quote 只能填写.*段落编号/)
          assert.doesNotMatch(system.content,/连续原文/)
          const data=JSON.parse(task.content)
          assert.match(data.instruction,/1 至 64 字.*1 至 480 字/)
          const input=data.sources[0].body
          assert.equal(input,job.sources[0].body)
          assert.ok(input.length<=8000)
          const last=[...input.matchAll(/【S\d+】/g)].at(-1)[0]
          return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({entries:[
            {id:many.path,topic:'个人知识',summary:'核对口径。',quote:last}
          ]})}}]}))
        }})
      return {status:'ok',reply}
    }
  }}
  const draft=await projectDirectoryDraft(service,{})
  assert.equal(draft.pages[0].sections[0].quote,'原。')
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


test('目录历史跟随范围，批次汇总发布与失败，首次收录和重新收录分开计数',async()=>{
  const first={workspace_id:'space',project_id:'P000001'}
  const second={workspace_id:'space',project_id:'P000002'}
  const extra={...page,path:'native/2',title:'额外说明'}
  const entries=[page]
  const records=new Map()
  const service={
    workspaces:()=>[{workspace_id:'space',name:'验收空间',storage:'native'}],
    workspace:()=>({storage:'native'}),
    management:{projects:()=>({items:[{project_id:first.project_id,name:'第一个项目'},
      {project_id:second.project_id,name:'第二个项目'}]})},
    native:{personalPages:()=>[],overviewPages:()=>[]},personalKnowledge:()=>[],
    resolveProfile:item=>({pages:item.project_id===first.project_id ? entries : [page]}),
    inspectionModel:{directoryBatch:async()=>({status:'busy'})},
    database:{transaction:fn=>fn(),recordKeys:()=>[...records.keys()]},
    configRecord:(_,key)=>records.get(key),
    saveConfigRecord:(_,key,value)=>records.set(key,structuredClone(value)),
  }
  function draft(item) {
    return directorySnapshot(item,directoryInventory(service,item).map(row=>({
      id:row.id,title:row.title,version:row.version,topic:'口径',summary:row.body,quote:row.body
    })))
  }
  function publish(activity) {
    return publishDirectory(service,first,draft(first),directoryState(service,first).version,activity)
  }
  records.set(directoryKey(first),{...draft(first),version:'legacy'})
  publish()
  assert.equal(directoryLibrary(service,{...first,view:'history'}).summary.today_added,0)
  entries.push(extra)
  publish({operation:'generate',batch_id:'batch'})
  await assert.rejects(refreshDirectory(service,second,{batch_id:'batch'}),/busy/)
  entries.pop()
  publish({operation:'inspection'})
  entries.push(extra)
  publish()
  const {summary,records:history}=directoryLibrary(service,{workspace_id:'space',view:'history'})
  assert.deepEqual(summary,{directories:1,entries:2,today_added:1,projects:2,covered:1,pending:1})
  assert.deepEqual(history.find(event=>event.batch).runs.map(run=>run.result),['saved','failed'])
  assert.ok(history.flatMap(event=>event.runs).some(run=>run.removed[0]?.id===extra.path))
  assert.deepEqual(directoryLibrary(service,{...second,view:'history'}).records[0].runs.map(run=>run.label),
    ['验收空间 / 第二个项目'])
  const unchanged=history.flatMap(event=>event.runs).find(run=>!run.batch_id && !run.removed.length && !run.added.length)
  assert.deepEqual(unchanged.updated,[])
})
