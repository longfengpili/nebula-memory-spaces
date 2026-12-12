import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('离线交付包含插件、服务和 MCP 入口，排除测试与评测', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const windows = process.platform === 'win32'
  const command = windows ? 'cmd.exe' : 'npm'
  const args = windows ? ['/d', '/c', 'npm.cmd pack --dry-run --ignore-scripts --json'] :
    ['pack', '--dry-run', '--ignore-scripts', '--json']
  const [pkg] = JSON.parse(execFileSync(command, args, {cwd, encoding:'utf8'}))
  const files = new Set(pkg.files.map(file => file.path))
  for (const path of ['index.js', 'client.js', 'server.js', 'panel.html', 'cordis.patch.yml',
    'lib/runtime/server.mjs', 'lib/runtime/server-cli.mjs', 'lib/mcp/stdio.mjs', 'lib/plugin/host.mjs', 'web/team-mode.html',
    'mcp-server.mjs', 'web/team-login.html', 'web/team-access.html', 'lib/team/team-operations.mjs', 'lib/team-client.mjs', 'lib/team-windows-vault.ps1', 'docs/团队接入.md', 'lib/project-memory.mjs', 'scripts/migrate-memory-sqlite.mjs',
    'scripts/team-connect.mjs', 'web/home/render.mjs', 'web/home/galaxy.js', 'web/home/home.css',
    'web/overview/memory-overview.html', 'web/settings/memory-settings.html',
    'web/shared/memory-detail.js', 'web/vendor/katex/katex.min.js',
    'web/reviews/memory-reviews.js', 'web/profiles/profile-management.js',
    'docs/MCP.md', 'install.ps1', 'uninstall.ps1']) assert.ok(files.has(path), path)
  assert.deepEqual([...files].filter(path => /^(tests|evals)\/|^scripts\/(test-|bench)/.test(path)), [])
})
