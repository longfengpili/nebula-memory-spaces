import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/deploy.sh', import.meta.url))
const bash = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'bash.exe')
const windowsOnly = { skip: process.platform !== 'win32', timeout: 180_000 }

function git(repository, ...args) {
  return execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim()
}

function fixture(repository, version, ready) {
  writeFileSync(path.join(repository, 'package.json'), JSON.stringify({ version }))
  writeFileSync(path.join(repository, 'bin', 'nebula.mjs'), [
    "import { createServer } from 'node:http'",
    "import { mkdirSync, appendFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "mkdirSync(process.env.NEBULA_SPACES_DIR, { recursive: true })",
    "appendFileSync(join(process.env.NEBULA_SPACES_DIR, 'starts.txt'), " + JSON.stringify(version + '\n') + ")",
    "createServer((_, res) => res.end(" + JSON.stringify(JSON.stringify({
      service: 'dsh-nebula-memory', version, ok: true, ready,
    })) + ")).listen(Number(process.env.MEMORY_NEBULA_PORT), '127.0.0.1')",
  ].join('\n'))
  git(repository, 'add', 'package.json', 'bin/nebula.mjs', '文档/快速上手.md')
  git(repository, '-c', 'user.name=Release test', '-c', 'user.email=release@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', version)
  return git(repository, 'rev-parse', 'HEAD')
}

async function listen() {
  const listener = net.createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  return listener
}

test('switches and rolls back standalone releases without replacing persistent data', windowsOnly, async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nebula-release-test-'))
  const repository = path.join(root, 'source')
  const dataDir = path.join(root, 'memory')
  const releaseDir = path.join(root, 'releases')
  mkdirSync(path.join(repository, 'bin'), { recursive: true })
  mkdirSync(path.join(repository, '文档'))
  writeFileSync(path.join(repository, '文档', '快速上手.md'), 'Unicode 路径\n')
  git(repository, 'init', '-q', '-b', 'main')
  git(repository, 'config', 'core.autocrlf', 'false')
  const first = fixture(repository, '1.0.0', true)
  const next = fixture(repository, '1.0.1', true)
  const bad = fixture(repository, '1.0.2', false)
  const listener = await listen()
  const port = listener.address().port
  const profile = path.join(root, '部署 配置.json')
  writeFileSync(profile, JSON.stringify({ repository, releaseDir, dataDir, port, startupTimeoutSeconds: 5 }))
  const run = async (verb, commit) => {
    const args = [script, profile, verb]
    if (commit) args.push(commit)
    return (await exec(bash, args, { windowsHide: true, timeout: 45_000 })).stdout.trim()
  }
  t.after(() => {
    listener.close()
    try {
      const state = JSON.parse(readFileSync(path.join(releaseDir, 'state.json'), 'utf8').replace(/^\uFEFF/, ''))
      for (const record of [state.active, state.pending]) {
        if (record) process.kill(record.pid)
      }
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error
    }
  })

  await assert.rejects(run('current', first), error =>
    error.code === 1 && error.stdout === '' && error.stderr.includes('current'))
  await assert.rejects(run('deploy', first), error =>
    error.code === 1 && error.stdout === '' && /端口.*占用/.test(error.stderr))
  await new Promise(resolve => listener.close(resolve))
  assert.equal(await run('deploy', first), '')
  assert.equal(await run('current'), first)
  assert.equal(await run('health', first), '')
  assert.equal(readFileSync(path.join(releaseDir, first, '文档', '快速上手.md'), 'utf8'), 'Unicode 路径\n')
  await run('deploy', first)
  await run('deploy', next)
  assert.equal(await run('current'), next)
  await assert.rejects(run('health', first), /版本/)
  await assert.rejects(run('deploy', bad), /已恢复上一版本/)
  assert.equal(await run('current'), next)
  await run('health', next)
  await run('rollback', first)
  assert.equal(await run('current'), first)
  await run('health', first)
  assert.equal(readFileSync(path.join(dataDir, 'starts.txt'), 'utf8'), '1.0.0\n1.0.1\n1.0.2\n1.0.1\n1.0.0\n')
})
