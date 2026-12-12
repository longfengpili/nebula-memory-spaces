import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { teamToolCall } from '../lib/team/team-mcp.mjs'

test('MCP 查询和画像严格转发到配置的接入端',async t=>{
  const calls=[]
  const server=http.createServer(async(req,res)=>{
    let body=''; for await(const part of req) body+=part
    calls.push([req.method,req.url,req.headers.authorization,body])
    res.end(JSON.stringify({ok:true}))
  }).listen(0,'127.0.0.1')
  await once(server,'listening');t.after(()=>server.close())
  const config={url:'http://127.0.0.1:'+server.address().port,token:'fixture'}
  assert.deepEqual(await teamToolCall('search_memories',{query:'麻将',scope:'project',workspace_id:'ju',project_id:'P001'},config),{ok:true})
  const query=new URL(calls[0][1],config.url)
  assert.equal(query.pathname,'/api/team/search')
  assert.equal(query.searchParams.get('q'),'麻将')
  assert.equal(query.searchParams.get('layer'),'project')
  assert.equal(calls[0][2],'Bearer fixture')
  await teamToolCall('create_profile',{layer:'personal',source_type:'text',title:'术语',text:'说明'},config)
  assert.equal(calls[1][0],'POST')
  assert.equal(calls[1][1],'/api/team/profiles')
  await assert.rejects(teamToolCall('search_memories',{query:'q',work_directory:'D:/private'},config))
  await assert.rejects(teamToolCall('get_memory_stats',{},{url:'http://example.org',token:'fixture'}))
})
