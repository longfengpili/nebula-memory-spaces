import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { GitHubMemoryRestore } from './restore-github.mjs'
import { extractRestoreArchive } from './restore-archive.mjs'
import { clearRestoreLock, readRestoreJson, readRestoreReport, reportRestore, restorePaths, writeRestoreJson } from './restore-journal.mjs'

const childScript=fileURLToPath(new URL('./restore-worker.mjs',import.meta.url))
const transient=new Set(['nebula.sqlite3','nebula.sqlite3-wal','nebula.sqlite3-shm','nebula.sqlite3-journal'])

export class MemoryRestore {
  constructor(root,db,{backup,transport=new GitHubMemoryRestore(root)}={}){
    this.root=root
    this.db=db
    this.backup=backup
    this.transport=transport
  }

  existingData() {
    if(fsSync.readdirSync(this.root).some(name=>!transient.has(name)))return true
    const tables=new Set(this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name))
    return ['memory_entries','profiles','workspaces','workspace_state','project_bindings','source_archives','app_settings','search_history']
      .some(table=>tables.has(table)&&this.db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get())
  }

  status() {
    const current=this.job
    if(current) return {id:current.id,commit:current.commit,phase:current.phase,
      target:this.root,counts:current.counts,error:current.error,
      existing:current.phase==='ready' && this.existingData()}
    return readRestoreReport(this.root) ?? {phase:'idle',target:this.root}
  }

  async configuredTarget() {
    const {settings}=await this.backup.state()
    if(!settings.remote)throw new Error('请先在备份设置中保存 GitHub 私库地址和分支')
    return {remote:settings.remote,branch:settings.branch}
  }

  async snapshots() {
    const {remote,branch}=await this.configuredTarget()
    this.selection=await this.transport.snapshots(remote,branch)
    return {...this.selection,target:this.root}
  }

  async download(input) {
    const {remote,branch}=await this.configuredTarget()
    if(this.applying || ['downloading','ready'].includes(this.job?.phase)) throw new Error('已有恢复任务，请先取消或完成')
    if(!this.selection?.items.some(item=>item.commit===input.commit) ||
        remote!==this.selection.remote || branch!==this.selection.branch) {
      throw new Error('请根据已保存的私库和分支重新查询并选择快照')
    }
    const job={id:randomUUID(),root:this.root,commit:input.commit,phase:'downloading'}
    this.job=job
    this.downloadFiles(job,{remote:this.selection.remote,commit:job.commit}).catch(error=>{
      job.phase='failed'
      job.error=error.message
    })
    return this.status()
  }

  async downloadFiles(job,selection) {
    const parent=path.dirname(this.root)
    const realRoot=await fs.realpath(this.root)
    if(path.relative(realRoot,this.root)) throw new Error('恢复目标数据目录不可为符号链接')
    const stage=await fs.mkdtemp(path.join(parent,'.nebula-restore-'))
    try {
      const zip=path.join(stage,'backup.zip')
      const manifest=await this.transport.download(selection,zip)
      job.counts=await extractRestoreArchive(zip,path.join(stage,'data'),manifest)
      await fs.writeFile(path.join(stage,'manifest.json'),JSON.stringify(manifest),{flag:'wx',mode:0o600})
      await fs.unlink(zip)
      job.stage=stage
      job.revision=manifest.revision
      job.phase='ready'
    } catch(error) {
      await fs.rm(stage,{recursive:true,force:true})
      throw error
    }
  }

  async cancel(input) {
    const job=this.job
    if(!job || job.id!==input.id || this.applying || job.phase==='downloading') throw new Error('当前恢复任务不能取消')
    if(job.stage) await fs.rm(job.stage,{recursive:true,force:true})
    this.job=null
    return {phase:'idle',target:this.root}
  }

  prepareApply(input,port,schedule) {
    if(typeof schedule!=='function') throw new Error('当前运行方式不支持从页面重启星域，请使用独立服务')
    const job=this.job
    if(!job || job.phase!=='ready' || job.id!==input.id || this.applying) throw new Error('请先完成备份校验')
    if(this.backup?.running || this.backup?.configuring) throw new Error('备份正在运行，请稍后再恢复')
    if(this.existingData() && input.replace_existing!==true) throw new Error('当前目录已有数据，请确认保留原目录后切换')
    if(input.clients_closed!==true) throw new Error('请先确认已停止 MCP 和其他写入此数据目录的程序')
    const ticket={id:job.id,root:this.root,commit:job.commit,stage:job.stage,revision:job.revision,
      counts:job.counts,port,parent_pid:process.pid}
    const {lock}=restorePaths(this.root)
    fsSync.writeFileSync(lock,JSON.stringify(ticket)+'\n',{flag:'wx',mode:0o600})
    try {
      this.applying=true
      job.phase='switching'
      reportRestore(ticket,'switching',{counts:ticket.counts})
      schedule(ticket)
      return this.status()
    } catch(error) {
      clearRestoreLock(this.root,ticket.id)
      reportRestore(ticket,'failed',{error:error.message})
      job.phase='ready'
      this.applying=false
      throw error
    }
  }

  activate(ticket) {
    const {lock}=restorePaths(this.root)
    const current=readRestoreJson(lock)
    if(current?.id!==ticket.id)throw new Error('恢复登记已变化')
    const child=spawn(process.execPath,[childScript,this.root,ticket.id],{
      detached:true,stdio:'ignore',windowsHide:true
    })
    return new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.once('spawn',()=>{
        try {
          writeRestoreJson(lock,{...ticket,worker_pid:child.pid})
          child.unref()
          resolve()
        } catch(error){child.kill();reject(error)}
      })
    })
  }

  abortSwitch(ticket,error) {
    clearRestoreLock(this.root,ticket.id)
    reportRestore(ticket,'failed',{error:error.message})
    if(this.job?.id===ticket.id) fs.rm(ticket.stage,{recursive:true,force:true}).catch(()=>{})
    this.job=null
    this.applying=false
  }
}
