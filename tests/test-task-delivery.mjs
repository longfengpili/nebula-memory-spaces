import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { receiveLocalDelivery } from '../lib/delivery/delivery-evidence.mjs'
import { readCaptureReceipt } from '../lib/delivery/capture-receipts.mjs'
import { deliverySourceId } from '../lib/storage/source-archive.mjs'
import { homepageSummary } from '../lib/presentation/homepage-summary.mjs'
import { calculations, deliveryDetail } from '../lib/delivery/task-delivery.mjs'

test('交付详情只读取当前绑定任务列出的证据，保留未知、逐候选结果和实际交付副本', t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-delivery-'))
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}))
  const write = (relative, content) => {
    const file = path.join(work, relative)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,typeof content==='string' ? content : JSON.stringify(content))
  }
  const scope = ['space','project','ctx','T001']
  const project = '.data-agent/'
  const run = 'analysis-runs/T001/'
  const calc = project+'calculations/T001/'
  let verified = true
  const service = {workspace:()=>({}),bindings:()=>[{owner:'data-agent',project_id:'project',context_id:'ctx',work_directory:work}],
    bindingPlatform(){return work}, verifyBinding(){if (!verified) throw Error('已撤销')}}
  const read = (kind, file) => deliveryDetail(service, JSON.stringify(kind==='formal' ? scope : [...scope,kind]),file)
  write(calc+'result.md','- 状态：已自检，未独立审核')
  write(project+'calculations/dispatch-only/coordination.json',{})
  assert.deepEqual(calculations(work).map(i=>i.id),['T001'])
  assert.equal(read('calculation').outcomes,null)
  write(calc+'memory-capture.json',{status:'captured',items:[{concept_key:'旧候选'}]})
  assert.deepEqual(read('calculation').outcomes,[{candidate:'旧候选',status:null}])
  const items = ['甲','乙','丙'].map(concept_key=>({concept_key}))
  const legacy = {status:'published',items,added:3,existing:0,published:3}
  write(calc+'memory-capture.json',legacy)
  assert.deepEqual(read('calculation').outcomes,items.map(item=>({candidate:item.concept_key,status:'published',added:true})))
  write(calc+'memory-capture.json',{...legacy,added:2,existing:1})
  assert.deepEqual(read('calculation').outcomes,items.map(item=>({candidate:item.concept_key,status:'published'})))
  write(calc+'memory-capture.json',{...legacy,published:2})
  assert.deepEqual(read('calculation').outcomes,items.map(item=>({candidate:item.concept_key,status:null})))
  const report = run+'artifacts/reporter/final-report.md'
  const hash = createHash('sha256').update('报告内容').digest('hex')
  write(project+report,'报告内容')
  write(project+run+'state.json',{task_id:'T001',report:{[report]:hash}})
  const out = 'reports/'+path.basename(work)+'/T001/报告.md'
  write(out,'旧版本')
  assert.ok(!read('formal').files.some(f=>f.group==='交付物'))
  write(out,'报告内容')
  assert.equal(Buffer.from(read('formal',out).data,'base64').toString(),'报告内容')
  write(project+run+'artifacts/analyst/check.sql','SELECT 1')
  write(project+run+'artifacts/orchestrator/memory-capture.json',{
    status:'conflict_pending',items:[{evidence_refs:[run+'artifacts/analyst/check.sql',run+'../foreign.md']}],
    outcomes:[{candidate:'口径',status:'conflict_pending',review_candidate_id:'revision'}]})
  assert.match(read('formal').outcomes[0].reviewId,/^conflict:/)
  assert.equal(Buffer.from(read('formal','artifacts/analyst/check.sql').data,'base64').toString(),'SELECT 1')
  assert.throws(()=>read('formal','../foreign.md'))
  assert.throws(()=>read('calculation','artifacts/analyst/check.sql'))
  verified=false
  assert.throws(()=>read('formal',out),/已撤销/)
})

test('签发后的原始证据独立于本地变更，未归档的变更只报告版本不一致', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'signed-task-detail-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
  t.after(()=>{service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id}=service.management.createWorkspace({name:'测试空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'测试项目',project_type:'product'})
  const context_id='C001', scope={workspace_id,project_id,context_id}, task_id='T077', kind='calculation'
  const work_directory=path.join(root,'project'), project_path=path.join(work_directory,'.data-agent')
  const relative='calculations/'+task_id+'/', folder=path.join(project_path,relative)
  fs.mkdirSync(folder,{recursive:true})
  const index = path.join(root,'user-home','.data-agent','project-index.json')
  fs.mkdirSync(path.dirname(index),{recursive:true})
  fs.writeFileSync(index,JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({schema_version:1,project_id,context_id,nebula:{workspace_id,port:8898}}))
  service.registerDataAgent({data_agent_root:root, data_agent_index:index, work_directory})
  const registered = service.bindings(workspace_id)[0]
  assert.equal(registered.data_agent_index,index)
  const unrelatedIndex = path.join(root,'another-user-index.json')
  fs.writeFileSync(unrelatedIndex,JSON.stringify({schema_version:2,projects:[]}))
  const previousIndex = process.env.NEBULA_DATA_AGENT_INDEX
  process.env.NEBULA_DATA_AGENT_INDEX = unrelatedIndex
  t.after(()=>{process.env.NEBULA_DATA_AGENT_INDEX = previousIndex})
  const space = service.workspace(workspace_id)
  assert.equal(service.registrationIndex(space,registered),index)
  assert.equal(service.bindingStatus(space,registered),'local_valid')
  const otherIndex = path.join(root,'project-index.json')
  fs.copyFileSync(index,otherIndex)
  assert.throws(()=>service.registerDataAgent({data_agent_root:root, data_agent_index:otherIndex, work_directory}),/其他 data-agent 索引/)
  fs.writeFileSync(otherIndex,'{}')
  service.management.setAutomatic({...scope,enabled:true})
  const files=[['result.md','- 状态：已自检，未独立审核'],['analysis.sql','SELECT 1']].map(([name,body])=>{
    const source=path.join(folder,name)
    fs.writeFileSync(source,body)
    return {name:relative+name,source,expected_sha256:createHash('sha256').update(body).digest('hex')}
  })
  const task_summary={kind,task_id,request:'签发的计算问题',memory_usage:[],deliverables:[files[0].name],
    evidence:files.map(f=>({ref:f.name,sha256:f.expected_sha256}))}
  service.workflow('capture',{...scope,kind,task_id,receipt_version:1,task_summary,decisions:[],items:[]},()=>
    service.sourceArchive.save({id:deliverySourceId(scope,task_id,kind),version:'v001',title:'测试原件',scope,files:[files[1]]}))
  const list=homepageSummary(service)
  assert.deepEqual(list.tasks[0].captureStatuses,['none'])
  assert.equal(list.tasks[0].request,task_summary.request)
  assert.equal(list.tasks[0].usageCount,0)
  const key=list.tasks[0].key
  assert.equal(deliveryDetail(service,key).receiptSource,'nebula')
  assert.equal(Buffer.from(deliveryDetail(service,key,'result.md').data,'base64').toString(),'- 状态：已自检，未独立审核')
  for (const f of files) fs.writeFileSync(f.source,'变化后的字节')
  assert.equal(Buffer.from(deliveryDetail(service,key,'analysis.sql').data,'base64').toString(),'SELECT 1')
  assert.throws(()=>deliveryDetail(service,key,'result.md'),/与星域签发版本不同/)

  const secondId='T078', ref='calculations/'+secondId+'/result.md'
  const result='- 状态：已自检，未独立审核。\n测试签发'
  const evidence={ref,sha256:createHash('sha256').update(result).digest('hex')}
  const input={...scope,kind,task_id:secondId,receipt_version:1,items:[],decisions:[],
    task_summary:{kind,task_id:secondId,review_status:'self_checked',review_ref:ref,deliverables:[ref],evidence:[evidence]},
    originals:[{ref,base64:Buffer.from(result).toString('base64')}]}
  assert.throws(()=>receiveLocalDelivery(service,scope,{...input,originals:[{ref,base64:'YQ=='}]}),/摘要/)
  assert.equal(readCaptureReceipt(service,input),null)
  const signed=receiveLocalDelivery(service,scope,input)
  assert.equal(receiveLocalDelivery(service,scope,input).receipt_id,signed.receipt_id)
  fs.renameSync(work_directory, path.join(root,'moved-project'))
  const archivedKey=JSON.stringify([workspace_id,project_id,context_id,secondId,kind])
  assert.equal(deliveryDetail(service,archivedKey).receiptId,signed.receipt_id)
  assert.equal(Buffer.from(deliveryDetail(service,archivedKey,'result.md').data,'base64').toString(),result)
  assert.throws(()=>deliveryDetail(service,JSON.stringify([workspace_id,project_id,'C999',secondId,kind])),/绑定不存在/)
})

test('旧绑定按原工作目录核验迁入用户索引的项目身份，重登后固定 UUID', t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-migrated-index-'))
  const home = path.join(root,'registry')
  const platform = path.join(root,'platform')
  const work_directory = path.join(root,'business')
  const project_path = path.join(work_directory,'.data-agent')
  const file = path.join(project_path,'project.json')
  const index = path.join(home,'project-index.json')
  const legacy = path.join(platform,'project-index.json')
  const write = (target,data)=>fs.writeFileSync(target,JSON.stringify(data))
  for (const folder of [home,platform,project_path]) fs.mkdirSync(folder,{recursive:true})
  const original = process.env.NEBULA_DATA_AGENT_INDEX
  process.env.NEBULA_DATA_AGENT_INDEX = index
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
  t.after(()=>{
    service.database.close()
    if (original === undefined) delete process.env.NEBULA_DATA_AGENT_INDEX
    else process.env.NEBULA_DATA_AGENT_INDEX = original
    fs.rmSync(root,{recursive:true,force:true})
  })
  const {workspace_id} = service.management.createWorkspace({name:'隔离空间'})
  const {project_id} = service.management.createProject({workspace_id,name:'隔离产品',project_type:'product'})
  const context_id = 'C001'
  write(path.join(project_path,'memory-binding.json'),{schema_version:1,project_id,context_id,nebula:{workspace_id,port:8898}})
  write(legacy,{schema_version:1,projects:[{work_directory,project_path}]})
  const input = {data_agent_root:platform,work_directory}
  service.registerDataAgent(input)
  const local_project_id = randomUUID()
  const entry = {local_project_id,work_directory}
  const marker = {schema_version:1,local_project_id,name:'最初名称'}
  const space = service.workspace(workspace_id)
  const old = service.bindings(workspace_id)[0]
  const moved = path.join(root,'moved')
  const movedRecord = path.join(moved,'.data-agent')
  fs.mkdirSync(movedRecord,{recursive:true})
  write(path.join(movedRecord,'project.json'),marker)
  fs.copyFileSync(path.join(project_path,'memory-binding.json'),path.join(movedRecord,'memory-binding.json'))
  write(index,{schema_version:2,projects:[{local_project_id,work_directory:moved}]})
  assert.equal(service.registrationIndex(space,old),index)
  assert.equal(service.projects(workspace_id)[0].connection,'needs_review')
  assert.throws(()=>service.resolve({workspace_id,work_directory}),/未登记/)
  assert.throws(()=>readCaptureReceipt(service,{workspace_id,project_id,context_id,kind:'formal',task_id:'T001'}),/未登记/)
  fs.renameSync(legacy,legacy+'.old')
  write(file,marker)
  write(index,{schema_version:2,projects:[entry]})
  assert.equal(service.verifyBinding(space,old).localId,local_project_id)
  write(index,{schema_version:2,projects:[entry,{...entry,work_directory:platform}]})
  assert.throws(()=>service.verifyBinding(space,old),/身份/)
  write(index,{schema_version:2,projects:[entry]})
  service.registerDataAgent({...input,data_agent_index:index})
  const bound = service.bindings(workspace_id)[0]
  assert.equal(bound.local_project_id,local_project_id)
  assert.equal(bound.data_agent_index,index)
  const other = randomUUID()
  write(file,{...marker,local_project_id:other})
  assert.throws(()=>service.verifyBinding(space,bound),/身份/)
  write(index,{schema_version:2,projects:[{...entry,local_project_id:other}]})
  assert.throws(()=>service.verifyBinding(space,bound),/身份/)
  assert.throws(()=>service.registerDataAgent({...input,data_agent_index:index}),/身份/)
})

test('注册可采用匹配四项的提案，查询与回执仅使用已生效绑定', t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-binding-states-'))
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
  t.after(()=>{service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id} = service.management.createWorkspace({name:'隔离绑定'})
  const {project_id} = service.management.createProject({workspace_id,name:'测试',project_type:'product'})
  const work_directory = path.join(root,'work')
  const project_path = path.join(work_directory,'.data-agent')
  fs.mkdirSync(project_path,{recursive:true})
  const index = path.join(root,'project-index.json')
  fs.writeFileSync(index,JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  const context_id = 'C011'
  const target = {workspace_id,project_id,context_id,port:8898}
  const mirror = (active,pending)=>fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({schema_version:2,active,pending}))
  const input = {data_agent_root:root, data_agent_index:index, work_directory}
  const space = service.workspace(workspace_id)
  mirror(null,{workspace_id,project_id,port:8898})
  assert.throws(()=>service.registerDataAgent({...input,target}),/注册目标/)
  mirror(null,target)
  assert.throws(()=>service.registerDataAgent(input),/已生效/)
  for (const mismatch of [{workspace_id:'elsewhere'},{project_id:'P9999'},{context_id:'C012'},{port:8899}]) {
    assert.throws(()=>service.registerDataAgent({...input,target:{...target,...mismatch}}),/注册目标/)
  }
  service.registerDataAgent({...input,target})
  const binding = service.bindings(workspace_id)[0]
  assert.equal(service.bindingStatus(space,binding),'local_invalid')
  assert.throws(()=>service.resolve({workspace_id,work_directory}),/已生效/)
  assert.throws(()=>readCaptureReceipt(service,{workspace_id,project_id,context_id,task_id:'T009',kind:'formal'}),/已生效/)
  mirror({...target,port:8899},target)
  assert.throws(()=>service.verifyBinding(space,binding),/端口/)
  mirror(target,{...target,context_id:'C012'})
  assert.equal(service.bindingStatus(space,binding),'local_valid')
  assert.equal(service.verifyBinding(space,binding).context_id,context_id)
  mirror(null,{...target,reason:'等待重试'})
  assert.throws(()=>service.verifyBinding(space,binding),/已生效/)
})
