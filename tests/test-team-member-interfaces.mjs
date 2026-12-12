import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {TeamGateway} from '../lib/team/team-access-gateway.mjs'

test('同一凭证从 MCP 和 HTTP 查询一致，撤权拒绝在途写入', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'team-members-'))
  const memory=path.join(root,'memory')
  MemoryDatabase.prepare(memory).close()
  const service=new ProjectMemory(memory)
  const admin=randomBytes(32).toString('hex')
  const gate=new TeamGateway(memory,service,{NEBULA_ADMIN_TOKEN:admin})
  const server=http.createServer((req,res)=>gate.handle(req,res,new URL(req.url,'http://localhost')))
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{gate.close();server.closeAllConnections();await new Promise(r=>server.close(r));service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const url='http://127.0.0.1:'+server.address().port
  const {token,credential}=gate.access.issue({actor_id:'wang',actor_name:'小王',client:'测试 MCP',grants:[
    {layer:'personal',permissions:['read_memory','write_memory','read_profile','write_profile']}]})
  const headers={authorization:'Bearer '+token,'content-type':'application/json'}
  const proc=spawn(process.execPath,[fileURLToPath(new URL('../bin/nebula.mjs',import.meta.url)),'mcp'],
    {env:{...process.env,NEBULA_TEAM_URL:url,NEBULA_TEAM_TOKEN:token,NEBULA_WORKSPACE_ID:'space-default'},stdio:['pipe','pipe','inherit'],windowsHide:true})
  t.after(()=>proc.kill())
  const replies=createInterface({input:proc.stdout})[Symbol.asyncIterator]()
  let seq=0
  async function tool(name,args){
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name,arguments:args}})+'\n')
    const response=JSON.parse((await replies.next()).value)
    assert.equal(response.result?.isError,undefined,JSON.stringify(response))
    return JSON.parse(response.result.content[0].text)
  }
  const created=await tool('submit_memory',{scope:'personal',title:'共享示例口径',text:'示例样本只统计一次。'})
  assert.equal(created.stored,true)
  const mcp=await tool('search_memories',{scope:'personal',query:'共享示例口径'})
  const api=await fetch(url+'/api/team/search?layer=personal&q='+encodeURIComponent('共享示例口径'),{headers}).then(r=>r.json())
  assert.deepEqual(mcp.hits,api.hits)
  assert.equal(api.hits[0].id,created.id)
  const data=await fetch(url+'/api/team/detail?layer=personal&id='+encodeURIComponent(created.id),{headers}).then(r=>r.json())
  assert.equal(data.item.provenance.actor_name,'小王')
  // 服务先取得身份并开始读取流，再撤销权限，最后交付剩余正文。
  const started=once(server,'request')
  let end
  const outcome=new Promise((resolve,reject)=>{
    const req=http.request(url+'/api/team/memories',{method:'POST',headers},res=>{res.resume();resolve(res.statusCode)})
    req.on('error',reject)
    req.write('{"layer":"personal",')
    end=()=>req.end('"title":"撤权","text":"不应入库"}')
  })
  await started;gate.access.revoke(credential.id);end()
  assert.equal(await outcome,401)
  const denied=await fetch(url+'/api/team/search?layer=personal&q='+encodeURIComponent('共享示例口径'),{headers})
  assert.equal(denied.status,401)
})
