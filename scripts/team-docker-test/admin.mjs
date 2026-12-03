import assert from 'node:assert/strict'
import fs from 'node:fs'
const origin = process.env.NEBULA_TEAM_ORIGIN
const api = origin + '/api/team'
const token = fs.readFileSync('/run/phase2-admin', 'utf8')
const login = await fetch(api + '/login', {method:'POST', headers:{origin, 'content-type':'application/json'}, body:JSON.stringify({token})})
assert.equal(login.status, 200)
const headers = {origin, cookie:login.headers.get('set-cookie').split(';')[0], 'content-type':'application/json'}
const {workspace_id, project_id} = JSON.parse(fs.readFileSync('/fixture/scope.json'))
const grants = permissions => [{layer:'project', workspace_id, project_id, permissions}]
const readers = ['read_memory','read_profile']
const getList = async () => (await (await fetch(api + '/grants', {headers})).json()).items
const action = process.argv[2]
if (action === 'issue') {
  assert.equal((await getList()).length, 0)
  for (const [id, client_type, permissions] of [
    ['a', 'data-agent', [...readers,'write_memory','write_profile','read_source','read_receipt']],
    ['b', 'mcp', readers], ['pending', 'api', readers]
  ]) {
    const body = {actor_id:id, actor_name:id, client:client_type, client_type, grants:grants(permissions), valid_minutes:1440}
    const res = await fetch(api + '/grants', {method:'POST', headers, body:JSON.stringify(body)})
    assert.equal(res.status, 201)
    const folder = id === 'pending' ? 'private' : 'client-' + id
    fs.writeFileSync('/fixture/' + folder + '/access.nebula', await res.text(), {flag:'wx', mode:0o600})
  }
} else if (action === 'issue-oauth' || action === 'revoke-oauth') {
  const actor = 'remote-' + process.argv[3]
  assert.match(actor, /^remote-[a-f0-9-]{36}$/)
  if (action === 'issue-oauth') {
    const body = {actor_id:actor,actor_name:'Remote MCP Docker',client:'Docker OAuth',client_type:'mcp',grants:grants(readers)}
    const issued = await fetch(api + '/grants', {method:'POST',headers,body:JSON.stringify(body)})
    assert.equal(issued.status,201)
    fs.writeFileSync('/fixture/client-b/' + actor + '.nebula',await issued.text(),{flag:'wx',mode:0o600})
  } else {
    const record = (await getList()).find(row=>row.actor_id===actor)
    assert.equal(record?.status,'active')
    assert.equal((await fetch(api + '/grants/' + record.id,{method:'DELETE',headers})).status,200)
  }
} else if (['narrow-b','restore-b','revoke-a'].includes(action)) {
  const actor = action === 'revoke-a' ? 'a' : 'b'
  const record = (await getList()).find(row => row.actor_id === actor)
  assert.ok(record)
  const req = actor === 'a' ? {method:'DELETE'} : {method:'PATCH', body:JSON.stringify({grants:action === 'narrow-b' ? [{layer:'personal',permissions:['read_profile']}] : grants(readers)})}
  assert.equal((await fetch(api + '/grants/' + record.id, {headers, ...req})).status, 200)
} else if (action === 'verify-restored') {
  const items = await getList()
  for (const [actor, status] of [['a','revoked'],['b','active'],['pending','pending']]) {
    assert.equal(items.find(item => item.actor_id === actor)?.status, status)
  }
  const body = fs.readFileSync('/fixture/private/access.nebula','utf8')
  for (const status of [200,401]) assert.equal((await fetch(api + '/activate', {headers,method:'POST',body})).status,status)
} else throw Error('Unknown admin operation')
console.log(action, 'OK')
