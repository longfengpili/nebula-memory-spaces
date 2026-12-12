import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { MemoryDatabase } from '../../lib/memory-database.mjs'
import { ProjectMemory } from '../../lib/project-memory.mjs'

const root = process.env.NEBULA_SPACES_DIR
if (!fs.existsSync(root + '/nebula.sqlite3')) {
  MemoryDatabase.prepare(root).close()
  const service = new ProjectMemory(root, {deviceFile: root + '/device.json'})
  const { workspace_id } = service.management.createWorkspace({name: 'Phase 2 test workspace'})
  const { project_id } = service.management.createProject({workspace_id, name: 'Phase 2 allowed project', project_type: 'product'})
  const other = service.management.createProject({workspace_id, name: 'Phase 2 restricted project', project_type: 'product'})
  const meta = service.native.load(workspace_id)
  meta.policies[project_id] = { enabled: true, authorization_ref: 'Synthetic Docker acceptance fixture' }
  service.native.save(workspace_id, meta)
  service.database.close()
  fs.writeFileSync('/fixture/scope.json', JSON.stringify({workspace_id, project_id, other_project_id: other.project_id}))
}
const adminFile = '/fixture/private/test-admin'
if (!fs.existsSync(adminFile)) fs.writeFileSync(adminFile, randomBytes(32).toString('hex'), {flag:'wx', mode:0o600})
const secret = fs.readFileSync(adminFile, 'utf8')
fs.writeFileSync('/run/phase2-admin', secret, {mode: 0o600})
const child = spawn(process.execPath, ['bin/nebula.mjs','serve'], {stdio: 'inherit', env: {...process.env, NEBULA_ADMIN_TOKEN: secret}})
const tls = {key: fs.readFileSync('/fixture/private/server.key'), cert: fs.readFileSync('/fixture/private/server.pem')}
const gateway = https.createServer(tls, (req, res) => {
  const upstream = http.request({hostname:'127.0.0.1', port:8898, path:req.url, method:req.method, headers:{...req.headers,'x-forwarded-proto':'https'}}, reply => {
    res.writeHead(reply.statusCode, reply.headers)
    reply.pipe(res)
  })
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
  req.pipe(upstream)
})
gateway.listen(9443, '0.0.0.0')
process.on('SIGTERM', () => { gateway.close(); child.kill('SIGTERM') })
child.on('exit', code => { gateway.close(); process.exit(code ?? 0) })
