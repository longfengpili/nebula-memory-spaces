import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('程序化导入根入口保留原有导出且不启动监管进程', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-import-'))
  t.after(() => fs.rmSync(root, {recursive:true,force:true}))
  const dataDir = path.join(root,'spaces')
  const entry = new URL('../lib/runtime/index.mjs',import.meta.url).href
  const script = 'import {start, MemoryNebulaServer, VERSION, loadConfig} from ' + JSON.stringify(entry) +
    '; console.log(JSON.stringify([typeof start,typeof MemoryNebulaServer,typeof VERSION,typeof loadConfig]))'
  const result = spawnSync(process.execPath,['--input-type=module','-e',script],{
    encoding:'utf8',timeout:6000,
    env:{...process.env,NEBULA_SPACES_DIR:dataDir,MEMORY_NEBULA_PORT:'0',MEMORY_NEBULA_DISABLE_HINDSIGHT:'1'}
  })
  assert.equal(result.status,0,result.error?.message || result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),['function','function','string','function'])
  assert.equal(fs.existsSync(dataDir+'.mode'),false)
})

test('服务仅复用健康实例，占用时拒绝启动，停止后可在原端口重新启动', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-lifecycle-'))
  t.after(async () => {
    const {activateSqliteProjectMemory} = await import('../lib/project-memory-http.mjs')
    activateSqliteProjectMemory().database.close()
    fs.rmSync(root, { recursive:true, force:true })
  })
  const environment = { ...process.env, NEBULA_SPACES_DIR:path.join(root,'spaces') }
  delete environment.MEMORY_NEBULA_PORT
  delete environment.MEMORY_NEBULA_DATA_DIR
  t.mock.property(process, 'env', environment)
  t.mock.method(os, 'homedir', () => root)
  const { start } = await import('../lib/runtime/index.mjs')
  const occupied = http.createServer((req,res) => { res.writeHead(404); res.end() })
  occupied.listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  t.after(() => occupied.close())
  const port = occupied.address().port
  const cfg = { port, dataDir:path.join(root,'local'), disableHindsight:true }
  await assert.rejects(start(cfg), /refusing to start a second instance/)
  await new Promise(resolve => occupied.close(resolve))
  for (let attempt = 0; attempt < 2; attempt++) {
    const service = await start(cfg)
    try {
      assert.equal(service.port, port)
      assert.equal(service.ready, true)
      const reused = await start(cfg)
      assert.equal(reused.reused, true)
      reused.stop()
      const response = await fetch('http://127.0.0.1:' + port + '/healthz')
      assert.equal((await response.json()).service, 'dsh-nebula-memory')
      const base = 'http://127.0.0.1:' + port
      const panel = await fetch(base + '/memory-settings', {redirect:'manual'})
      assert.equal(panel.status,200)
      assert.equal((await fetch(base + '/memory-settings', {headers:{via:'proxy'}})).status,403)
      assert.equal((await fetch(base + '/memory-settings', {headers:{authorization:'Bearer invalid'}})).status,401)
    } finally {
      const closed = once(service.server, 'close')
      await service.stop()
      await closed
    }
  }
})
