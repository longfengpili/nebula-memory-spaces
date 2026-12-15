import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

async function waitForFixture(check) {
  const until = Date.now() + 5000
  while (!check()) {
    if (Date.now() >= until) throw new Error('Standalone launcher fixture timed out')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

test('records supervisor identity before launching and blocks startup after a receipt write failure', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nebula-launch-receipt-test-'))
  const folder = path.join(root, 'release')
  mkdirSync(path.join(folder, 'bin'), { recursive: true })
  writeFileSync(path.join(folder, 'bin', 'nebula.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "writeFileSync(join(process.env.NEBULA_SPACES_DIR, 'started'), 'ok')",
  ].join('\n'))
  const launcher = fileURLToPath(new URL('../scripts/lib/start-standalone.mjs', import.meta.url))
  const launch = (log, data) => exec(process.execPath, [launcher, folder, log, data, '1'])
  const allowed = path.join(root, 'allowed')
  const denied = path.join(root, 'denied')
  mkdirSync(allowed)
  mkdirSync(denied)
  const log = path.join(root, 'serve-' + 'a'.repeat(32))
  const blockedLog = path.join(root, 'serve-' + 'b'.repeat(32))

  await launch(log, allowed)
  await waitForFixture(()=>existsSync(log + '.pid'))
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(existsSync(path.join(allowed, 'started')), false)
  writeFileSync(log + '.start', readFileSync(log + '.pid', 'utf8'))
  await waitForFixture(()=>existsSync(path.join(allowed, 'started')))
  writeFileSync(blockedLog + '.pid.tmp', 'occupied')
  await launch(blockedLog, denied)
  await waitForFixture(()=>readFileSync(blockedLog + '.err.log', 'utf8').includes('EEXIST'))
  assert.equal(existsSync(path.join(denied, 'started')), false)
})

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
  git(repository, 'switch', '-qc', 'unpublished')
  const unpublished = fixture(repository, '1.1.0', true)
  git(repository, 'switch', '-q', 'main')
  const testScript = path.join(root, 'deploy.sh')
  const testLib = path.join(root, 'lib')
  mkdirSync(testLib)
  copyFileSync(script, testScript)
  const loseReceipt = path.join(root, 'lose-restore-receipt')
  const launcher = readFileSync(new URL('../scripts/lib/start-standalone.mjs', import.meta.url), 'utf8')
  const launchEntry = 'function launch(folder, log, dataDir, port) {'
  assert.ok(launcher.includes(launchEntry))
  writeFileSync(path.join(testLib, 'start-standalone.mjs'), launcher.replace(launchEntry, [
    launchEntry,
    "  const flag = " + JSON.stringify(loseReceipt),
    "  if (basename(folder) === " + JSON.stringify(first) + " && existsSync(flag) && !existsSync(flag + '.used')) {",
    "    writeFileSync(flag + '.used', 'ok')",
    "    return",
    "  }",
  ].join('\n')))

  const listener = await listen()
  const port = listener.address().port
  const profile = path.join(root, '部署 配置.json')
  writeFileSync(profile, JSON.stringify({ repository, releaseDir, dataDir, port, startupTimeoutSeconds: 5 }))
  const run = async (verb, commit) => {
    const args = [testScript, profile, verb]
    if (commit) args.push(commit)
    return (await exec(bash, args, { windowsHide: true, timeout: 45_000 })).stdout.trim()
  }
  t.after(() => {
    listener.close()
    try {
      const state = JSON.parse(readFileSync(path.join(releaseDir, 'state.json'), 'utf8').replace(/^\uFEFF/, ''))
      for (const record of [state.active, state.pending]) {
        if (record?.pid) process.kill(record.pid)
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
  mkdirSync(releaseDir, { recursive: true })
  writeFileSync(path.join(releaseDir, 'state.json'), JSON.stringify({
    port, dataDir, active: null, pending: { commit: first, version: '1.0.0' }, previous: null,
  }))
  await assert.rejects(run('current'), /未完成的发布/)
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

  const statePath = path.join(releaseDir, 'state.json')
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const last = readState()
  const saveInterruptedRestore = (active, pending, previous = last.previous) =>
    writeFileSync(statePath, JSON.stringify({ ...last, active, pending, previous }))

  // Simulate a parent exit after the restored process passed its startup handshake.
  saveInterruptedRestore(last.active, last.active)
  await assert.rejects(run('rollback', bad), /回滚目标/)
  assert.deepEqual(readState().pending, last.active)
  await assert.rejects(run('deploy', 'f'.repeat(40)), /Git 命令失败|目标提交/)
  assert.deepEqual(readState().pending, last.active)
  await assert.rejects(run('deploy', unpublished), /目标提交不在配置的发布分支/)
  assert.deepEqual(readState().pending, last.active)
  await run('rollback', first)
  assert.equal(readState().active.pid, last.active.pid)
  assert.equal(readState().previous, next)
  assert.equal(readState().pending, null)
  await run('health', first)

  // The previous script could overwrite the active record before a launch receipt arrived.
  const restored = readState()
  process.kill(restored.active.pid)
  saveInterruptedRestore(null, { commit: first, version: '1.0.0' })
  await run('rollback', first)
  assert.equal(await run('current'), first)
  assert.equal(readState().previous, next)
  await run('health', first)

  // A first release has no prior version. The interrupted restoration is still registered as pending.
  const runningRecovery = readState().active
  const { restoring: _, ...healthy } = runningRecovery
  saveInterruptedRestore(null, healthy, null)
  await run('rollback', first)
  assert.equal(readState().active.pid, healthy.pid)
  assert.equal(readState().previous, null)
  assert.equal(readState().pending, null)
  await run('health', first)

  // Switching away from a healthy legacy recovery must retain its version for a later rollback.
  saveInterruptedRestore(null, healthy)
  await run('rollback', next)
  assert.equal(readState().active.commit, next)
  assert.equal(readState().previous, first)
  await run('rollback', first)

  // A failed switch must be able to restore that same legacy recovery.
  saveInterruptedRestore(null, readState().active)
  await assert.rejects(run('deploy', bad), /已恢复上一版本/)
  assert.equal(readState().previous, next)
  await run('health', first)

  // A deployment of the same healthy recovery must reuse the running process.
  const running = readState().active
  saveInterruptedRestore(null, running, null)
  await run('deploy', first)
  assert.equal(readState().active.pid, running.pid)
  assert.equal(readState().pending, null)

  // An interrupted first restoration can have no PID or prior record.
  process.kill(running.pid)
  saveInterruptedRestore(null, { commit: first, version: '1.0.0', restoring: true }, null)
  await assert.rejects(run('deploy', bad), /已恢复上一版本/)
  await run('health', first)
  saveInterruptedRestore(readState().active, null)

  writeFileSync(loseReceipt, 'ok')
  await assert.rejects(run('deploy', bad), /自动回滚失败.*无法获得星域启动回执/)
  assert.equal(readState().active.commit, first)
  assert.equal(readState().pending.commit, first)
  assert.equal(readState().previous, next)
  await run('rollback', first)
  assert.equal(await run('current'), first)
  await run('health', first)

  // A fresh first deployment had not started. A different failed release must not launch it as a fallback.
  process.kill(readState().active.pid)
  const initial = { commit: first, version: '1.0.0', restoring: false }
  const starts = readFileSync(path.join(dataDir, 'starts.txt'), 'utf8')
  saveInterruptedRestore(null, initial, null)
  await assert.rejects(run('deploy', bad), error =>
    /就绪检查/.test(error.stderr) && !/已恢复上一版本/.test(error.stderr))
  assert.equal(readFileSync(path.join(dataDir, 'starts.txt'), 'utf8'), starts + '1.0.2\n')
  assert.equal(readState().active, null)
  assert.equal(readState().previous, null)

  saveInterruptedRestore(null, initial, null)
  await run('deploy', next)
  assert.equal(readState().active.commit, next)
  assert.equal(readState().previous, null)
  await run('health', next)

  // Older pending records can be ambiguous. Preserve them until the requested target is confirmed.
  process.kill(readState().active.pid)
  const ambiguousFailure = { commit: bad, version: '1.0.2' }
  saveInterruptedRestore(null, ambiguousFailure, null)
  const beforeRetry = readFileSync(path.join(dataDir, 'starts.txt'), 'utf8')
  await assert.rejects(run('rollback', bad), error =>
    /就绪检查/.test(error.stderr) && !/自动回滚失败|已恢复上一版本/.test(error.stderr))
  assert.equal(readFileSync(path.join(dataDir, 'starts.txt'), 'utf8'), beforeRetry + '1.0.2\n')
  assert.equal(readState().active, null)
  assert.deepEqual(readState().pending, ambiguousFailure)
  await assert.rejects(run('deploy', next), /先恢复待处理版本/)
  assert.deepEqual(readState().pending, ambiguousFailure)

  const ambiguous = { commit: first, version: '1.0.0' }
  saveInterruptedRestore(null, ambiguous, null)
  await run('rollback', first)
  await run('health', first)
})
