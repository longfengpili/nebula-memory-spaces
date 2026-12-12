import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

test('用户目录默认、旧数据迁移提示与显式覆盖', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-data-root-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home')
  const lib = path.join(root, 'repo', 'lib')
  const previous = path.join(root, 'repo', '.nebula-memory-data')
  const target = path.join(home, '.nebula-memory-data')
  fs.mkdirSync(path.join(lib, 'backup'), { recursive:true })
  fs.mkdirSync(home)
  const module = path.join(lib, 'storage-paths.mjs')
  fs.copyFileSync(new URL('../lib/storage-paths.mjs', import.meta.url), module)
  fs.copyFileSync(new URL('../lib/backup/restore-journal.mjs', import.meta.url), path.join(lib,'backup','restore-journal.mjs'))

  const values = [
    target, path.join(target, 'ordinary', 'personal-profile'), path.join(target, 'ordinary', 'mcp')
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
    previous, path.join(previous, 'ordinary', 'personal-profile'), path.join(previous, 'ordinary', 'mcp')
  ])

  fs.mkdirSync(path.join(target, 'business-memory'))
  fs.writeFileSync(path.join(target, 'business-memory', 'studio.json'), '{}')
  assert.deepEqual(JSON.parse(check().stdout), values)
})


test('网页默认库迁到个人画像后保留正文、关系引用和单一目录入口', async t => {
  const { NebulaMemory } = await import('../memory/index.mjs')
  const { OrdinaryDiagram, ordinaryNodePrefix } = await import('../lib/presentation/ordinary-diagram.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-profile-migrate-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const source = path.join(root, 'ordinary', 'default')
  const target = path.join(root, 'ordinary', 'personal-profile')
  const script = new URL('../scripts/migrate-personal-profile.mjs', import.meta.url)
  const run = () => spawnSync(process.execPath, [fileURLToPath(script)],
    { env:{ ...process.env, NEBULA_SPACES_DIR:root }, encoding:'utf8' })
  const store = new NebulaMemory({ dir:source })
  await store.init()
  const { id } = await store.remember({ kind:'profile', text:'这条画像迁移后保留旧记忆编号。' })
  await store.close()
  const oldLedger = fs.readFileSync(path.join(source, 'nodes.jsonl'))
  const first = run()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(fs.readFileSync(path.join(target, 'nodes.jsonl')), oldLedger)
  assert.deepEqual(fs.readFileSync(path.join(source, 'nodes.jsonl')), oldLedger)
  assert.equal(run().status, 0)
  assert.equal(ordinaryNodePrefix(target, root), ordinaryNodePrefix(source, root))
  const diagram = new OrdinaryDiagram(root)
  const config = { dataDir:target, includePrimary:true, mcpDirs:[source], workspaces:[] }
  assert.deepEqual([...diagram.roots(config).keys()], [target])
  assert.deepEqual(diagram.read(config).nodes.map(node => node.id), [ordinaryNodePrefix(source, root) + id])
  assert.equal(diagram.read(config).nodes[0].workspaceName, '个人画像')
})
