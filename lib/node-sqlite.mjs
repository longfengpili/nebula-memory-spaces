import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function startupError(reason) {
  const steps = process.platform === 'win32'
    ? '下载 Windows 安装包（.msi）并安装，重新打开终端。若仍显示旧版，运行 where.exe node 查看实际使用的路径。'
    : '安装适合当前系统的 Node.js 24 LTS，重新打开终端。若仍显示旧版，运行 command -v node 查看实际使用的路径。'
  const message = [
    '记忆星域需要 Node.js 24 或更高版本。当前版本为 ' + process.version + '。',
    reason,
    '官方下载：https://nodejs.org/dist/latest-v24.x/',
    steps,
    '运行 node -v 确认版本，然后在星域工程目录重新运行 node server.js。'
  ].filter(Boolean).join('\n')
  const server = fileURLToPath(new URL('../server.js', import.meta.url))
  if (process.argv[1] && resolve(process.argv[1]) === server) {
    console.error(message)
    process.exit(1)
  }
  throw new Error(message)
}

if (Number(process.versions.node.split('.')[0]) < 24) startupError()
let sqlite
try {
  sqlite = createRequire(import.meta.url)('node:sqlite')
} catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error
  startupError('当前运行环境未提供内置 node:sqlite，请检查是否禁用了 SQLite，或使用官方发行版。')
}
export const { DatabaseSync } = sqlite
export default sqlite
