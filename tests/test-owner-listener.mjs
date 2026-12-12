import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import {execFile,spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {startOwnerListener} from '../lib/owner/owner-listener.mjs'
import {ownerDispatch} from '../lib/owner/owner-dispatch.mjs'
import {ownerRequest,resolveOwner} from '../lib/owner/owner-client.mjs'
import {resolveTeamClient,teamApiRequest} from '../lib/team-client.mjs'

test('current-user IPC runs memory tools, verified deliveries and receipts',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'nebula-owner-ci-'))
  const home=path.join(root,'user'), dir=path.join(home,'owner')
  await fs.mkdir(home)
  const db=path.join(root,'spaces')
  MemoryDatabase.prepare(db).close()
  const previous={...process.env}
  Object.assign(process.env,{NEBULA_OWNER_DIRECTORY:dir,NEBULA_SPACES_DIR:db,HOME:home,USERPROFILE:home})
  for(const key of ['NEBULA_INSTANCE_ID','NEBULA_TEAM_URL','NEBULA_TEAM_TOKEN','MEMORY_NEBULA_PORT']) delete process.env[key]
  const {activateSqliteProjectMemory,handleProjectMemory}=await import('../lib/project-memory-http.mjs')
  const service=activateSqliteProjectMemory()
  const port=43971, instanceId=randomUUID()
  const dispatch=ownerDispatch({service,port,closing:()=>false,native:(req,res,url)=>handleProjectMemory(req,res,url,{},()=>[])})
  const server=await startOwnerListener({instanceId,port,dispatch})
  t.after(async()=>{
    await server.stop()
    service.database.close()
    for(const k of ['NEBULA_OWNER_DIRECTORY','NEBULA_SPACES_DIR','HOME','USERPROFILE','NEBULA_INSTANCE_ID','NEBULA_TEAM_URL','NEBULA_TEAM_TOKEN','MEMORY_NEBULA_PORT'])
      if(previous[k]===undefined) delete process.env[k]; else process.env[k]=previous[k]
    await fs.rm(root,{recursive:true,force:true})
  })
  const entry=resolveOwner()
  assert.equal(entry.instance_id,instanceId)
  assert.equal(resolveOwner({port:port+1}),null)
  assert.throws(()=>resolveOwner({instanceId:randomUUID()}),/不匹配/)
  assert.throws(()=>resolveOwner({port,instanceId:randomUUID()}),/不匹配/)
  await assert.rejects(ownerRequest(entry,'mcp','GET','/api/team/identity',undefined,
    {'x-nebula-memory-root':'00'.repeat(32)}),/根目录/)
  await assert.rejects(ownerRequest(entry,'mcp','GET','/api/owner/context?workspace_id=absent&project_id=P1&context_id=C1'),/拒绝|核验/)
  await assert.rejects(resolveTeamClient('api',{home,env:{...process.env,NEBULA_TEAM_URL:'https://elsewhere.invalid'}}),/凭据/)
  assert.deepEqual(await resolveTeamClient('api',{home,env:{...process.env,NEBULA_TEAM_URL:'https://elsewhere.invalid',NEBULA_TEAM_TOKEN:'example-token'}}),
    {url:'https://elsewhere.invalid',token:'example-token'})
  await assert.rejects(ownerRequest({...entry,key:'00'.repeat(32)},'api','GET','/api/team/identity'),/身份/)
  await assert.rejects(ownerRequest(entry,'api','POST','/api/team/grants',{}),/授权|拒绝/)
  await assert.rejects(ownerRequest(entry,'api','GET','/api/settings/backup'),/授权|拒绝/)
  const python=(args)=>promisify(execFile)(process.env.PYTHON || 'python',args,
    {cwd:process.env.DATA_AGENT_ACCEPTANCE_ROOT,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}})
  if(process.env.DATA_AGENT_ACCEPTANCE_ROOT) {
    const child=await python(['-c','from data_agent.memory.connections import owner as o; print(o.request(o.resolve(),"GET","/api/team/identity")["client_type"])'])
    assert.equal(child.stdout.trim(),'data-agent')
    const wrongRoot=await python(['-c','import os; from data_agent.memory.connections import owner as o; os.environ["NEBULA_SPACES_DIR"]=os.environ["NEBULA_OWNER_DIRECTORY"]; exec("try:\\n o.request(o.resolve(), \'GET\', \'/api/team/identity\')\\nexcept ValueError as e:\\n print(str(e))\\nelse:\\n raise AssertionError()")'])
    assert.match(wrongRoot.stdout,/根目录/)
    const inputFile=path.join(root,'python-note.json')
    await fs.writeFile(inputFile,JSON.stringify({title:'Python 本人客户端',text:'pywire synthetic unique fact'}))
    const cli=['-m','data_agent','memory','team']
    const write=await python([...cli,'submit-memory','--layer','personal','--input',inputFile])
    assert.equal(JSON.parse(write.stdout).status,'published')
    const query=await python([...cli,'search','--layer','personal','--query','pywire'])
    assert.match(query.stdout,/pywire/)
  }
  const personal={layer:'personal',title:'合成本机测试',text:'synthetic-owner-ipc'}
  const saved=await teamApiRequest('memories',{method:'POST',body:personal})
  assert.equal(saved.status,'published')
  const search=await teamApiRequest('search',{query:{layer:'personal',q:'synthetic-owner-ipc'}})
  assert(search.hits.some(row=>row.id===saved.id))
  const {workspace_id}=service.management.createWorkspace({name:'本机验收空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'合成项目',project_type:'product'})
  const meta=service.native.load(workspace_id)
  meta.policies[project_id]={enabled:true,authorization_ref:'test'}
  service.native.save(workspace_id,meta)
  const bound=await teamApiRequest('bindings',{method:'POST',body:{layer:'project',workspace_id,project_id,local_project_id:randomUUID()}})
  const ref='calculations/T1/result.md',bytes=Buffer.from('- 状态：已自检，未独立审核')
  const summary={task_id:'T1',kind:'calculation',review_status:'self_checked',review_ref:ref,deliverables:[ref],
    evidence:[{ref,sha256:createHash('sha256').update(bytes).digest('hex')}],request:'本机验收',memory_usage:null}
  const receipt=await teamApiRequest('deliveries',{method:'POST',body:{...bound.scope,kind:'calculation',task_id:'T1',
    receipt_version:1,task_summary:summary,items:[],decisions:[],originals:[{ref,base64:bytes.toString('base64')}]}})
  const lookup=await teamApiRequest('receipts',{query:{...bound.scope,kind:'calculation',task_id:'T1'}})
  assert.equal(lookup.result.receipt_id,receipt.result.receipt_id)
  if(process.env.DATA_AGENT_ACCEPTANCE_ROOT) {
    const source=[
      'import json,sys',
      'from urllib.parse import urlencode',
      'from data_agent.memory.connections import owner as o',
      'entry=o.resolve()',
      'payload=json.loads(sys.argv[1])',
      'receipt=o.request(entry,"POST","/api/team/deliveries",payload)["result"]',
      'params={k:payload[k] for k in ("workspace_id","project_id","context_id","kind","task_id")}',
      'actual=o.request(entry,"GET","/api/team/receipts?"+urlencode(params))["result"]',
      'assert actual["receipt_id"]==receipt["receipt_id"]',
      'print(actual["receipt_id"])'
    ].join('\n')
    const pythonScope={...bound.scope,kind:'calculation',task_id:'T2'}
    const pythonRef=ref.replace('T1','T2')
    const payload={...pythonScope,receipt_version:1,items:[],decisions:[],originals:[{ref:pythonRef,base64:bytes.toString('base64')}],
      task_summary:{...summary,task_id:'T2',review_ref:pythonRef,deliverables:[pythonRef],evidence:[{...summary.evidence[0],ref:pythonRef}]}}
    const response=await python(['-c',source,JSON.stringify(payload)])
    assert(response.stdout.trim())
  }
  const mcp=spawn(process.execPath,['bin/nebula.mjs','mcp'],{env:{...process.env,NEBULA_SPACES_DIR:''},windowsHide:true,stdio:['pipe','pipe','inherit']})
  const lines=[]
  mcp.stdout.on('data',chunk=>lines.push(chunk))
  mcp.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'search_memories',arguments:{query:'synthetic-owner-ipc',scope:'personal'}}})+'\n')
  assert.equal(await new Promise((ok,fail)=>{mcp.once('error',fail);mcp.once('close',ok)}),0)
  const reply=JSON.parse(Buffer.concat(lines).toString())
  assert.match(JSON.stringify(reply.result),/synthetic-owner-ipc/)
  if(process.platform==='darwin' && process.env.CI) {
    const probe='import socket,sys;s=socket.socket(socket.AF_UNIX);s.connect(sys.argv[1])'
    await assert.rejects(promisify(execFile)('/usr/bin/sudo',['-n','-u','nobody','/usr/bin/python3','-c',probe,entry.endpoint]),error=>/Permission denied/.test(error.stderr))
  }
})
