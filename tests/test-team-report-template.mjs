import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import {createServer} from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {TeamGateway} from '../lib/team/team-access-gateway.mjs'

test('团队模板只允许当前目录读取有效空间画像对应的 HTML 文件',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'team-template-'))
  const memory=path.join(root,'memory')
  MemoryDatabase.prepare(memory).close()
  const service=new ProjectMemory(memory)
  const gate=new TeamGateway(memory,service,{NEBULA_ADMIN_TOKEN:randomUUID()})
  const server=createServer((req,res)=>gate.handle(req,res,new URL(req.url,'http://localhost')))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    gate.close()
    service.database.close()
    fs.rmSync(root,{recursive:true,force:true})
  })
  const origin='http://127.0.0.1:'+server.address().port
  const {workspace_id}=service.management.createWorkspace({name:'Template'})
  const {project_id}=service.management.createProject({workspace_id,name:'Demo',project_type:'product'})
  const project={workspace_id,project_id}
  const grants=[{layer:'project',...project,permissions:['read_profile']},
    {layer:'workspace',workspace_id,permissions:['read_profile','read_source']}]
  const activation=gate.access.issueActivation({actor_id:'tester',actor_name:'tester',
    client:'data-agent',client_type:'data-agent',grants},origin)
  const {token}=gate.access.activate(activation,origin)
  const credential=gate.access.authenticate(token)
  const headers={authorization:'Bearer '+token,'content-type':'application/json'}
  const reply=await fetch(origin+'/api/team/bindings',{method:'POST',headers,
    body:JSON.stringify({...project,local_project_id:randomUUID()})})
  assert.equal(reply.status,200)
  const {context_id}=(await reply.json()).scope
  const source=path.join(root,'base.html')
  fs.writeFileSync(source,'<main>report</main>')
  const id='W'+'a'.repeat(32),version='v001',ref='source-archive:'+id+':'+version
  service.sourceArchive.save({id,version,title:'template',scope:{workspace_id},
    files:[{source,name:'base.html'},{source,name:'unrelated.txt'}]})
  service.createAuthoredProfile({layer:'workspace',workspace_id,title:'HTML 模板',
    text:'[模板](/memories?workspace='+workspace_id+'&memory='+encodeURIComponent(ref)+')',enabled:true})
  const get=async(extra={})=>{
    const params=new URLSearchParams({...project,context_id,id:ref,part:'manifest',...extra})
    const result=await fetch(origin+'/api/team/report-template?'+params,{headers})
    return {status:result.status,data:await result.json()}
  }
  const manifest=await get()
  assert.equal(manifest.status,200,JSON.stringify(manifest.data))
  assert.equal(manifest.data.files.length,1)
  assert.equal(manifest.data.files[0].base64,undefined)
  assert.equal(manifest.data.archive_id,ref)
  const original=await get({part:'original'})
  assert.equal(original.status,200)
  assert.deepEqual(Buffer.from(original.data.files[0].base64,'base64'),fs.readFileSync(source))
  assert.equal((await get({context_id:'C001'})).status,403)
  assert.equal((await get({id:ref.replace('v001','v002')})).status,404)
  assert.equal((await get({part:'invalid'})).status,400)
  gate.access.update(credential.id,[grants[0],{...grants[1],permissions:['read_profile']}])
  assert.equal((await get()).status,403)
  assert.equal((await get({part:'original'})).status,403)
})
