import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {TeamGateway} from '../lib/team/team-access-gateway.mjs'
import {runTeamOperation} from '../lib/team/team-operations.mjs'
import {reviewEvents} from '../lib/team/team-provenance.mjs'
import {reviewOwner} from '../lib/team/team-admin-history.mjs'
import {typedReviewId} from '../lib/reviews/review-resources.mjs'

test('管理员独占审核，旧成员授权不能登录或提交决定',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-review-test-'))
  const root=path.join(dir,'memory')
  const previousRoot=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=root
  t.after(()=>{if(previousRoot) process.env.NEBULA_SPACES_DIR=previousRoot;else delete process.env.NEBULA_SPACES_DIR})
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root)
  let team=true
  const gate=new TeamGateway(root,service,{NEBULA_ADMIN_TOKEN:'test-only-owner'},null,()=>team?'team':'single')
  const {handleProjectMemory,activateSqliteProjectMemory}=await import('../lib/project-memory-http.mjs')
  const httpService=activateSqliteProjectMemory()
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost')
    if(await gate.handle(req,res,url)) return
    if(!await handleProjectMemory(req,res,url,{},null,null,null,null,team)) res.writeHead(404).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{await new Promise(done=>server.close(done));gate.close();httpService.database.close();service.database.close();fs.rmSync(dir,{recursive:true,force:true})})
  const origin='http://127.0.0.1:'+server.address().port
  const create=name=>service.management.createWorkspace({name}).workspace_id
  const a=create('审核范围 A')
  const grant=(workspace_id,permissions)=>({layer:'workspace',workspace_id,permissions})
  const actor={actor_id:'member-1',actor_name:'林青',client:'林青的 API',grants:[grant(a,['write_memory'])]}
  assert.equal(reviewOwner(false).actor_id,reviewOwner(true).actor_id)
  assert.equal(reviewOwner(true).actor_id,'instance-owner')
  assert.throws(()=>gate.access.issue({...actor,grants:[grant(a,['review_memory'])]}))
  const {token,credential}=gate.access.issue(actor)
  gate.access.db.prepare('UPDATE credentials SET record=? WHERE id=?').run(JSON.stringify({...credential,grants:[grant(a,['review_memory','write_memory'])]}),credential.id)
  const make=(space,title)=>{
    const layer=grant(space,['write_memory','read_memory'])
    const created=runTeamOperation({service,principal:{...actor,id:'submitter',grants:[layer]},method:'POST',route:'memories',input:{layer:'workspace',workspace_id:space,title,text:title}})
    return JSON.parse(created.id)[1]
  }
  const target=make(a,'网页审核样例')
  const request=(url,{method='GET',cookie,body,auth=token}={})=>fetch(origin+url,{method,
    headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{authorization:'Bearer '+auth})},body:body&&JSON.stringify(body)})
  const login=await request('/api/team/login',{method:'POST',body:{token}})
  assert.equal(login.status,401)
  assert.equal(login.headers.get('set-cookie'),null)
  const reviewId=typedReviewId('workspace',{id:target,workspace_id:a})
  const decision={decision:'PASS',reviewer:'冒名'}
  assert.equal((await request('/api/settings/smart-review',{method:'PATCH',body:{kind:'wiki',mode:'smart'}})).status,403)
  for(const url of ['/api/settings/smart-review','/memory-reviews','/api/reviews','/api/team/reviews?reviewReader=true','/api/team/reviews/'+reviewId+'/source']) assert.equal((await request(url)).status,403)
  for(const url of ['/api/reviews/'+reviewId+'/decisions','/api/workspaces/'+a+'/memory-candidates/'+target+'/reviews']) {
    assert.equal((await request(url,{method:'POST',body:decision})).status,403)
  }
  assert.equal(reviewEvents(service.database,reviewId).length,0)
  if(process.env.NEBULA_ACCEPT_PLAYWRIGHT) {
    const other=create('审核范围 B')
    const {project_id}=service.management.createProject({workspace_id:other,name:'空项目',project_type:'product'})
    const browser=await createRequire(import.meta.url)(process.env.NEBULA_ACCEPT_PLAYWRIGHT).chromium.launch({channel:'msedge'})
    try {
      const page=await browser.newPage()
      await page.goto(origin+'/team-login')
      await page.locator('#secret').fill(token)
      await page.getByRole('button',{name:'登录'}).click()
      await page.locator('#error').getByText(/登录失败/).waitFor()
      await page.locator('#secret').fill('test-only-owner')
      await Promise.all([page.waitForURL('**/memory-settings'),page.getByRole('button',{name:'登录'}).click()])
      await page.goto(origin+'/memory-reviews')
      const types=page.locator('#review-kind')
      const labels=()=>types.locator('option').allTextContents()
      await page.locator('#review-queue button').filter({hasText:'网页审核样例'}).waitFor()
      const all=await labels()
      assert.ok(all.includes('空间候选（1）'))
      for(const type of ['description','relations','wiki','company']){
        await types.selectOption(type)
        assert.deepEqual(await labels(),all)
        assert.equal(await page.locator('#review-queue button').count(),type==='company'?1:0)
      }
      await page.locator('#review-workspace').selectOption(other)
      await page.waitForFunction(()=>document.querySelector('#review-kind').selectedOptions[0].text==='空间候选（0）')
      await page.locator('#review-project').selectOption(project_id)
      await page.waitForFunction(()=>document.querySelector('#review-kind').selectedOptions[0].text==='空间候选（0）')
      await types.selectOption('relations')
      await page.locator('#review-relation-group').selectOption('definitions')
      assert.ok((await labels()).includes('空间候选（0）'))
      await page.locator('#review-workspace').selectOption(a)
      await page.waitForFunction(()=>document.querySelector('#review-kind').textContent.includes('空间候选（1）'))
      await types.selectOption('company')
      await page.locator('#review-query').fill('无匹配的标题')
      assert.ok((await labels()).includes('空间候选（0）'))
      await page.locator('#review-query').clear()
      assert.deepEqual(await labels(),all)
      await page.locator('#review-queue button').filter({hasText:'网页审核样例'}).click()
      await page.getByRole('button',{name:'通过并发布'}).click()
      await page.waitForFunction(()=>document.querySelector('#review-status').textContent.includes('已发布'))
      assert.ok((await labels()).includes('空间候选（0）'))
      await page.locator('#review-state').selectOption('confirmed')
      await page.locator('#review-queue button').filter({hasText:'网页审核样例'}).waitFor()
      await types.selectOption('wiki')
      assert.ok((await labels()).includes('空间候选（1）'))
      const [event]=reviewEvents(service.database,reviewId)
      assert.equal(event.review_channel,'web')
      assert.equal(event.actor_id,'instance-owner')
    } finally {await browser.close()}
  }
  const ownerLogin=await request('/api/team/login',{method:'POST',body:{token:'test-only-owner'}})
  const ownerCookie=ownerLogin.headers.get('set-cookie').split(';')[0]
  for(const mode of [false,true]) {
    team=mode
    const id=make(a,'所有者审核 '+mode)
    const path='/api/workspaces/'+a+'/memory-candidates/'+id+'/reviews'
    const result=await request(path,{cookie:ownerCookie,method:'POST',body:decision})
    assert.equal(result.status,200,await result.text())
    const [event]=reviewEvents(service.database,typedReviewId('workspace',{workspace_id:a,id}))
    assert.equal(event.actor_id,'instance-owner')
    assert.equal(event.actor_name,mode?'所有者':'本人')
  }
})
