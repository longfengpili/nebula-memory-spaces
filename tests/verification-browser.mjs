// Run with Playwright and a local Chrome installation. Uses an isolated SQLite fixture.
const {chromium}=await import(process.env.NEBULA_TEST_PLAYWRIGHT || 'playwright')
const browserEnv={...process.env}
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
if(process.argv[2]!=='--fixture'){
  const dir=fs.mkdtempSync(os.tmpdir()+'/verification-test-')
  try{
    const run=spawnSync(process.execPath,[process.argv[1],'--fixture',dir],{stdio:'inherit',timeout:60000})
    assert.equal(run.status,0)
  }finally{
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  }
  process.exit(0)
}
const root=process.argv[3]
const sock=net.createServer().listen(0,'127.0.0.1')
await once(sock,'listening')
const port=sock.address().port
await new Promise(resolve=>sock.close(resolve))
const origin='http://127.0.0.1:'+port
Object.assign(process.env,{HOME:root,USERPROFILE:root,NEBULA_SPACES_DIR:root+'/spaces',MEMORY_NEBULA_PORT:String(port),MEMORY_NEBULA_DISABLE_HINDSIGHT:'1',DATA_AGENT_STATE_DIR:root+'/agent'})
const {MemoryDatabase}=await import('../lib/memory-database.mjs')
MemoryDatabase.prepare(process.env.NEBULA_SPACES_DIR).close()
const {ProjectMemory}=await import('../lib/project-memory.mjs')
const {withVerificationAdvice}=await import('../lib/wiki/navigation.mjs')
const service=new ProjectMemory(process.env.NEBULA_SPACES_DIR)
const db=service.database,m=db.relationMaintenance
const hits=['aa','bb'].map(id=>({id,path:'personal/'+id,layer:'personal',type:'memory',concept_key:'dau',match_quality:3}))
for (const id of ['aa','bb','cc']) db.putMemory({id,workspace_id:null,owner_level:'personal',entry_type:'memory',status:'published',title:'DAU '+id,body:id==='aa'?'登录用户':'付费用户',concept_key:'dau',scope:'当日',updated_at:new Date().toISOString()})
const proof=withVerificationAdvice(service,{query:'核对原文'}, {hits:[],evidence:{status:'sufficient',answer:'核验测试',citations:[{path:'personal/cc',quote:'付费用户'}]}}).verification
const pending=withVerificationAdvice(service,{query:'核对原文-人工'}, {hits:[{path:'personal/cc'}]}).verification
m.configure({enabled:true});m.configureAi({enabled:true})
withVerificationAdvice(service,{query:'DAU'},{hits})
const job=m.claimAiInstance(Date.now(),service.profileRecommendations,['discover_existing'],null,{personal:true})
m.finishAiInstance({id:job.id,lease:job.lease,result:{action:'add',type:'difference',finding:'conflict',reason:'口径不同',quotes:{from:job.endpoints[0].body,to:job.endpoints[1].body}}},Date.now(),service.profileRecommendations)
db.close()
const server=await (await import('../lib/runtime/index.mjs')).start()
let browser
try{
browser=await chromium.launch({channel:'chrome',env:browserEnv})
for(const width of [390,1440]){
 const page=await browser.newPage({viewport:{width,height:850}})
 page.setDefaultTimeout(4500)
 page.on('pageerror',e=>console.error(e))
 page.on('response',r=>{if(r.status()>=400) console.log(r.status(),r.url())})
 await page.goto(origin+'/memory-reviews?kind=relations&relation=definitions')
 await page.locator('#review-queue button').first().click()
 await page.getByLabel('裁定依据').fill('已核对样例归档')
 await page.getByText('预览变更',{exact:true}).click()
 assert.ok(await page.getByText('确认裁定',{exact:true}).isEnabled())

 assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
 if(width===1440){
  const response=page.waitForResponse(r=>r.url().includes('/decisions'))
  await page.getByText('确认裁定',{exact:true}).click()
  const saved=await response
  assert.equal((await saved.json()).resolution.closed,true)
 }
 await page.goto(origin+'/memories')
 await page.evaluate(proof=>document.body.prepend(NebulaSearchHistory.verificationNote(proof)),proof)
 await page.getByText('查看核验回执',{exact:true}).first().click()
 await page.getByText(/核验测试/).first().waitFor()
 await page.evaluate(info=>document.body.prepend(NebulaSearchHistory.verificationNote(info)),pending)
 await page.getByText('人工核验',{exact:true}).first().click()
 await page.getByPlaceholder('粘贴选中记忆中的连续原文').fill('付费用户')
 await page.getByPlaceholder('填写实际核验的结论').fill('人工确认')
 const r=page.waitForResponse(r=>r.url().includes('/decisions'))
 await page.getByText('确认原文支持该结论',{exact:true}).click()
 assert.equal((await (await r).json()).method,'manual')
 console.log(width,'OK')
 await page.close()
}
}finally{await browser?.close();await server.stop()}
