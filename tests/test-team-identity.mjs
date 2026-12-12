import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { TeamGateway } from '../lib/team/team-access-gateway.mjs'

test('成员身份只展示当前凭据的范围，修改或撤销后立即生效', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-identity-'))
  const admin = randomBytes(32).toString('hex')
  const service = {
    workspace(id) {
      assert.equal(id, 'alpha')
      return {name:'甲空间', data_agent_root:'private-path'}
    },
    native:{metadata:() => ({projects:{one:{name:'甲项目'}, other:{name:'其他项目'}}})}
  }
  const gate = new TeamGateway(path.join(dir, 'memory'), service, {NEBULA_ADMIN_TOKEN:admin})
  const server = http.createServer((req, res) => gate.handle(req, res, new URL(req.url, 'http://localhost')))
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    gate.close()
    fs.rmSync(dir, {recursive:true, force:true})
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/api/team/identity?actor_id=other&project_id=other'
  const request = token => fetch(url, {headers:token ? {authorization:'Bearer ' + token} : {}})
  const grants = [
    {layer:'personal', permissions:['read_profile']},
    {layer:'workspace', workspace_id:'alpha', permissions:['write_memory']},
    {layer:'project', workspace_id:'alpha', project_id:'one', permissions:['inspect']},
    {layer:'project', workspace_id:'alpha', project_id:'absent', permissions:['read_memory']}
  ]
  const identity = {actor_id:'sam', actor_name:'Sam', client:'桌面'}
  const origin = new URL(url).origin
  const file = gate.access.issueActivation({...identity, client_type:'data-agent', grants}, origin)
  const {credential_id} = gate.access.preview(file, origin)
  const {token} = gate.access.activate(file, origin)
  const response = await request(token)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {...identity, credential_id, client_type:'data-agent',
    grants:[grants[0], {...grants[1], workspace_name:'甲空间'}, {...grants[2], workspace_name:'甲空间', project_name:'甲项目'},
      {...grants[3], workspace_name:'甲空间'}]})
  gate.access.update(credential_id, [grants[0]])
  assert.deepEqual((await (await request(token)).json()).grants, [grants[0]])
  gate.access.revoke(credential_id)
  assert.equal((await request(token)).status, 401)
  assert.equal((await request()).status, 401)
  assert.equal((await request(admin)).status, 401)
  const old = gate.access.issue({...identity, grants:[grants[0]]})
  assert.equal((await (await request(old.token)).json()).client_type, null)
})
