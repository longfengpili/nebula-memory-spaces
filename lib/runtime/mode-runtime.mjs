import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from '../node-sqlite.mjs'

export const confirmationWindow = 5 * 60_000
const digest = value => createHash('sha256').update(value).digest()
const matches = (value, hex) => typeof value === 'string' && Boolean(hex) &&
  timingSafeEqual(digest(value), Buffer.from(hex, 'hex'))

function privateDirectory(dir) {
  fs.mkdirSync(dir, { recursive:true, mode:0o700 })
  if (process.platform !== 'win32') return fs.chmodSync(dir, 0o700)
  const options = { encoding:'utf8', windowsHide:true }
  const sid = execFileSync('whoami.exe', ['/user','/fo','csv','/nh'], options).match(/S-1-[\d-]+/)?.[0]
  if (!sid) throw new Error('无法核验模式配置目录的所有者')
  execFileSync('icacls.exe', [dir,'/inheritance:r','/grant:r','*' + sid + ':(OI)(CI)F'], options)
}

function originFor(origin, cloud) {
  if (!origin) return null
  const u = new URL(origin)
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
      !(u.protocol === 'https:' || (!cloud && u.protocol === 'http:' &&
        ['localhost','127.0.0.1','[::1]'].includes(u.hostname)))) throw new Error('无效的服务来源')
  return u.origin
}

function publicMode(config) {
  const { adminDigest, ...safe } = config
  return safe
}

export class ModeStore {
  constructor(root, env = process.env) {
    this.root = path.resolve(root)
    this.dir = this.root + '.mode'
    this.env = env
    this.file = path.join(this.dir, 'state.json')
    this.defaultCodeFile = path.join(this.root, 'init-code')
  }

  acquire() {
    privateDirectory(this.dir)
    const db = new DatabaseSync(path.join(this.dir,'supervisor.sqlite3'))
    try { db.exec('BEGIN IMMEDIATE') }
    catch { db.close(); throw new Error('该数据目录已有启动器') }
    return db
  }

  read() { return JSON.parse(fs.readFileSync(this.file,'utf8')) }

  write(state) {
    const tmp = this.file + '.' + randomUUID()
    fs.writeFileSync(tmp, JSON.stringify(state) + '\n', { mode:0o600, flag:'wx', flush:true })
    fs.renameSync(tmp, this.file)
    if (process.platform !== 'win32') {
      const fd = fs.openSync(this.dir,'r')
      try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    }
  }

  get codeFile() {
    return this.env.NEBULA_SETUP_CODE_FILE && !this.localRecoveryCode
      ? path.resolve(this.env.NEBULA_SETUP_CODE_FILE) : this.defaultCodeFile
  }

  initialize({ restored = false } = {}) {
    const origin = originFor(this.env.NEBULA_TEAM_ORIGIN, false)
    const existing = fs.existsSync(this.file)
    let state
    if (existing) {
      state = this.read()
    } else {
      const legacy = this.env.NEBULA_TEAM_MODE === '1'
      const admin = legacy && this.env.NEBULA_ADMIN_TOKEN
      if (legacy && (!admin || admin.length < 8)) throw new Error('团队模式须配置至少 8 字符的 NEBULA_ADMIN_TOKEN')
      state = { version:2, confirmed:{ mode:legacy ? 'team' : (origin || restored || this.env.NEBULA_SETUP_CODE_FILE ? 'setup' : 'standalone'), origin,
        adminDigest:admin ? digest(admin).toString('hex') : null } }
    }
    state.instanceId ??= randomUUID()
    state.pending = null
    delete state.deployment
    if (!state.confirmed.adminDigest && (state.confirmed.mode !== 'standalone' || origin || restored)) {
      state.confirmed.mode = 'setup'
      if (origin) state.confirmed.origin = origin
      this.localRecoveryCode = state.localRecoveryCode || restored
      state.localRecoveryCode = Boolean(this.localRecoveryCode)
      if (restored || ((!existing || !fs.existsSync(this.codeFile)) && this.codeFile === this.defaultCodeFile)) {
        this.issueLocalCode()
      }
      this.setupCode()
    } else {
      this.discardLocalCode()
    }
    this.write(state)
    return state
  }

  setupCode() {
    const code = fs.readFileSync(this.codeFile,'utf8').trim()
    if (code.length < 16) throw new Error('初始化码文件须包含至少 16 字符')
    return code
  }

  issueLocalCode() {
    fs.mkdirSync(this.root, {recursive:true, mode:0o700})
    // 先在受限目录创建文件，再原子替换目标，避免新码短暂继承公开目录权限。
    const staging = path.join(this.root,'.init-' + randomUUID())
    privateDirectory(staging)
    const staged = path.join(staging,'init-code')
    try {
      fs.writeFileSync(staged, randomBytes(32).toString('base64url') + '\n', {mode:0o600, flag:'wx', flush:true})
      fs.renameSync(staged, this.defaultCodeFile)
    } finally {
      fs.rmSync(staged,{force:true})
      fs.rmdirSync(staging)
    }
  }

  discardLocalCode() {
    if (path.resolve(this.env.NEBULA_SETUP_CODE_FILE || this.dir) !== this.defaultCodeFile || this.localRecoveryCode) {
      fs.rmSync(this.defaultCodeFile, {force:true})
    }
    const legacyCode = path.join(this.dir,'init-code')
    if (path.resolve(this.env.NEBULA_SETUP_CODE_FILE || this.dir) !== legacyCode) fs.rmSync(legacyCode,{force:true})
  }

  rotateCode() {
    const state = this.read()
    this.localRecoveryCode = state.localRecoveryCode
    if (this.codeFile !== this.defaultCodeFile) throw new Error('请通过部署系统轮换初始化码文件')
    if (state.confirmed.mode !== 'setup' || state.pending) throw new Error('仅首次设置阶段可以重新签发初始化码')
    this.issueLocalCode()
    return this.codeFile
  }

  resetAdmin(file) {
    const lock = this.acquire()
    try {
      const state = this.read()
      if (!state.confirmed.adminDigest) throw new Error('请先完成首次设置')
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > 8192 ||
          (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('请使用受限的凭据文件')
      if (process.platform === 'win32') {
        const command = [
          '$ErrorActionPreference="Stop"',
          '$user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
          '$allowed=@($user,"S-1-5-18","S-1-5-32-544")',
          '$acl=[IO.File]::GetAccessControl($env:NEBULA_RESET_INPUT)',
          'foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) { if($rule.AccessControlType -eq "Allow" -and $rule.IdentityReference.Value -notin $allowed){exit 1} }'
        ].join(';')
        try {
          execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')], {
            windowsHide:true, stdio:'ignore', env:{...process.env,NEBULA_RESET_INPUT:path.resolve(file)} })
        } catch { throw new Error('请限制凭据文件的 ACL，仅允许部署账号、SYSTEM 和管理员读取') }
      }
      const token = fs.readFileSync(file,'utf8').trim()
      if (token.length < 8) throw new Error('管理员凭据须至少 8 字符')
      state.confirmed.adminDigest = digest(token).toString('hex')
      state.pending = null
      this.write(state)
    } finally { lock.close() }
  }

  rollback() {
    const state = this.read()
    if (state.pending) this.write({...state,pending:null})
  }
}

export class ModeController {
  constructor(store, runId, restart, now = Date.now) {
    this.store = store
    this.runId = runId
    this.restart = restart
    this.now = now
    this.ready = false
    const state = store.read()
    if (runId && state.pending?.id !== runId) throw new Error('候选模式已失效')
    store.localRecoveryCode = state.localRecoveryCode
    this.config = runId ? state.pending : state.confirmed
  }

  status() {
    const { instanceId, confirmed, pending } = this.store.read()
    return { managed:this.managed !== false, mode:this.config.mode, origin:this.config.origin, instanceId,
      trialReady:Boolean(this.ready && pending && this.runId === pending.id && pending.expiresAt > this.now()),
      confirmed:publicMode(confirmed), pending:pending && publicMode(pending), hasAdmin:Boolean(this.config.adminDigest) }
  }

  verifyAdmin(token) { return matches(token, this.config.adminDigest) }

  verifySetupCode(code) {
    const state = this.store.read()
    return state.confirmed.mode === 'setup' && !state.confirmed.adminDigest && !state.pending && this.config.mode === 'setup' && typeof code === 'string' &&
      timingSafeEqual(digest(code), digest(this.store.setupCode()))
  }

  stage({mode,origin,adminToken}) {
    const state = this.store.read()
    if (!this.ready || state.pending || !['standalone','team'].includes(mode)) throw new Error('无法暂存使用模式')
    const targetOrigin = originFor(origin || this.config.origin, false)
    if (!targetOrigin) throw new Error('请指定服务来源')
    let adminDigest = this.config.adminDigest
    if (adminToken && !adminDigest) {
      if (typeof adminToken !== 'string' || adminToken.length < 8) throw new Error('管理员凭据须至少 8 字符')
      adminDigest = digest(adminToken).toString('hex')
    }
    if (!adminDigest) throw new Error('请设置管理员凭据')
    const pending = { id:randomUUID(), expiresAt:this.now() + confirmationWindow, mode, origin:targetOrigin, adminDigest }
    this.store.write({...state,pending})
    this.onStage?.()
    return publicMode(pending)
  }

  confirm(id) {
    const state = this.store.read()
    if (!this.ready || !id || id !== this.runId || id !== state.pending?.id || state.pending.expiresAt <= this.now())
      throw new Error('当前进程无法确认此次切换')
    const {id:issued,expiresAt,...confirmed} = state.pending
    this.store.write({...state,confirmed,pending:null})
    this.config = confirmed
    this.store.discardLocalCode()
    return this.status()
  }
}
