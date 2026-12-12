import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {TeamAccess} from '../lib/team/team-access.mjs'
import {TeamOAuth} from '../lib/team/team-oauth.mjs'
import {OwnerConnections} from '../lib/owner/owner-connections.mjs'
import http from 'node:http'
import {once} from 'node:events'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {TeamGateway} from '../lib/team/team-access-gateway.mjs'

test('本地客户端按类型保留最近一次访问，重新打开授权库后仍可查看', t => {
  const dir = mkdtempSync(path.join(tmpdir(),'owner-activity-'))
  const file = path.join(dir,'auth.db')
  let access = new TeamAccess(file)
  t.after(()=>{access.close(); rmSync(dir,{recursive:true,force:true})})
  let owners = new OwnerConnections(access.db,{})
  assert.deepEqual(owners.localActivity(),[])
  t.mock.timers.enable({apis:['Date'],now:100})
  owners.recordLocalUse('data-agent')
  t.mock.timers.tick(10)
  owners.recordLocalUse('mcp')
  t.mock.timers.tick(10)
  owners.recordLocalUse('data-agent')
  access.close()
  access = new TeamAccess(file)
  owners = new OwnerConnections(access.db,{})
  assert.deepEqual(owners.localActivity().map(row=>[row.client_type,row.last_used_at]),
    [['data-agent',120],['mcp',110]])
})

test('本人和成员在两次模式切换时分别校验访问、刷新与撤销', t => {
  const dir = mkdtempSync(path.join(tmpdir(),'owner-modes-'))
  const access = new TeamAccess(path.join(dir,'auth.db'))
  t.after(()=>{access.close(); rmSync(dir,{recursive:true,force:true})})
  const owners = new OwnerConnections(access.db,{workspaces:()=>[]})
  let team = true
  const oauth = new TeamOAuth(access,{owners,teamEnabled:()=>team})
  const origin = 'https://fixture.invalid'
  const redirect_uri = 'http://127.0.0.1:49800/callback'
  const {client_id} = oauth.register({client_name:'业务客户端',redirect_uris:[redirect_uri]})
  const verifier = randomBytes(32).toString('base64url')
  function issue(owner,kind='mcp') {
    const resource = origin + (kind === 'mcp' ? '/mcp' : '/api/team')
    const flow = oauth.begin({response_type:'code',resource,redirect_uri,client_id,client_type:kind,
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')},origin)
    if (!owner) {
      const envelope = access.issueActivation({actor_id:'test-member',actor_name:'成员',
        client:'成员客户端',client_type:'mcp',grants:[{layer:'personal',permissions:['read_memory']}]},origin)
      oauth.preview(flow,envelope,origin)
    }
    const code = oauth.approve(flow,origin,owner)
    return oauth.exchange({grant_type:'authorization_code',resource,redirect_uri,client_id,code,code_verifier:verifier},origin)
  }
  for (const actor_id of ['instance-owner','administrator']) {
    assert.throws(()=>access.issueActivation({actor_id,actor_name:'成员',client_type:'mcp',client:'成员客户端',
      grants:[{layer:'personal',permissions:['read_memory']}]},origin),/此标识由实例所有者使用/)
  }
  const owner = issue(true)
  const member = issue(false)
  const disabled = issue(false)
  const refresh = token=>oauth.exchange({grant_type:'refresh_token',client_id,refresh_token:token},origin)
  const disabledId = oauth.authenticate(disabled.access_token,origin).id
  access.revoke(disabledId)
  team = false
  assert.equal(oauth.authenticate(member.access_token,origin),null)
  assert.throws(()=>refresh(member.refresh_token))
  assert.throws(()=>issue(false))
  const renewed = refresh(owner.refresh_token)
  const principal = oauth.authenticate(renewed.access_token,origin)
  assert.equal(principal.isAdmin,false)
  assert.equal(principal.actor_id,'instance-owner')
  assert.ok(!principal.grants[0].permissions.includes('inspect'))
  for (const kind of ['api','data-agent']) {
    const grant = issue(true,kind)
    assert.equal(owners.authenticate(grant.access_token).client_type,kind)
    assert.equal(oauth.authenticate(grant.access_token,origin),null)
    assert.equal(access.authenticate(grant.access_token),null)
    assert.ok(owners.revoke(grant.credential_id))
    assert.equal(owners.authenticate(grant.access_token),null)
  }
  team = true
  assert.ok(refresh(member.refresh_token))
  assert.equal(oauth.authenticate(disabled.access_token,origin),null)
  assert.throws(()=>refresh(disabled.refresh_token))
  assert.ok(owners.revoke(principal.id))
  assert.equal(oauth.authenticate(owner.access_token,origin),null)
  assert.throws(()=>refresh(renewed.refresh_token))
})

test('本人跨设备复用目录上下文，成员 HTTP 读写按当前模式即时暂停和恢复',async t=>{
  const dir = mkdtempSync(path.join(tmpdir(),'owner-http-modes-'))
  const root = path.join(dir,'memory')
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root)
  const {workspace_id} = service.management.createWorkspace({name:'模式验收'})
  const {project_id} = service.management.createProject({workspace_id,name:'连接验收',project_type:'product'})
  let mode = 'team'
  const gate = new TeamGateway(root,service,{NEBULA_ADMIN_TOKEN:randomBytes(32).toString('hex')},null,()=>mode)
  const server = http.createServer((req,res)=>gate.handle(req,res,new URL(req.url,'http://localhost')))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve))
    gate.close()
    service.database.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const url = 'http://127.0.0.1:'+server.address().port
  const api = (token,route,input)=>fetch(url+'/api/team/'+route,{method:input?'POST':'GET',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input)})
  const scope = {layer:'project',workspace_id,project_id}
  const binding = {...scope,local_project_id:'23b81294-3422-4c66-9cb9-66aff2503031'}
  const owner = gate.owners.issue('主机一','api')
  const laptop = gate.owners.issue('主机二','data-agent')
  const member = gate.access.issue({actor_id:'test-member',actor_name:'成员',client:'成员工具',
    owner_binding_id:'instance-owner',grants:[{...scope,permissions:['read_memory','write_memory']}]})
  const bind = async token=>{
    const response = await api(token,'bindings',binding)
    assert.equal(response.status,200)
    return (await response.json()).scope.context_id
  }
  const ownerContext = await bind(owner.token)
  assert.equal(await bind(laptop.token),ownerContext)
  const memberContext = await bind(member.token)
  assert.notEqual(memberContext,ownerContext)
  for (mode of ['single','team','single']) {
    assert.equal(await bind(owner.token),ownerContext)
    assert.equal((await api(owner.token,'identity')).status,200)
    assert.equal((await api(owner.token,'grants')).status,403)
    for (const [route,input] of [['identity',undefined],['bindings',binding]]) {
      assert.equal((await api(member.token,route,input)).status,mode==='single'?401:200)
    }
  }
  gate.access.revoke(member.credential.id)
  mode = 'team'
  assert.equal((await api(member.token,'identity')).status,401)
})
