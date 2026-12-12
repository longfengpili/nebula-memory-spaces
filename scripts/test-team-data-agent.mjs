// node scripts/test-team-data-agent.mjs <data-agent checkout>
import '../tests/test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { DataAgentSetup } from '../lib/delivery/data-agent-setup.mjs'
import { TeamGateway } from '../lib/team/team-access-gateway.mjs'
import { importTeamConnection } from '../lib/team-client.mjs'
import { fileURLToPath } from 'node:url'

const cwd=fs.realpathSync(process.argv[2]), exec=promisify(execFile)
const python=process.env.PYTHON || (process.platform==='win32'?'python':'python3')
const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'team-cross-client-')))
const root=path.join(temp,'server')
fs.mkdirSync(root)
MemoryDatabase.prepare(root).close()
const service=new ProjectMemory(root,{deviceFile:path.join(root,'device.json')})
const gate=new TeamGateway(root,service,{NEBULA_ADMIN_TOKEN:randomBytes(32).toString('hex')})
const server=http.createServer((req,res)=>gate.handle(req,res,new URL(req.url,'http://localhost')))
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url='http://127.0.0.1:'+server.address().port
  const {workspace_id}=service.management.createWorkspace({name:'隔离空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'客户端测试',project_type:'product'})
  service.management.createProject({workspace_id,name:'未授权项目',project_type:'product'})
  async function activate(actor, type, grants) {
    const home = path.join(temp, 'client-' + actor)
    fs.mkdirSync(home)
    const file = path.join(home, 'access.nebula')
    const envelope = gate.access.issueActivation({actor_id:actor, actor_name:actor,
      client:type, client_type:type, grants}, url)
    fs.writeFileSync(file, JSON.stringify(envelope))
    const secrets = new Map()
    const identity = await importTeamConnection(file, {home, env:{}, trustOrigin:url,
      vault:{read:key=>secrets.get(key), write:(key, token)=>secrets.set(key, token)}})
    assert.equal(identity.client_type, type)
    assert.equal(identity.actor_id, actor)
    assert.equal(secrets.size, 1)
    return {token:[...secrets.values()][0], id:identity.credential_id}
  }
  const state=service.native.load(workspace_id)
  state.policies[project_id]={enabled:true,authorization_ref:'test'}
  service.native.save(workspace_id,state)
  const clients=[]
  for (const name of ['a','b']) {
    const permissions=['read_memory','write_memory','read_profile','read_source','write_profile']
    const grants=[
      {layer:'project',workspace_id,project_id,permissions},
      ...(name==='a'?[{layer:'personal',permissions},{layer:'workspace',workspace_id,permissions}]:[])
    ]
    const credential=await activate(name, 'data-agent', grants)
    const {token}=credential
    const work=path.join(temp,name),record=path.join(work,'.data-agent'),task=path.join(record,'calculations','T001')
    const index=path.join(work,'test-index.json')
    fs.mkdirSync(task,{recursive:true})
    for (const dir of ['analysis-runs','thread-registry']) fs.mkdirSync(path.join(record,dir))
    for (const file of ['AGENTS.md','request.md','role-registry.json']) {
      fs.writeFileSync(path.join(record,file),file.endsWith('.json')?'{}':'测试项目')
    }
    fs.writeFileSync(path.join(task,'result.md'),'# 合成结果\n- 状态：已自检，未独立审核。\n')
    fs.writeFileSync(path.join(task,'memory-candidates.json'),JSON.stringify({items:[
      {concept_key:'demo-signal',scope:'测试',definition:'合成测试窗口按 event_time 的 UTC 日期统计。',evidence_refs:['result.md']}
    ]}))
    const env={...process.env,PYTHONIOENCODING:'utf-8',NEBULA_TEAM_URL:url,NEBULA_TEAM_TOKEN:token}
    const cli=async(commands,operation,args=[])=>{
      const base=['--index',index,operation]
      const result=await exec(python,['-X','utf8','-m','data_agent',...commands,...base,'--work-directory',work,...args],{cwd,env})
      return JSON.parse(result.stdout)
    }
    const register=async (...args)=>JSON.parse((await exec(python,[
      '-X','utf8','-m','data_agent','projects','--index',index,...args],{cwd,env})).stdout)
    const choices=await register('--list-team-projects')
    assert.equal(choices.server_url,url)
    assert.deepEqual(choices.projects,[{workspace_id,workspace_name:'隔离空间',project_id,project_name:'客户端测试'}])
    const target=['--work-directory',work,'--workspace',workspace_id,'--project-id',project_id]
    if (name==='b') {
      gate.access.update(credential.id,[{layer:'personal',permissions:['read_memory']}])
      await assert.rejects(()=>register(...target), error=>{
        assert.equal(error.code,1)
        assert.equal(JSON.parse(error.stdout).status,'pending')
        return true
      })
      const pending=JSON.parse(fs.readFileSync(path.join(record,'memory-binding.json'),'utf8'))
      assert.equal(pending.active,null)
      assert.equal(pending.pending.team_url,url)
      assert.equal(pending.pending.project_id,project_id)
      assert.equal(pending.pending.workspace_id,workspace_id)
      gate.access.update(credential.id,grants)
    }
    const registration=name==='b' ? await register('--work-directory',work,'--retry-binding') : await register(...target)
    assert.equal(registration.status,'connected')
    const binding=await cli(['memory'],'check-binding')
    const adapter=new DataAgentSetup({root:cwd,index})
    const directories=await adapter.directories()
    assert.equal(directories.available,true)
    assert.deepEqual(directories.items.map(row=>row.context_id),[binding.scope.context_id])
    const proof=await adapter.verifyDelivery({task_id:'T001',kind:'calculation'},{work_directory:work,data_agent_index:index},cwd)
    assert.deepEqual(proof.items.map(row=>row.concept_key),['demo-signal'])
    assert.deepEqual(binding.scope,{workspace_id,project_id,context_id:binding.scope.context_id})
    assert.match(binding.scope.context_id,/^C[0-9]+$/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(record,'memory-binding.json'),'utf8')).pending,null)
    assert.ok(!fs.readFileSync(path.join(record,'memory-binding.json'),'utf8').includes(token))
    const generic=async(action,layer,values)=>{
      const json=path.join(work,'input.json')
      fs.writeFileSync(json,JSON.stringify(values))
      const args=['-X','utf8','-m','data_agent','memory','team',action,'--layer',layer,'--input',json]
      if(layer!=='personal') args.push('--workspace',workspace_id)
      if(layer==='project') args.push('--project-id',project_id)
      return JSON.parse((await exec(python,args,{cwd,env})).stdout)
    }
    clients.push({cli,generic,scope:binding.scope,credential,token,task})
  }
  const [a,b]=clients
  assert.notEqual(a.scope.context_id,b.scope.context_id)
  const deliver=client=>client.cli(['memory','capture'],'delivered',['--kind','calculation','--task-id','T001'])
  const first=await deliver(a)
  assert.equal(first.status,'published',JSON.stringify(first))
  const second=await deliver(b)
  assert.equal(second.status,'reused',JSON.stringify(second))
  assert.equal((await deliver(a)).receipt_id,first.receipt_id)
  const view=await a.cli(['memory','capture'],'view-task',['--kind','calculation','--task-id','T001'])
  assert.equal(view.receipt.receipt_id,first.receipt_id)
  assert.ok(['updated','unchanged'].includes(view.sync_status),JSON.stringify(view))
  assert.equal(view.receipt.outcomes[0].current_status,'published')
  const formal='analysis-runs/T002', report=formal+'/report.md'
  const run=path.join(a.task,'..','..',formal), body='已审核的合成报告'
  const hash=createHash('sha256').update(body).digest('hex')
  fs.mkdirSync(path.join(run,'artifacts','analyst'),{recursive:true})
  fs.writeFileSync(path.join(run,'report.md'),body)
  fs.writeFileSync(path.join(run,'task-contract.md'),'```json\n{"analysis_goal":"合成验证"}\n```\n')
  fs.writeFileSync(path.join(run,'state.json'),JSON.stringify({task_id:'T002',status:'completed',report:{[report]:hash},
    report_review:{status:'passed',reviewer:'demo-reviewer',report,fingerprints:{[report]:hash}}}))
  fs.writeFileSync(path.join(run,'artifacts','analyst','memory-candidates.json'),'{"items":[]}')
  const signed=await a.cli(['memory','capture'],'delivered',['--kind','formal','--task-id','T002'])
  assert.equal(signed.task_summary.review_status,'independent_reviewed')
  assert.equal(signed.review_attestation,'client_verify_delivery')
  const hits=await b.cli(['memory'],'search',['--query','合成测试窗口'])
  assert.ok(hits.hits.length)
  const mcp=await activate('mcp-reader','mcp',[{layer:'project',workspace_id,project_id,permissions:['read_memory']}])
  const rpc=exec(process.execPath,[fileURLToPath(new URL('../bin/nebula.mjs',import.meta.url)),'mcp'],
    {env:{...process.env,NEBULA_TEAM_URL:url,NEBULA_TEAM_TOKEN:mcp.token},timeout:20000})
  rpc.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'search_memories',arguments:{scope:'project',workspace_id,project_id,query:'合成测试窗口'}}})+'\n')
  const response=JSON.parse((await rpc).stdout)
  assert.equal(response.id,1)
  assert.ok(JSON.parse(response.result.content[0].text).hits.some(row=>row.id===hits.hits[0].path))
  const src=await b.cli(['memory'],'source',['--path',hits.hits[0].path])
  assert.match(src.text,/合成结果/)
  await b.cli(['memory'],'applicable-profiles')
  for(const layer of ['personal','workspace','project']) {
    const profile=await a.generic('submit-profile',layer,{title:'测试画像 '+layer,text:'合成画像说明',enabled:true})
    const profiles=await a.generic('profiles',layer,{})
    assert.ok(profiles.items.some(item=>item.id===profile.id))
    const note=await a.generic('submit-memory',layer,{title:'合成知识 '+layer,text:'独立的示例 '+layer})
    assert.ok(['published','pending'].includes(note.status),JSON.stringify(note))
  }
  await assert.rejects(()=>b.generic('submit-memory','personal',{title:'越界示例',text:'合成示例'}))
  const receiptUrl=url+'/api/team/receipts?'+new URLSearchParams({...a.scope,kind:'calculation',task_id:'T001'})
  const fetchOther=()=>fetch(receiptUrl,{headers:{authorization:'Bearer '+b.token}})
  assert.equal((await fetchOther()).status,403)
  gate.access.update(b.credential.id,[{layer:'project',workspace_id,project_id,permissions:['read_receipt']}])
  assert.equal((await (await fetchOther()).json()).result.receipt_id,first.receipt_id)
  fs.appendFileSync(path.join(a.task,'result.md'),'证据发生变化')
  await assert.rejects(()=>deliver(a))
  gate.access.revoke(a.credential.id)
  await assert.rejects(()=>a.cli(['memory'],'check-binding'))
  console.log('两个 data-agent 客户端与独立 MCP 客户端通过签发、授权项目选择、登记、待绑定重试、收录、回执和检索检查。')
} finally {
  await new Promise(resolve=>server.close(resolve))
  gate.close()
  service.database.close()
  fs.rmSync(temp,{recursive:true,force:true})
}
