// 可选的跨仓库验收。使用临时实例、独立客户端目录及 Windows 当前用户的凭据库。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {createInterface} from 'node:readline'
import {TeamGateway} from '../lib/team/team-access-gateway.mjs'
import {loginOwnerApi,resolveTeamClient} from '../lib/team-client.mjs'

const libraries = process.env.NEBULA_ACCEPT_PLAYWRIGHT
const client = process.env.NEBULA_ACCEPT_DATA_AGENT
test('浏览器本人登录、系统凭据保存、业务授权与网页撤销', {
  skip: !libraries || !client || process.platform !== 'win32', timeout:90000
},async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'owner-browser-'))
  const password = randomBytes(32).toString('hex')
  const gateway = new TeamGateway(path.join(root,'memory'),{workspaces:()=>[]},{NEBULA_ADMIN_TOKEN:password},null,()=>'single')
  const server = http.createServer(async (req,res)=>{
    try {
      if (!await gateway.handle(req,res,new URL(req.url,'http://localhost'))) {
        res.writeHead(404).end()
      }
    } catch {res.writeHead(500).end()}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    gateway.close()
    await new Promise(resolve=>server.close(resolve))
    fs.rmSync(root,{recursive:true,force:true})
  })
  const origin = 'http://127.0.0.1:'+server.address().port
  const browser = await createRequire(import.meta.url)(libraries).chromium.launch({channel:'msedge'})
  t.after(()=>browser.close())
  const page = await browser.newPage()
  for (const kind of ['data-agent','api']) {
    const script = `
import sys, pathlib, ctypes, json
sys.path.insert(0, sys.argv[1])
import nebula_team, nebula_memory, owner_login, team_vault
folder, origin, kind = pathlib.Path(sys.argv[2]), sys.argv[3], sys.argv[4]
nebula_team.connection_file = lambda: folder / 'data-agent.json'
owner_login.webbrowser.open = lambda url: print(url, flush=True) or True
result = owner_login.login(origin, kind, fetch=nebula_memory._get_json)
config, address, reference = nebula_team._read_connection(folder / (kind+'.json'))
try:
    token = team_vault.read_token(reference)
    assert len(token) == 43 and token not in json.dumps(config)
    assert result['actor_id'] == 'instance-owner' and result['client_type'] == kind
    assert nebula_team._verified_identity(nebula_memory._get_json, config, address, token) == result
    try:
        nebula_memory._get_json(origin+'/api/team/grants',headers={'Authorization':'Bearer '+token})
        raise AssertionError('tool credential accessed grants')
    except ValueError:
        pass
finally:
    assert ctypes.WinDLL('Advapi32').CredDeleteW(reference,1,0)
print(result['credential_id'])
`
    const proc = spawn('python',['-X','utf8','-c',script,path.join(client,'tools'),root,origin,kind],
      {stdio:['ignore','pipe','inherit'],windowsHide:true})
    const done = once(proc,'close')
    const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]()
    try {
      const login = await lines.next()
      assert.equal(new URL(login.value).origin,origin)
      await page.goto(login.value)
      assert.equal(await page.locator('#member').isVisible(),false)
      if (await page.locator('#password').isVisible()) await page.locator('#password').fill(password)
      await page.locator('#ownerForm button').click()
      await page.getByText('授权已返回客户端，可关闭本页。').waitFor()
      const identity = (await lines.next()).value
      assert.equal((await done)[0],0)
      assert.ok(gateway.owners.principal(identity,kind))
      await page.goto(origin+'/owner-connections')
      const row = page.locator('li').filter({hasText:kind})
      page.once('dialog',dialog=>dialog.accept())
      await row.getByRole('button',{name:'撤销'}).click()
      await row.getByText(/已撤销/).waitFor()
      assert.equal(gateway.owners.principal(identity,kind),null)
    } finally {proc.kill()}
  }
  const pending = Promise.withResolvers()
  const installed = loginOwnerApi(origin,{home:root,env:{},showUrl:pending.resolve})
  await page.goto(await pending.promise)
  await page.locator('#ownerForm button').click()
  await page.getByText('授权已返回客户端，可关闭本页。').waitFor()
  const identity = await installed
  const file = path.join(root,'.nebula-memory','connections','api.json')
  const config = JSON.parse(fs.readFileSync(file,'utf8'))
  try {
    const actual = await resolveTeamClient('api',{home:root,env:{}})
    assert.equal(actual.url,origin)
    assert.equal(gateway.owners.authenticate(actual.token).id,identity.credential_id)
    assert.ok(!fs.readFileSync(file,'utf8').includes(actual.token))
    await assert.rejects(loginOwnerApi(origin,{home:root,env:{}}),/--replace/)
    assert.ok(gateway.owners.revoke(identity.credential_id))
    assert.equal(gateway.owners.authenticate(actual.token),null)
  } finally {
    const cleanup = spawn('python',['-c',"import ctypes,sys; assert ctypes.WinDLL('Advapi32').CredDeleteW(sys.argv[1],1,0)",config.credential_ref],{windowsHide:true})
    assert.equal((await once(cleanup,'close'))[0],0)
  }
})
