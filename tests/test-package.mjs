import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('离线交付包含插件、服务和 MCP 入口，排除测试与评测', async () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const windows = process.platform === 'win32'
  const command = windows ? 'cmd.exe' : 'npm'
  const args = windows ? ['/d', '/c', 'npm.cmd pack --dry-run --ignore-scripts --json'] :
    ['pack', '--dry-run', '--ignore-scripts', '--json']
  const [pkg] = JSON.parse(execFileSync(command, args, {cwd, encoding:'utf8'}))
  const files = new Set(pkg.files.map(file => file.path))
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(manifest.bin, {'nebula':'./bin/nebula.mjs'})
  assert.equal(manifest.main, './lib/plugin/host.mjs')
  for (const entry of ['client','server','team-client','project-memory']) {
    await assert.rejects(import(`dsh-nebula-memory/${entry}`), {code:'ERR_PACKAGE_PATH_NOT_EXPORTED'})
  }
  assert.deepEqual(manifest.exports, {
    '.':'./lib/plugin/host.mjs', './client':{node:null,default:'./lib/plugin/client.js'}, './runtime':'./lib/runtime/index.mjs',
    './projects':'./lib/project-memory.mjs', './team':'./lib/team-client.mjs', './package.json':'./package.json',
  })
  for (const path of ['index.js','client.js','server.js','mcp-server.mjs','scripts/project-memory.mjs']) {
    assert.ok(!files.has(path), path)
  }
  for (const path of ['bin/nebula.mjs', 'lib/plugin/client.js', 'lib/runtime/index.mjs', 'lib/projects/project-cli.mjs', 'panel.html', 'cordis.patch.yml',
    'lib/runtime/server.mjs', 'lib/runtime/server-cli.mjs', 'lib/mcp/stdio.mjs', 'lib/plugin/host.mjs', 'web/team-mode.html',
    'web/team-login.html', 'web/team-access.html', 'lib/team/team-operations.mjs', 'lib/team-client.mjs', 'lib/team-windows-vault.ps1', 'docs/团队接入.md', 'lib/project-memory.mjs', 'scripts/migrate-memory-sqlite.mjs',
    'scripts/team-connect.mjs', 'web/home/render.mjs', 'web/home/galaxy.js', 'web/home/home.css',
    'web/overview/memory-overview.html', 'web/settings/memory-settings.html',
    'web/shared/memory-detail.js', 'web/vendor/katex/katex.min.js',
    'web/reviews/memory-reviews.js', 'web/profiles/profile-management.js',
    'docs/MCP.md', 'install.ps1', 'uninstall.ps1']) assert.ok(files.has(path), path)
  assert.deepEqual([...files].filter(path => /^(tests|evals)\/|^scripts\/(test-|bench)/.test(path)), [])
})

test('统一 CLI 提供服务、MCP 和项目操作入口，并拒绝未知命令', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const cli = ['bin/nebula.mjs']
  const help = execFileSync(process.execPath, [...cli,'--help'], {cwd, encoding:'utf8'})
  assert.match(help, /serve.*mcp.*project/s)
  const project = execFileSync(process.execPath, [...cli,'project','--help'], {cwd, encoding:'utf8'})
  assert.match(project, /register/)
  assert.throws(() => execFileSync(process.execPath, [...cli,'unknown'], {cwd, encoding:'utf8',stdio:'pipe'}),
    error => error.status === 1 && /未知命令/.test(error.stderr))
})
