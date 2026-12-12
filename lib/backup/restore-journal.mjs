import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function restorePaths(root) {
  const prefix=path.join(path.dirname(root),'.'+path.basename(root)+'.nebula-restore')
  return {lock:prefix+'.lock',report:prefix+'.json'}
}

export function readRestoreJson(file) {
  try {return JSON.parse(fs.readFileSync(file,'utf8'))}
  catch(error){ if(error.code!=='ENOENT')throw error; return null }
}

export function writeRestoreJson(file,value) {
  const draft=file+'.'+randomUUID()+'.tmp'
  try {
    fs.writeFileSync(draft,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600})
    fs.renameSync(draft,file)
  } finally {if(fs.existsSync(draft))fs.unlinkSync(draft)}
}

export function restoreStage(job) {
  if (!/^[a-f0-9-]{36}$/.test(job.id) || job.root!==path.resolve(job.root) ||
      path.dirname(job.stage)!==path.dirname(job.root) ||
      !/^\.nebula-restore-[A-Za-z0-9]+$/.test(path.basename(job.stage))) {
    throw new Error('恢复登记无效')
  }
  return {data:path.join(job.stage,'data'),previous:path.join(job.stage,'previous'),failed:path.join(job.stage,'failed')}
}

export function pidIsAlive(pid) {
  if (!Number.isSafeInteger(pid)||pid<1) return false
  try {process.kill(pid,0);return true}
  catch(error){if(error.code==='ESRCH')return false;return true}
}

export function readRestoreReport(root) {
  return readRestoreJson(restorePaths(root).report)
}

export function reportRestore(job,phase,fields={}) {
  writeRestoreJson(restorePaths(job.root).report,{
    id:job.id,phase,commit:job.commit,target:job.root,updated_at:new Date().toISOString(),...fields
  })
}

export function rollbackRestore(job) {
  const {previous,failed}=restoreStage(job)
  if (!fs.existsSync(previous)) return
  if (fs.existsSync(job.root)) fs.renameSync(job.root,failed)
  fs.renameSync(previous,job.root)
}

export function clearRestoreLock(root,id) {
  const {lock}=restorePaths(root)
  if (readRestoreJson(lock)?.id===id) fs.unlinkSync(lock)
}

export function enforceRestoreStartup(root) {
  const {lock}=restorePaths(root)
  const job=readRestoreJson(lock)
  if (!job) return root
  if(job.root!==root) throw new Error('恢复目录与本机数据目录不符')
  if (process.pid===job.parent_pid || process.env.NEBULA_RESTORE_BOOT_ID===job.id) return root
  if (pidIsAlive(job.parent_pid)||pidIsAlive(job.worker_pid)) throw new Error('记忆库正在恢复，请稍候重试')
  // The installer stopped unexpectedly. Keep either recovered copy before resuming.
  const {previous}=restoreStage(job)
  const receipt=readRestoreReport(root)
  if (receipt?.id===job.id && receipt.phase==='succeeded' && fs.existsSync(root)) {
    clearRestoreLock(root,job.id)
    return root
  }
  rollbackRestore(job)
  reportRestore(job,'failed',{error:'上次切换中断，已保留原数据目录',rollback_path:fs.existsSync(previous)?previous:null})
  clearRestoreLock(root,job.id)
  return root
}
