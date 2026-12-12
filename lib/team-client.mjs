import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {resolveOwner,ownerRequest} from './owner/owner-client.mjs'

export function teamOrigin(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('共享星域地址无效') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error('共享星域地址须使用 HTTPS，本机调试可使用 HTTP')
  }
  return url.origin
}

function macVaultCommand(operation, target, token) {
  if (!/^NebulaMemory\/(data-agent|mcp|api)\/[0-9a-f]{64}$/.test(target)) throw new Error('团队凭据引用无效')
  const reading = operation === 'read'
  const args = reading ? ['find-generic-password', '-s', 'NebulaMemory', '-a', target, '-w'] : ['-q', '-i']
  // Hex keeps each secret in a single stdin field of security's 4096-byte command buffer.
  const input = reading ? '' : 'add-generic-password -U -s NebulaMemory -a ' + target +
    ' -X ' + Buffer.from(token, 'utf8').toString('hex') + '\n'
  if (!reading && (!token || input.length >= 4096)) throw new Error('团队令牌长度不受支持')
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, {stdio:['pipe', 'pipe', 'ignore'], timeout:30000,
      env:{...process.env, HOME:os.userInfo().homedir}})
    const failed = () => reject(new Error('无法访问当前 macOS 用户的钥匙串'))
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', data => { output += data })
    child.on('error', failed)
    child.stdin.on('error', failed)
    child.on('close', (code, signal) => {
      if (reading && code === 44) return resolve(null)
      if (code !== 0) return reject(new Error('macOS 钥匙串' + (reading ? '读取' : '写入') +
        '失败（' + (signal || code) + '）'))
      resolve(reading ? output.replace(/\n$/, '') : null)
    })
    child.stdin.end(input)
  })
}

function vaultCommand(operation, target, token) {
  if (process.platform === 'darwin') return macVaultCommand(operation, target, token)
  if (process.platform !== 'win32') throw new Error('此系统尚未支持团队凭据库，请使用进程环境配置')
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = fileURLToPath(new URL('./team-windows-vault.ps1', import.meta.url))
  return new Promise((resolve, reject) => {
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide:true, stdio:['pipe', 'pipe', 'ignore'], timeout:30000 })
    const failed = () => reject(new Error('无法访问当前 Windows 用户的凭据管理器'))
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', data => { output += data })
    child.on('error', failed)
    child.stdin.on('error', failed)
    child.on('close', code => {
      if (code !== 0) return failed()
      try { resolve(JSON.parse(output).token || null) } catch { failed() }
    })
    child.stdin.end(JSON.stringify({ operation, target, token }))
  })
}

const systemVault = {
  read:target => vaultCommand('read', target),
  write:(target, token) => vaultCommand('write', target, token)
}

async function replaceFile(file, config) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  await writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { flag:'wx', mode:0o600 })
  try { await rename(temporary, file) }
  catch (error) { await unlink(temporary).catch(() => {}); throw error }
}

export async function resolveTeamClient(type, {
  home = os.homedir(), env = process.env, vault = systemVault, autoOwner = true
} = {}) {
  if (!['mcp', 'api'].includes(type)) throw new Error('共享接入类型无效')
  if (Object.hasOwn(env,'NEBULA_TEAM_URL') || Object.hasOwn(env,'NEBULA_TEAM_TOKEN')) {
    if (!env.NEBULA_TEAM_URL || !env.NEBULA_TEAM_TOKEN) throw new Error('显式共享接入需要同时配置地址和凭据')
    return { url:teamOrigin(env.NEBULA_TEAM_URL), token:env.NEBULA_TEAM_TOKEN }
  }
  const file = path.join(home, '.nebula-memory', 'connections', type + '.json')
  const config = await readConnection(file)
  if (!config) {
    if (!autoOwner) return null
    const owner=resolveOwner({home,env})
    return owner ? {owner} : null
  }
  if (config.client_type !== type) throw new Error('本机连接文件的客户端类型有误')
  const url = config.server_url
  const token = await vault.read(config.credential_ref)
  if (!token) throw new Error('当前用户缺少共享接入凭据，请重新签发')
  return { url, token }
}

function credentialRef(type, url, id) {
  // Python data-agent uses json.dumps with its default ASCII escaping and separators.
  const material = type === 'data-agent' ?
    '[' + [url, type, id].map(s => JSON.stringify(s).replace(/[\u007f-\uffff]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))).join(', ') + ']' : url + '\n' + id
  return 'NebulaMemory/' + type + '/' + createHash('sha256').update(material).digest('hex')
}

async function readJson(file) {
  let bytes
  try { bytes = await readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('无法读取团队连接文件') }
  try { return JSON.parse(bytes.replace(/^\uFEFF/, '')) ?? false }
  catch { throw new Error('无法读取团队连接文件') }
}

function hasFields(value, keys) {
  return value && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

const clientTypes = ['api', 'mcp', 'data-agent']
const printable = value => typeof value === 'string' && /^[!-~]+$/.test(value)

async function readConnection(file) {
  const entry = await readJson(file)
  if (entry === null) return null
  if (!hasFields(entry, ['version', 'client_type', 'server_url', 'credential_id', 'credential_ref']) ||
      entry.version !== 1 || !clientTypes.includes(entry.client_type) || !printable(entry.credential_id)) {
    throw new Error('本机连接文件格式无效，请使用导入命令安装签发文件')
  }
  entry.server_url = teamOrigin(entry.server_url)
  if (entry.credential_ref !== credentialRef(entry.client_type, entry.server_url, entry.credential_id)) {
    throw new Error('本机连接文件的凭据引用不匹配')
  }
  return entry
}

async function trustEnvelopeOrigin(url, trustOrigin, dir, vault) {
  if (trustOrigin !== undefined) {
    if (trustOrigin !== url) throw new Error('确认的服务地址与签发文件不匹配')
    return
  }
  for (const type of clientTypes) {
    const installed = await readConnection(path.join(dir, type + '.json')).catch(() => null)
    if (installed?.client_type === type && installed.server_url === url && await vault.read(installed.credential_ref)) return
  }
  throw new Error('首次接入 ' + url + '。请与管理员核对地址后使用 --trust-origin ' + url)
}

async function submitEnvelope(route, envelope, fetcher) {
  const response = await fetcher(new URL('/api/team/' + route, envelope.server_url), {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'content-type':'application/json'}, body:JSON.stringify(envelope)
  })
  if (!response.ok) throw new Error('签发文件核验失败（HTTP ' + response.status + '）')
  try { return await response.json() }
  catch { throw new Error('签发文件响应无效') }
}

async function verifyTeamIdentity(config, token, fetcher) {
  const response = await fetcher(new URL('/api/team/identity', config.server_url), {
    method:'GET', headers:{authorization:'Bearer ' + token}, redirect:'error', signal:AbortSignal.timeout(15000)
  })
  if (!response.ok) throw new Error('身份核验失败（HTTP ' + response.status + '）')
  try {
    const data = await response.json()
    const validText = value => typeof value === 'string' && value.trim().length > 0 &&
      !value.includes(token)
    if (data.credential_id !== config.credential_id || data.client_type !== config.client_type ||
        ![data.actor_id, data.actor_name, data.client, data.credential_id].every(validText) ||
        !Array.isArray(data.grants)) throw Error()
    const grants = data.grants.map(grant => {
      if (!['personal','workspace','project'].includes(grant.layer) || !Array.isArray(grant.permissions) ||
          !grant.permissions.every(validText)) throw Error()
      const result = {layer:grant.layer, permissions:grant.permissions}
      for (const key of ['workspace_id','workspace_name','project_id','project_name']) {
        if (grant[key] != null) {
          if (!validText(grant[key])) throw Error()
          result[key] = grant[key]
        }
      }
      if (Boolean(result.workspace_id) !== (grant.layer !== 'personal') ||
          Boolean(result.project_id) !== (grant.layer === 'project')) throw Error()
      return result
    })
    return {credential_id:data.credential_id, actor_id:data.actor_id, actor_name:data.actor_name,
      client:data.client, client_type:data.client_type, grants}
  } catch { throw new Error('身份核验结果无效或与签发文件不匹配') }
}

async function acquireImportLock(dir, type) {
  const lock = path.join(dir, '.' + type + '.import-lock')
  try { await mkdir(lock, {mode:0o700}); return lock }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error('连接正在导入。请稍后重试；如上次异常中止，请确认没有导入进程后移除空锁目录 ' + lock)
  }
}

export async function importTeamConnection(input, {
  home = os.homedir(), env = process.env, vault = systemVault, fetcher = fetch, replaceId, trustOrigin
} = {}) {
  if (Object.hasOwn(env, 'NEBULA_TEAM_URL') || Object.hasOwn(env, 'NEBULA_TEAM_TOKEN')) {
    throw new Error('环境变量覆盖团队连接。请先清除 NEBULA_TEAM_URL 和 NEBULA_TEAM_TOKEN 后重试')
  }
  const envelope = await readJson(input)
  if (envelope === null) throw new Error('找不到指定的团队连接文件')
  if (!hasFields(envelope, ['version', 'server_url', 'key_id', 'ciphertext']) || envelope.version !== 2 ||
      !printable(envelope.key_id) || !printable(envelope.ciphertext)) throw new Error('需要版本 2 的密封签发文件')
  const url = teamOrigin(envelope.server_url)
  const dir = path.join(home, '.nebula-memory', 'connections')
  await mkdir(dir, {recursive:true, mode:0o700})
  if (path.relative(dir, await realpath(dir))) throw new Error('团队连接目录不能使用链接')
  await trustEnvelopeOrigin(url, trustOrigin, dir, vault)
  const preview = await submitEnvelope('activation-preview', envelope, fetcher)
  const type = preview?.client_type, id = preview?.credential_id
  if (!clientTypes.includes(type) || !printable(id)) throw new Error('签发文件预览响应无效')
  const config = {version:1, client_type:type, server_url:url, credential_id:id}
  const file = path.join(dir, type + '.json')
  const lock = await acquireImportLock(dir, type)
  try {
    const stat = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    if (stat && !stat.isFile()) throw new Error('本机连接路径必须是普通文件')
    const old = await readConnection(file)
    if (old && old.client_type !== type) throw new Error('本机连接文件的客户端类型有误')
    const conflict = old && (old.credential_id !== id || old.server_url !== url)
    if ((replaceId !== undefined && replaceId !== old?.credential_id) || (conflict && replaceId === undefined)) {
      const describe = c => c ? [c.server_url, c.client_type, c.credential_id].join(' / ') : '无'
      throw new Error('原连接：' + describe(old) + '。新连接：' + describe(config) +
        '。请核对后通过 --replace 指定本机旧凭据 ID；首次导入请省略 --replace')
    }
    const ref = credentialRef(type, url, id)
    let token = await vault.read(ref)
    if (!token) {
      const activated = await submitEnvelope('activate', envelope, fetcher)
      token = activated?.token
      if (!printable(token)) throw new Error('共享接入激活响应缺少凭据')
      await vault.write(ref, token)
    }
    const identity = await verifyTeamIdentity(config, token, fetcher)
    if (old?.credential_ref !== ref) {
      await replaceFile(file, {version:1, client_type:type, server_url:url, credential_id:id, credential_ref:ref})
    }
    return identity
  } finally { await rmdir(lock) }
}

export async function teamApiRequest(route, { method = 'GET', query = {}, body } = {}) {
  if (typeof route !== 'string' || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(route)) {
    throw new Error('共享 API 路径无效')
  }
  const config = await resolveTeamClient('api')
  if (!config) throw new Error('请先安装 api.json 共享接入文件')
  if (config.owner) {
    const params=new URLSearchParams(Object.entries(query).filter(([,v])=>v!=null))
    return ownerRequest(config.owner,'api',method,'/api/team/'+route+(params.size?'?'+params:''),body)
  }
  const target = new URL('/api/team/' + route, config.url)
  for (const [key, value] of Object.entries(query)) if (value != null) target.searchParams.set(key, String(value))
  const headers = { authorization:'Bearer ' + config.token }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(target, { method, headers, body:JSON.stringify(body), redirect:'error', signal:AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error('共享 API 请求失败（HTTP ' + response.status + '）')
  return response.status === 204 ? null : response.json()
}

export async function loginOwnerApi(address,{home=os.homedir(),env=process.env,vault=systemVault,replaceId,
  showUrl=url=>console.log('请在本机浏览器打开链接并确认本人授权：\n'+url)}={}) {
  if (Object.hasOwn(env,'NEBULA_TEAM_URL') || Object.hasOwn(env,'NEBULA_TEAM_TOKEN')) throw new Error('请先清除覆盖连接的团队环境变量')
  const url = teamOrigin(address)
  const dir = path.join(home,'.nebula-memory','connections')
  await mkdir(dir,{recursive:true,mode:0o700})
  if (path.relative(dir,await realpath(dir))) throw new Error('连接目录不能使用链接')
  const lock = await acquireImportLock(dir,'api')
  try {
    const file = path.join(dir,'api.json')
    const stat = await lstat(file).catch(error=>{if(error.code==='ENOENT') return null; throw error})
    if (stat && !stat.isFile()) throw new Error('连接路径须为普通文件')
    const old = await readConnection(file)
    if (old?.client_type && old.client_type !== 'api') throw new Error('已安装的连接类型无效')
    if (old?.credential_id !== replaceId) throw new Error(old ?
      '当前 API 连接 '+old.server_url+' / '+old.credential_id+'，目标 '+url+'。核对后用 --replace 指定原凭据编号。' : '原连接已变更，请重新核对')
    const {browserApiGrant} = await import('./owner/owner-api-login.mjs')
    const grant = await browserApiGrant(url,showUrl)
    if (!printable(grant.credential_id) || !printable(grant.access_token)) throw new Error('授权响应无效')
    const config = {version:1,client_type:'api',server_url:url,credential_id:grant.credential_id,
      credential_ref:credentialRef('api',url,grant.credential_id)}
    const identity = await verifyTeamIdentity(config,grant.access_token,fetch)
    await vault.write(config.credential_ref,grant.access_token)
    await replaceFile(file,config)
    return identity
  } finally {await rmdir(lock)}
}
