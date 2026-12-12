/**
 * key-vault.mjs — 用 Windows DPAPI 加密保存 Hindsight API Key。
 *
 * 为什么不明文存：key 是凭据，明文落盘后一旦目录被同步/打包/截图就会泄露。
 * DPAPI（CurrentUser 作用域）让密文只有**同一台机器的同一个 Windows 用户**能解开：
 * 拷到别的机器或别的用户下解密会失败，等于自动失效。
 *
 * 实现方式：调用系统自带 PowerShell 的 ProtectedData（无需第三方依赖、
 * 无需编译原生模块），密文以 base64 存在插件自己的配置文件里。
 *
 * 非 Windows 平台：marker 文件不生成，读写都安全降级为"不可持久化"。
 */

import { spawnSync } from 'node:child_process'

const IS_WIN = process.platform === 'win32'

function runPowerShell(script, payload) {
  // 用 stdin 传数据：-Command 的剩余参数会被当成命令的一部分，不能可靠当 argv 用。
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    input: String(payload == null ? '' : payload),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error((res.stderr || 'powershell failed').trim().slice(0, 300))
  return (res.stdout || '').trim()
}

const ENC_SCRIPT = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$in = [Console]::In.ReadToEnd()
$plain = [Text.Encoding]::UTF8.GetBytes($in)
$cipher = [Security.Cryptography.ProtectedData]::Protect($plain, $null, 'CurrentUser')
[Convert]::ToBase64String($cipher)
`

const DEC_SCRIPT = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$cipher = [Convert]::FromBase64String($b64)
$plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, 'CurrentUser')
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))
`

export function encryptKey(key) {
  if (!IS_WIN) throw new Error('此平台不支持 Windows DPAPI')
  const ciphertext = runPowerShell(ENC_SCRIPT, key)
  if (!ciphertext) throw new Error('DPAPI encrypt returned empty')
  return ciphertext
}

export function decryptKey(ciphertext) {
  if (!IS_WIN || !ciphertext) return ''
  try { return runPowerShell(DEC_SCRIPT, ciphertext).trim() }
  catch { return '' }
}

export const supported = IS_WIN
