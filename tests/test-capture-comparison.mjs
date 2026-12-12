import './test-support/isolated-data-agent.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { compareCapture } from '../lib/delivery/capture-comparison.mjs'

const input = { scope:'project', workspace_id:'work', project_id:'P1', context_id:'C1',
  concept_key:'level-funnel', definition:'按 user_level 统计关卡到达', applicability:'正式关卡' }
const hit = { id:'old', level:'project', concept_key:'level-funnel', definition:input.definition,
  scope:input.applicability, revision:'current', conflict_eligible:true }
function memory(hits) {
  return { captureCheck:query=>({
    hits: query.cursor ? hits.slice(1) : hits.slice(0,1),
    next_cursor:!query.cursor && hits.length>1 && query.concept_key ? 'p2' : null
  }) }
}

test('finds all exact matches and never silently reuses when definitions diverge', async () => {
  const result = await compareCapture(memory([hit, {...hit,id:'different',definition:'按 level_id 统计关卡到达'}]),input)
  assert.equal(result.status,'conflict')
  assert.equal(result.target_id,'different')
  assert.equal(result.matches.length,2)
})

test('reuses an identical rule and sends nothing to the model', async () => {
  const result = await compareCapture(memory([hit]),input,{ compareCapture:()=>assert.fail('deterministic outcome') })
  assert.equal(result.status,'reuse')
  assert.equal(result.mode,'rules')
  assert.equal(result.target_id,'old')
})

test('keeps failed or ungrounded AI comparisons pending', async () => {
  const alternate = {...hit, concept_key:'alt'}
  const model = { compareCapture:async()=>({status:'ok',reply:{action:'reuse',target_id:'old',reason:'同一口径',
    candidate_quote:'按 user_level', match_quote:'杜撰内容'}}) }
  const result = await compareCapture(memory([alternate]),input,model)
  assert.equal(result.status,'confirmation_pending')
  assert.equal(result.mode,'rules')
  assert.equal(result.ai_status,'invalid_response')
})

test('accepts grounded AI comparison of a known candidate', async () => {
  const alternate = {...hit, concept_key:'alt'}
  const model = { compareCapture:async()=>({status:'ok',reply:{action:'reuse',target_id:'old',reason:'同一口径',
    candidate_quote:'按 user_level', match_quote:'按 user_level'}}) }
  const result = await compareCapture(memory([alternate]),input,model)
  assert.equal(result.status,'reuse')
  assert.equal(result.mode,'ai')
  assert.equal(result.concept_key,'alt')
})

test('bound HTTP submissions reuse existing memory and queue conflicts, with an independent AI comparison', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-capture-http-'))
  const database=path.join(root,'data')
  MemoryDatabase.prepare(database).close()
  const previous=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=database
  const {activateSqliteProjectMemory,handleProjectMemory}=await import('../lib/project-memory-http.mjs')
  const service=activateSqliteProjectMemory()
  t.after(async ()=>{
    await service.inspectionModel.stop()
    service.database.close()
    if (previous===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  const {workspace_id}=service.management.createWorkspace({name:'入库比对测试空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'项目',project_type:'product'})
  const context_id='C001'
  const scope={workspace_id,project_id,context_id}
  const platform=path.join(root,'agent'),work_directory=path.join(platform,'business')
  const project_path=path.join(work_directory,'.data-agent')
  fs.mkdirSync(project_path,{recursive:true})
  fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
    schema_version:1,project_id,context_id,nebula:{workspace_id,port:18998}
  }))
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  service.registerDataAgent({data_agent_root:platform,work_directory})
  const known={...scope,title:'关卡到达',text:'按 user_level 匹配关卡到达',applicability:'本项目关卡',concept_key:'level-funnel'}
  const initial=service.workflow('submit-note',known)
  service.workflow('confirm',{...scope,id:initial.id,title:known.title,confirmation_ref:'fixture'})
  const listener=createServer((req,res)=>handleProjectMemory(req,res,new URL(req.url,'http://'+req.headers.host)))
  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  t.after(()=>{listener.closeAllConnections();listener.close()})
  const base='http://127.0.0.1:'+listener.address().port
  const compare='/api/memories/comparisons'
  const submit='/api/workspaces/'+workspace_id+'/projects/'+project_id+'/memory-candidates'
  const post=(route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const preview=await (await post(compare,{...known,scope:'project'})).json()
  assert.equal(preview.status,'reuse')
  assert.equal(preview.mode,'rules')
  const reused=await (await post(submit,known)).json()
  assert.equal(reused.status,'reused')
  assert.equal(reused.id,preview.target_id)
  const changed={...known,text:'按 level_id 统计关卡到达'}
  const submitted=await (await post(submit,changed)).json()
  assert.equal(submitted.status,'pending')
  assert.equal(submitted.comparison.status,'conflict')
  assert.equal(service.workflow('candidates',scope).items[0].id,submitted.id)
  assert.equal(service.workflow('candidates',scope).items[0].requires_conflict_review,true)
  assert.equal((await post(compare,{...known,scope:'project',context_id:'C999'})).status,400)

  const modelCalls=[]
  const fakeModel=createServer(async (req,res)=>{
    const chunks=[]
    for await (const chunk of req) chunks.push(chunk)
    const request=JSON.parse(Buffer.concat(chunks))
    const payload=JSON.parse(request.messages.at(-1).content)
    modelCalls.push(payload)
    const reply={action:'reuse',target_id:preview.target_id,reason:'正文一致',
      candidate_quote:'按 user_level 匹配关卡到达',match_quote:'按 user_level 匹配关卡到达'}
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}))
  })
  fakeModel.listen(0,'127.0.0.1')
  await once(fakeModel,'listening')
  t.after(()=>{fakeModel.closeAllConnections();fakeModel.close()})
  const settings=await fetch(base+'/api/settings/inspections/model',{
    method:'PATCH',headers:{'content-type':'application/json',origin:base,'sec-fetch-site':'same-origin'},
    body:JSON.stringify({capture_comparison:true,base_url:'http://127.0.0.1:'+fakeModel.address().port+'/v1',model:'local-test'})
  })
  assert.equal(settings.status,200,await settings.clone().text())
  const config=await settings.json()
  assert.equal(config.enabled,false)
  assert.equal(config.capture_comparison,true)
  const lookup=new URLSearchParams({...scope,scope:'context',purpose:'capture-check',concept_key:known.concept_key})
  assert.equal((await (await fetch(base+'/api/memories/search?'+lookup)).json()).ai_capture,true)
  const delegated=await (await post(compare,{...known,scope:'project',concept_key:'another-title'})).json()
  assert.equal(delegated.status,'reuse')
  assert.equal(delegated.mode,'ai')
  assert.equal(delegated.target_id,preview.target_id)
  assert.equal(modelCalls.length,1)
  assert.equal(modelCalls[0].task,'capture_comparison')
  assert.doesNotMatch(JSON.stringify(modelCalls[0]),/work_directory|evidence_refs/)
  const local=await (await post(compare,{...known,scope:'project',concept_key:'another-title',use_ai:false})).json()
  assert.equal(local.mode,'rules')
  assert.equal(local.status,'confirmation_pending')
  assert.equal(modelCalls.length,1)
})
