import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { handleRemoteMcp } from '../lib/team/team-remote-mcp.mjs'
import { mcpTools } from '../lib/team/team-mcp-tools.mjs'
import { readTeamSearch } from '../lib/team/team-search-history.mjs'

test('Streamable HTTP 协商、通知、团队工具与逐范围授权', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-remote-'))
  MemoryDatabase.prepare(dir).close()
  const service=new ProjectMemory(dir)
  const {workspace_id}=service.management.createWorkspace({name:'团队测试空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'团队测试项目',project_type:'product'})
  const workspace={layer:'workspace',workspace_id},project={layer:'project',workspace_id,project_id}
  let principal={id:'test-grant',actor_id:'member',actor_name:'成员',client:'MCP',grants:[
    {...workspace,permissions:['read_memory','write_memory','write_profile']},{...project,permissions:['write_profile']}
  ]}
  const server=http.createServer((req,res)=>handleRemoteMcp({req,res,service,principal,refreshPrincipal:()=>principal}))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve))
    service.database.close()
    fs.rmSync(dir,{recursive:true,force:true})
  })
  const url='http://127.0.0.1:'+server.address().port+'/mcp'
  const headers={'content-type':'application/json',accept:'application/json, text/event-stream'}
  const post=(message,extra={})=>fetch(url,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(message)})
  let seq=0
  const call=async(method,params)=>(await post({jsonrpc:'2.0',id:++seq,method,params})).json()
  const tool=async(name,args)=>(await call('tools/call',{name,arguments:args})).result
  assert.equal((await fetch(url)).status,405)
  assert.equal((await post({}, {accept:'application/json'})).status,406)
  assert.equal((await post({}, {'content-type':'application/xml'})).status,415)
  assert.equal((await post({}, {'mcp-protocol-version':'invalid'})).status,400)
  assert.equal((await post([])).status,400)
  const init=await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})
  assert.equal(init.result.protocolVersion,'2025-06-18')
  const notification=await post({jsonrpc:'2.0',method:'notifications/initialized'})
  assert.equal(notification.status,202)
  assert.equal(await notification.text(),'')
  assert.deepEqual((await call('tools/list')).result.tools,mcpTools(true))
  const reviews=()=>call('tools/call',{name:'list_reviews',arguments:{}})
  assert.equal((await reviews()).error.code,-32602)
  const member=principal
  principal={...member,reviewReader:true}
  assert.deepEqual((await call('tools/list')).result.tools,mcpTools(true,true))
  assert.ok(Array.isArray(JSON.parse((await reviews()).result.content[0].text).items))
  principal=member
  assert.equal((await reviews()).error.code,-32602)
  assert.deepEqual(mcpTools(false).find(t=>t.name==='submit_memory').inputSchema.properties.scope.enum,['personal','project'])
  assert.equal((await call('tools/call',{name:'invalid'})).error.code,-32602)
  const record=await tool('submit_memory',{scope:'workspace',workspace_id,title:'空间定义',text:'进入审核的定义'})
  assert.equal(JSON.parse(record.content[0].text).status,'pending')
  for(const scope of [workspace,project]){
    const ok=await tool('create_profile',{...scope,source_type:'text',title:'团队规则',text:'团队画像'})
    assert.deepEqual(JSON.parse(ok.content[0].text).scope,scope)
  }
  const denied=await tool('create_profile',{layer:'personal',source_type:'text',title:'拒绝',text:'没有个人写入授权'})
  assert.equal(denied.isError,true)
  const limited=await tool('get_inspection_queue',{})
  assert.equal(limited.isError,true)
  await t.test('团队 MCP 个人检索后按工具声明读取原文，仅匹配范围时累计',async()=>{
    principal={...member,grants:[{layer:'personal',permissions:['read_memory']}]}
    service.database.putPersonalKnowledge({id:'1',title:'原文',definition:'原文'})
    const {tools}=(await call('tools/list')).result
    const schema=tools.find(item=>item.name==='get_memory').inputSchema
    assert.ok(schema.properties.layer?.enum.includes('personal'))
    const search=await tool('search_memories',{scope:'personal',query:'原文',task_id:'T'})
    assert.ok(!search.isError)
    const {history_id,hits,scope}=JSON.parse(search.content[0].text)
    assert.equal(scope.layer,'personal')
    const args={id:hits[0].id,task_id:'T',navigation_ref:history_id}
    const reads=()=>readTeamSearch(service,principal,history_id,{trace:true}).result.usage_trace.source_reads
    assert.ok(!(await tool('get_memory',args)).isError)
    assert.equal(reads(),null)
    const detail=await tool('get_memory',{...args,layer:scope.layer})
    assert.ok(!detail.isError)
    assert.equal(JSON.parse(detail.content[0].text).item.id,args.id)
    assert.equal(reads(),1)
  })
  principal=null
  assert.equal((await post({jsonrpc:'2.0',id:999,method:'tools/list'})).status,401)
})
