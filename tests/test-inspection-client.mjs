import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const exec=promisify(execFile)

test('巡检共用客户端保留异常响应的状态码并隐藏回包内容', async t=>{
  const {requestInspection}=await import('../lib/inspection/client.mjs')
  const authorization={port:8898,instance_id:'a'.repeat(64),token:'b'.repeat(43)}
  const request=()=>requestInspection('relation-inspector-status',undefined,authorization)
  const valid={instance_id:authorization.instance_id,result:{pending:1}}
  const cases=[
    [new Response('代理错误 '+authorization.token,{status:502}), '巡检请求失败（HTTP 502）'],
    [new Response(null,{status:204}), '巡检响应为空（HTTP 204）'],
    [Response.json({error:'巡检授权无效 '+authorization.token},{status:403}),
      '巡检 Agent 授权无效，请核对目标实例和授权文件（HTTP 403）'],
    [new Response('无效 JSON '+authorization.token), '巡检响应不是有效 JSON（HTTP 200）'],
    [Response.json(null), '星域实例或巡检响应不匹配'],
    [Response.json(valid), null],
  ]
  const fetchMock=t.mock.method(globalThis,'fetch')
  for (const [response,message] of cases) {
    fetchMock.mock.mockImplementationOnce(async()=>response,fetchMock.mock.callCount())
    if (message) await assert.rejects(request(),{message})
    else assert.deepEqual(await request(),valid)
  }
})

test('星域命令独立核验授权、领取和回传巡检任务', async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-inspection-cli-'))
  const instance='a'.repeat(64),token='b'.repeat(43)
  const requests=[]
  const server=http.createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req) body+=chunk
    requests.push([req.method,req.url,body ? JSON.parse(body) : null])
    res.setHeader('content-type','application/json')
    if (req.headers.authorization!=='Bearer '+token || req.headers['x-nebula-inspector-instance']!==instance) {
      res.statusCode=403
      return res.end(JSON.stringify({error:'巡检授权无效'}))
    }
    const result=req.url==='/api/inspections/claims' ? {job:{id:'job-1',lease:'lease-1'}} :
      req.url.endsWith('/results') ? {accepted:true} : {pending:1}
    res.end(JSON.stringify({instance_id:instance,result}))
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const port=server.address().port
  const auth=path.join(folder,'import.json'),saved=path.join(folder,'saved.json'),finish=path.join(folder,'result.json')
  const input={schema_version:1,instance_id:instance,port,token}
  fs.writeFileSync(auth,JSON.stringify(input))
  const cli=async (action,...flags)=>{
    const {stdout}=await exec(process.execPath,['bin/nebula.mjs','inspect',action,'--auth-file',saved,...flags])
    assert.ok(!stdout.includes(token))
    return JSON.parse(stdout)
  }
  const connected=await cli('connect','--input',auth)
  assert.deepEqual(connected,{authorized:true,port,instance_id:instance,result:{pending:1}})
  assert.equal((await cli('status')).result.pending,1)
  const claimed=(await cli('claim','--capability','recommend_profile')).result.job
  fs.writeFileSync(finish,JSON.stringify({...claimed,result:{skip:true}}))
  assert.equal((await cli('finish','--input',finish)).result.accepted,true)
  assert.deepEqual(requests,[
    ['GET','/api/inspections/queue',null],['GET','/api/inspections/queue',null],
    ['POST','/api/inspections/claims',{capabilities:['recommend_profile']}],
    ['POST','/api/inspections/tasks/job-1/results',{id:'job-1',lease:'lease-1',result:{skip:true}}],
  ])
  fs.writeFileSync(auth,JSON.stringify({...input,instance_id:'c'.repeat(64)}))
  await assert.rejects(cli('connect','--input',auth),/授权无效/)
  assert.deepEqual(JSON.parse(fs.readFileSync(saved,'utf8')),input)
})


test('运行中的团队星域接受本机巡检凭证且拒绝代理转发', async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-inspection-runtime-'))
  const reserved=http.createServer().listen(0,'127.0.0.1')
  await once(reserved,'listening')
  const port=reserved.address().port
  await new Promise(resolve=>reserved.close(resolve))
  const origin='http://127.0.0.1:'+port
  const root=path.join(folder,'memory')
  Object.assign(process.env,{NEBULA_SPACES_DIR:root,NEBULA_OWNER_DIRECTORY:path.join(folder,'owners'),
    NEBULA_DEVICE_FILE:path.join(folder,'device.json'),MEMORY_NEBULA_PORT:String(port),NEBULA_TEAM_ORIGIN:'https://nebula.example.test',
    NEBULA_TEAM_MODE:'1',NEBULA_ADMIN_TOKEN:'synthetic-admin-token',MEMORY_NEBULA_DISABLE_HINDSIGHT:'1'})
  const {MemoryDatabase}=await import('../lib/memory-database.mjs')
  const {memoryRootFingerprint}=await import('../lib/storage-paths.mjs')
  MemoryDatabase.prepare(root).close()
  const {ProjectMemory}=await import('../lib/project-memory.mjs')
  const service=new ProjectMemory(root)
  const token=service.database.relationMaintenance.aiJobs.setInspectorAuthorization(true)
  service.database.close()
  const instance_id=memoryRootFingerprint(root)
  const live=await (await import('../lib/runtime/index.mjs')).start()
  t.after(()=>live.stop())
  const file=path.join(folder,'auth.json')
  fs.writeFileSync(file,JSON.stringify({schema_version:1,port,instance_id,token}))
  const status=await exec(process.execPath,['bin/nebula.mjs','inspect','status','--auth-file',file])
  const result=JSON.parse(status.stdout)
  assert.equal(result.instance_id,instance_id)
  assert.equal(result.result.pending_review,0)
  const response=await fetch(origin+'/api/inspections/queue',{headers:{authorization:'Bearer '+token,
    'x-nebula-inspector-instance':instance_id,'x-forwarded-for':'192.0.2.10'}})
  assert.equal(response.status,403)
  const unrelated=await fetch(origin+'/api/profiles',{headers:{authorization:'Bearer '+token,
    'x-nebula-inspector-instance':instance_id}})
  assert.equal(unrelated.status,403)
  const denied=await fetch(origin+'/api/inspections/queue',{headers:{authorization:'Bearer '+'z'.repeat(43),
    'x-nebula-inspector-instance':instance_id}})
  assert.equal(denied.status,403)
})
