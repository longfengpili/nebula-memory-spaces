import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRestoreReport } from './restore-journal.mjs'
import { memoryRootFingerprint } from '../storage-paths.mjs'
import { backupInput, captureMemoryBackup, readBackupRevision, snapshotFolder } from './backup-snapshot.mjs'
import { installRootSnapshot, pruneEmptyBackupDirectories } from './backup-root.mjs'
import { BackupPushBlocked, backupGit, backupGitInfo, checkPrivateBackup, githubBackupUrl, knowledgeBranch, publishBackupCommit, readBackupCommit, saveBackupCommit, saveKnowledgeCommit } from './backup-git.mjs'
import { knowledgeProjection } from './backup-knowledge.mjs'

const projectDirectory = fileURLToPath(new URL('../../',import.meta.url))
export const defaultBackupDirectory = path.resolve(projectDirectory,'../nebula-memory-data')
export const backupInterval = 5 * 60 * 1000
const shanghaiBackupOffset = -4*60*60*1000 // 12:00 Beijing is 04:00 UTC.
const dayLength = 24*60*60*1000
const backupDay = date=>new Date(date.getTime()+shanghaiBackupOffset).toISOString().slice(0,10)
export const nextBackupDelay = now=>Math.min(backupInterval,dayLength-(now+shanghaiBackupOffset)%dayLength)

const contains = (parent,child) => {
  const rel = path.relative(parent,child)
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep))
}
const exists = file=>fs.lstat(file).catch(error=>{if (error.code!=='ENOENT') throw error})
const readJson = async file=>JSON.parse(await fs.readFile(file,'utf8'))
const sameInput = (a,b)=>a?.revision === b?.revision && a?.extras === b?.extras

async function canonicalDestination(directory) {
  const missing = []
  let existing = directory
  while (!await exists(existing)) {
    missing.unshift(path.basename(existing))
    const parent = path.dirname(existing)
    if (parent === existing) throw new Error('备份目录所在的磁盘不可用')
    existing = parent
  }
  return path.join(await fs.realpath(existing),...missing)
}

async function acquireBackupLock(file) {
  try { return await fs.open(file,'wx') }
  catch (error) { if (error.code!=='EEXIST') throw error }
  const busy = ()=>new Error('目标目录已有备份在运行，请稍后重试')
  const recovery = await fs.open(file+'.recover','wx').catch(error=>{
    if (error.code==='EEXIST') throw busy()
    throw error
  })
  try {
    const owner = await fs.readFile(file,'utf8').catch(error=>{
      if (error.code!=='ENOENT') throw error
      return null
    })
    if (owner !== null) {
      const pid = /^nebula:(\d+)\n$/.exec(owner)?.[1]
      if (!pid) throw busy()
      try { process.kill(Number(pid),0); throw busy() }
      catch (error) { if (error.code!=='ESRCH') throw error }
      await fs.unlink(file)
    }
    return await fs.open(file,'wx').catch(error=>{
      if (error.code==='EEXIST') throw busy()
      throw error
    })
  } finally {
    await recovery.close()
    await fs.unlink(file+'.recover')
  }
}

export class MemoryBackup {
  constructor(root,db,{
    stateDirectory=path.join(os.homedir(),'.nebula-memory-runtime','backup'),
    defaultDirectory=defaultBackupDirectory, verifyPrivate=checkPrivateBackup,
    publish=publishBackupCommit, now=()=>new Date()
  } = {}) {
    this.root = root
    this.db = db
    this.stateFile = path.join(stateDirectory,memoryRootFingerprint(root)+'.json')
    this.defaults = {directory:defaultDirectory,git:false,auto_backup:false,auto_push:false,remote:'',branch:'main'}
    this.verifyPrivate = verifyPrivate
    this.publish = publish
    this.now = now
  }

  async state() {
    return readJson(this.stateFile).catch(error=>{
      if (error.code!=='ENOENT') throw error
      return {settings:this.defaults}
    })
  }

  async write(state) {
    await fs.mkdir(path.dirname(this.stateFile),{recursive:true,mode:0o700})
    const next = this.stateFile+'.'+process.pid+'.tmp'
    await fs.writeFile(next,JSON.stringify(state,null,2)+'\n',{mode:0o600})
    await fs.rename(next,this.stateFile)
  }

  async destination(value) {
    if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) {
      throw new Error('请填写本机备份目录')
    }
    const directory = await canonicalDestination(path.resolve(projectDirectory,value.trim()))
    const root = await fs.realpath(this.root)
    const stateDirectory = path.dirname(await canonicalDestination(this.stateFile))
    const code = await fs.realpath(projectDirectory)
    if (contains(directory,root) || contains(root,directory) || contains(directory,stateDirectory) ||
        contains(stateDirectory,directory) || contains(directory,code) || contains(code,directory)) {
      throw new Error('备份目录须独立于正式数据、程序和本机备份设置目录')
    }
    return directory
  }

  async inspect(value) {
    const directory = await this.destination(value)
    if (!await exists(directory)) return {directory,exists:false,repository:null}
    if (!(await fs.stat(directory)).isDirectory()) throw new Error('备份路径不是目录')
    await fs.access(directory,constants.W_OK).catch(()=>{throw new Error('备份目录不可写')})
    const repository = await backupGitInfo(directory).catch(error=>{
      if (error.message!=='请先安装 Git') throw error
      return null
    })
    return {directory,exists:true,repository}
  }

  automaticPaused(state) {
    const report = readRestoreReport(this.root)
    return report?.phase==='switching' || (report?.phase==='succeeded' && state.restore_ack!==report.id)
  }

  async status() {
    const state = await this.state()
    return {
      settings:state.settings,
      automatic_paused:this.automaticPaused(state) && (state.settings.auto_backup || state.settings.auto_push),
      running:Boolean(this.running),
      pending_backup:state.settings.git && state.settings.branch==='backup/daily' ? state.daily_date!==backupDay(this.now()) :
        state.snapshot?.format !== 3 || state.snapshot.revision !== readBackupRevision(this.db) || this.changed === true,
      pending_push:Boolean(state.local_commit && state.local_commit !== state.pushed_commit),
      knowledge_commit:state.knowledge_local ?? null,
      knowledge_pushed_commit:state.knowledge_pushed ?? null,
      knowledge_pending_push:Boolean(state.knowledge_local && state.knowledge_local!==state.knowledge_pushed),
      daily_date:state.daily_date ?? null,
      daily_time:state.settings.git && state.settings.branch==='backup/daily' ? '12:00' : null,
      push_blocked:state.push_blocked ?? null,
      local_commit:state.local_commit ?? null,
      pushed_commit:state.pushed_commit ?? null,
      backup_at:state.backup_at ?? null,
      pushed_at:state.pushed_at ?? null,
      snapshot_path:state.backup_at ? state.snapshot?.format >= 2 ? state.settings.directory : path.join(state.settings.directory,snapshotFolder) : null,
      error:state.error ?? null
    }
  }

  async configure(changes) {
    if (this.running || this.configuring) throw new Error('备份正在执行，请稍后再保存设置')
    this.configuring = true
    try {
      const old = await this.state()
      if (!Object.keys(changes).length || Object.keys(changes).some(key=>!Object.hasOwn(this.defaults,key))) {
        throw new Error('请提供可修改的备份设置')
      }
      const input = {...old.settings,...changes}
      const {directory} = await this.inspect(input.directory)
      for (const key of ['git','auto_backup','auto_push']) {
        if (typeof input[key] !== 'boolean') throw new Error('备份开关格式无效')
      }
      const settings = {directory,git:input.git,auto_backup:input.auto_backup,auto_push:input.auto_push,
        remote:input.remote ? githubBackupUrl(input.remote) : '',
        branch:typeof input.branch === 'string' && input.branch.trim() || 'main'}
      if (settings.auto_push && (!settings.git || !settings.remote)) throw new Error('自动推送需要 Git 版本记录和私库地址')
      if (settings.git) {
        const info = await this.inspect(directory)
        if (!info.repository) throw new Error('请先初始化或选择已有的独立 Git 仓库')
        if (info.repository.branch !== settings.branch) throw new Error('目标分支须与备份仓库当前分支一致')
        await backupGit(directory,['check-ref-format','refs/heads/'+settings.branch])
        if (settings.auto_push) await this.verifyPrivate(directory,settings.remote,settings.branch)
      } else if (await exists(path.join(directory,'.git'))) {
        throw new Error('目录已有 Git 仓库，请启用 Git 版本记录或选择另一个备份目录')
      }
      let next = old
      if (old.settings.directory !== directory || old.settings.git !== settings.git ||
          old.settings.branch !== settings.branch) next = {}
      else if (old.settings.remote !== settings.remote) next = {...old,pushed_commit:null,pushed_at:null,knowledge_pushed:null,knowledge_pushed_at:null}
      await this.write({...next,settings,error:null,push_blocked:null,restore_ack:readRestoreReport(this.root)?.id})
      return this.status()
    } finally {this.configuring = false}
  }

  async initialize(input) {
    if (this.running || this.configuring) throw new Error('备份正在执行，请稍后再初始化')
    this.configuring = true
    try {
      const directory = await this.destination(input.directory)
      await fs.mkdir(directory,{recursive:true,mode:0o700})
      const found = await this.inspect(directory)
      if (found.repository) return found
      if ((await fs.readdir(directory)).length) throw new Error('请使用空目录初始化 Git 仓库')
      await backupGit(directory,['init','--initial-branch=main'])
      for (const [key,fallback] of [['user.name','Nebula Memory Spaces'],['user.email','backup@nebula-memory.invalid']]) {
        const value = (key === 'user.name' ? input.name : input.email) ||
          (!(await backupGit(directory,['config','--get',key],{allowFailure:true})) ? fallback : '')
        if (value) {
          if (typeof value !== 'string' || /[\r\n]/.test(value) || value.length > 160) throw new Error('Git 提交身份无效')
          await backupGit(directory,['config','--local',key,value])
        }
      }
      return this.inspect(directory)
    } finally {this.configuring = false}
  }

  start(action) {
    if (!['backup','backup-push','push','auto'].includes(action)) throw new Error('未知备份操作')
    if (this.running || this.configuring) {
      if (action==='auto') return this.running
      throw new Error('已有备份任务正在执行')
    }
    this.running = this.run(action).finally(()=>{this.running=null})
    return this.running
  }


  async runSplit({state,directory,wantBackup,wantPush,auto,action,stage}) {
    const settings = state.settings
    const pendingDaily = await backupGit(directory,['rev-parse','--verify','HEAD'],{allowFailure:true})
    const current = pendingDaily && await readBackupCommit(directory,pendingDaily)
    if (pendingDaily && current?.backup_mode !== 'split-daily') {
      throw new BackupPushBlocked('backup/daily 须使用新分支，不能继承旧备份提交')
    }
    // Recover the locally committed snapshot if the service exited before saving its receipt.
    if (current?.backup_mode === 'split-daily' && state.local_commit !== pendingDaily) {
      state.local_commit = pendingDaily
      state.backup_at = current.created_at
      state.snapshot = {format:3,revision:current.revision,extras:current.extras}
      if (current.scheduled_for) state.daily_date = current.scheduled_for
    }
    const now = this.now()
    const day = backupDay(now)
    const scheduled = auto && wantBackup && state.daily_date !== day
    const manual = !auto && wantBackup
    const errors = []
    const knowledgePending = state.knowledge_local && state.knowledge_local!==state.knowledge_pushed
    if (wantBackup && !(wantPush && knowledgePending)) {
      try { state.knowledge_local = await saveKnowledgeCommit(directory,knowledgeProjection(this.root)) }
      catch (error) { errors.push(knowledgeBranch+'：'+error.message) }
    }
    if (scheduled || manual) {
      const target = await stage()
      const captured = await captureMemoryBackup(this.root,target,{strictSources:true})
      const manifest = {...captured,created_at:now.toISOString(),backup_mode:'split-daily',
        ...(scheduled ? {scheduled_for:day} : {})}
      state.local_commit = await saveBackupCommit(directory,target,manifest)
      state.snapshot = {format:3,revision:manifest.revision,extras:manifest.extras}
      state.backup_at = manifest.created_at
      if (scheduled) state.daily_date = day
    }
    if (!wantBackup && action==='push' && !state.local_commit && !state.knowledge_local) throw new Error('没有待推送的备份提交')
    await this.write(state)
    if (!wantPush) {
      if (errors.length) throw new Error(errors.join('；'))
      return
    }
    state.push_blocked = null
    for (const [branch,local,published,time] of [
      [knowledgeBranch,'knowledge_local','knowledge_pushed','knowledge_pushed_at'],
      [settings.branch,'local_commit','pushed_commit','pushed_at']
    ]) {
      if (!state[local] || state[local]===state[published]) continue
      try {
        const ref = 'refs/heads/'+branch
        if (await backupGit(directory,['rev-parse','--verify',ref]) !== state[local]) {
          throw new BackupPushBlocked('本地分支已改变，请核对待推送提交')
        }
        const pushed = await this.publish(directory,settings.remote,branch,this.verifyPrivate)
        if (pushed !== state[local]) throw new Error('远端未确认本次提交')
        state[published] = pushed
        state[time] = this.now().toISOString()
        await this.write(state)
      } catch (error) {
        errors.push(branch+'：'+error.message)
        if (error instanceof BackupPushBlocked) state.push_blocked = error.message
      }
    }
    if (errors.length) throw new Error(errors.join('；'))
  }

  async run(action) {
    const state = await this.state()
    const settings = state.settings
    const auto = action === 'auto'
    const split = settings.git && settings.branch === 'backup/daily'
    if (auto && (this.automaticPaused(state) || (!settings.auto_backup && !settings.auto_push))) return
    const wantBackup = auto ? settings.auto_backup : action !== 'push'
    const wantPush = auto ? settings.auto_push && (split || !state.push_blocked) : action !== 'backup'
    let lock, lockPath, temp
    try {
      const directory = await this.destination(settings.directory)
      if (!auto && wantPush && (!settings.git || !settings.remote)) throw new Error('请先保存 Git 私库地址和目标分支')
      const pendingPush = state.local_commit && state.pushed_commit !== state.local_commit
      let input
      if (!split && wantBackup) {
        input = await backupInput(this.root,this.db)
        this.changed = state.snapshot?.format !== 3 || !sameInput(input,state.snapshot)
      }
      if (!split && auto && !this.changed && !(wantPush && pendingPush)) return
      if (!split && !wantBackup && !pendingPush) throw new Error('没有待推送的备份提交')
      await fs.mkdir(directory,{recursive:true,mode:0o700})
      if (settings.git) {
        const info = await backupGitInfo(directory)
        if (!info || info.branch !== settings.branch) throw new Error('备份仓库分支与设置不一致')
        lockPath = await backupGit(directory,['rev-parse','--path-format=absolute','--git-path','nebula-backup.lock'])
      } else {
        if (await exists(path.join(directory,'.git'))) throw new Error('目录已启用 Git，请更新备份设置')
        lockPath = path.join(directory,'.nebula-backup.lock')
      }
      lock = await acquireBackupLock(lockPath)
      await lock.writeFile('nebula:'+process.pid+'\n')
      if (split) {
        await this.runSplit({state,directory,wantBackup,wantPush,auto,action,stage:async()=>{
          temp = await fs.mkdtemp(path.join(os.tmpdir(),'.nebula-stage-'))
          return path.join(temp,snapshotFolder)
        }})
        state.error = null
        await this.write(state)
        return
      }
      if (wantBackup && this.changed) {
        // Same volume is required for local snapshot publication. Git worktrees use an isolated temporary directory.
        temp = await fs.mkdtemp(path.join(settings.git ? os.tmpdir() : directory,'.nebula-stage-'))
        const source = path.join(temp,snapshotFolder)
        const manifest = await captureMemoryBackup(this.root,source)
        state.local_commit = settings.git ? await saveBackupCommit(directory,source,manifest) : null
        if (!settings.git) {
          await installRootSnapshot(directory,source,manifest,path.join(temp,'rollback'),{previous:state.local_manifest})
          await pruneEmptyBackupDirectories(directory,manifest,state.local_manifest)
          state.local_manifest = manifest
        }
        state.snapshot = {format:3,revision:manifest.revision,extras:manifest.extras}
        state.backup_at = manifest.created_at
        state.error = null
        this.changed = false
        await this.write(state)
      }
      if (wantPush && state.local_commit && state.pushed_commit !== state.local_commit) {
        if (await backupGit(directory,['rev-parse','HEAD']) !== state.local_commit) {
          throw new BackupPushBlocked('本地分支已改变，请核对待推送的备份提交')
        }
        state.pushed_commit = await this.publish(directory,settings.remote,settings.branch,this.verifyPrivate)
        state.pushed_at = new Date().toISOString()
        state.push_blocked = null
      }
      state.error = null
      await this.write(state)
    } catch (error) {
      if (error.preserveSnapshot) temp = null
      if (error instanceof BackupPushBlocked) state.push_blocked = error.message
      state.error = error.message
      await this.write(state)
    } finally {
      try {
        if (temp) await fs.rm(temp,{recursive:true,force:true})
      } finally {
        if (lock) {
          await lock.close()
          await fs.unlink(lockPath)
        }
      }
    }
  }
}
