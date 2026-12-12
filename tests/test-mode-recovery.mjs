import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

test('候选业务库打不开时，独立启动器恢复云初始化并继续保护业务入口', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nebula-mode-recovery-'))

  const data = path.join(root, 'spaces')
  await fs.mkdir(data)
  await fs.writeFile(path.join(data, 'nebula.sqlite3'), 'synthetic invalid database')
  const reservation = net.createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  const origin = 'https://mode-test.example'
  const env = {...process.env, NEBULA_TEAM_ORIGIN:origin,
    NEBULA_SPACES_DIR:data, MEMORY_NEBULA_PORT:String(port), MEMORY_NEBULA_DISABLE_HINDSIGHT:'1'}
  delete env.NEBULA_TEAM_MODE
  delete env.NEBULA_SETUP_CODE_FILE
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/nebula.mjs', import.meta.url)),'serve'],
    {env, windowsHide:true, stdio:'ignore'})
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill()
    await closed
    await fs.rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:150})
  })

  // 模拟已经终止 TLS 的本机代理，使用与实际浏览器相同的公开来源。
  function request(route, data) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname:'127.0.0.1', port, path:route, method:data ? 'POST' : 'GET',
        headers:{host:'mode-test.example', origin, 'x-forwarded-proto':'https', 'content-type':'application/json'}},
      res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          try { resolve({status:res.statusCode, value:JSON.parse(Buffer.concat(chunks).toString())}) }
          catch (error) { reject(error) }
        })
      })
      req.setTimeout(1500, () => req.destroy(new Error('请求超时')))
      req.on('error', reject)
      req.end(data && JSON.stringify(data))
    })
  }
  async function waitForSetup() {
    const end = Date.now() + 20_000
    while (Date.now() < end && child.exitCode === null) {
      const result = await request('/api/mode/status').catch(() => null)
      if (result?.value.mode === 'setup' && !result.value.pending) return
      await wait(100)
    }
    assert.fail('未恢复受保护的初始化页面')
  }

  await waitForSetup()
  const setupCode = (await fs.readFile(path.join(data, 'init-code'), 'utf8')).trim()
  const staged = await request('/api/mode/stage', {mode:'team', origin, setupCode,
    adminToken:randomBytes(32).toString('hex')})
  assert.equal(staged.status, 202)
  await waitForSetup()
  assert.equal((await request('/api/team/grants')).status, 403)
  assert.equal(await fs.readFile(path.join(data, 'nebula.sqlite3'), 'utf8'), 'synthetic invalid database')
})
