import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

test('用户目录默认、旧数据迁移提示与显式覆盖', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-data-root-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home')
  const lib = path.join(root, 'repo', 'lib')
  const previous = path.join(root, 'repo', '.nebula-memory-data')
  const target = path.join(home, '.nebula-memory-data')
  fs.mkdirSync(lib, { recursive:true })
  fs.mkdirSync(home)
  const module = path.join(lib, 'storage-paths.mjs')
  fs.copyFileSync(new URL('../lib/storage-paths.mjs', import.meta.url), module)

  const values = [
    target, path.join(target, 'ordinary', 'default'), path.join(target, 'ordinary', 'mcp')
  ]
  const check = (override = '') => spawnSync(process.execPath, ['--input-type=module', '-e',
    'import * as p from ' + JSON.stringify(pathToFileURL(module).href) +
    '; console.log(JSON.stringify([p.memoryDataRoot(), p.webMemoryDirectory(), p.mcpMemoryDirectory()]))'],
  { env:{ ...process.env, HOME:home, USERPROFILE:home, NEBULA_SPACES_DIR:override,
    MEMORY_NEBULA_DATA_DIR:'', NEBULA_DATA_DIR:'' }, encoding:'utf8' })

  const fresh = check()
  assert.equal(fresh.status, 0, fresh.stderr)
  assert.deepEqual(JSON.parse(fresh.stdout), values)
  fs.mkdirSync(previous)
  fs.writeFileSync(path.join(previous, '.gitattributes'), '* -text\n')
  assert.deepEqual(JSON.parse(check().stdout), values)

  fs.mkdirSync(path.join(previous, 'business-memory'))
  fs.writeFileSync(path.join(previous, 'business-memory', 'studio.json'), '{}')
  fs.mkdirSync(target)
  const blocked = check()
  assert.equal(blocked.status, 1)
  assert.match(blocked.stderr, /迁移/)
  assert.ok(blocked.stderr.includes(previous) && blocked.stderr.includes(target))
  assert.deepEqual(JSON.parse(check(previous).stdout), [
    previous, path.join(previous, 'ordinary', 'default'), path.join(previous, 'ordinary', 'mcp')
  ])

  fs.mkdirSync(path.join(target, 'business-memory'))
  fs.writeFileSync(path.join(target, 'business-memory', 'studio.json'), '{}')
  assert.deepEqual(JSON.parse(check().stdout), values)
})
