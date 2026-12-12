import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from '../node-sqlite.mjs'
import { loadBackupManifest, verifyRootSnapshot } from './backup-root.mjs'
import { inspectRestoredDatabase } from './restore-archive.mjs'
import { clearRestoreLock, pidIsAlive, readRestoreJson, reportRestore, restorePaths, restoreStage, rollbackRestore } from './restore-journal.mjs'

const cli=fileURLToPath(new URL('../../bin/nebula.mjs',import.meta.url))

function launch(job) {
  const output=fs.openSync(path.join(job.stage,'restore-service.log'),'a',0o600)
  try {
    return spawn(process.execPath,[cli,'serve'],{
      cwd:path.dirname(path.dirname(cli)),stdio:['ignore',output,output],detached:true,windowsHide:true,
      env:{...process.env,NEBULA_SPACES_DIR:job.root,MEMORY_NEBULA_PORT:String(job.port),NEBULA_RESTORE_BOOT_ID:job.id}
    })
  } finally{fs.closeSync(output)}
}

async function ready(child,job) {
  let spawnError
  child.on('error',error=>{spawnError=error})
  const deadline=Date.now()+45_000
  while(Date.now()<deadline) {
    if(spawnError || child.exitCode!==null || child.signalCode!==null)return false
    try {
      const r=await fetch('http://127.0.0.1:'+job.port+'/healthz',{signal:AbortSignal.timeout(1500)})
      const body=await r.json()
      if(r.ok && body.ready && body.service==='dsh-nebula-memory' && body.restore_boot===job.id) return true
    } catch {}
    await wait(300)
  }
  return false
}

async function closeChild(child) {
  if(!child?.pid || child.exitCode!==null || child.signalCode!==null)return
  child.kill()
  for(let i=0;i<25 && pidIsAlive(child.pid);i++)await wait(200)
  if(pidIsAlive(child.pid))throw new Error('恢复验证进程仍在使用数据库')
}

export async function switchMemoryRestore(job,{start=launch,isReady=ready,stop=closeChild}={}) {
  const {data,previous}=restoreStage(job)
  let child
  try {
    const manifest=loadBackupManifest(fs.readFileSync(path.join(job.stage,'manifest.json'),'utf8'))
    if(manifest.format!==3 || manifest.revision!==job.revision)throw new Error('恢复快照版本已变化')
    await verifyRootSnapshot(data,manifest)
    const counts=inspectRestoredDatabase(data,manifest)
    const current=new DatabaseSync(path.join(job.root,'nebula.sqlite3'))
    try {current.exec('PRAGMA busy_timeout = 1000; BEGIN EXCLUSIVE; ROLLBACK;')}
    finally {current.close()}
    fs.renameSync(job.root,previous)
    fs.renameSync(data,job.root)
    child=start(job)
    if(!await isReady(child,job))throw new Error('恢复后的星域未通过启动检查')
    reportRestore(job,'succeeded',{counts,rollback_path:previous})
    clearRestoreLock(job.root,job.id)
    child.unref?.()
    return true
  } catch(error) {
    try {
      await stop(child)
      rollbackRestore(job)
      const recovery=start(job)
      if(!await isReady(recovery,job)) throw new Error('原数据库已保留，星域未能自动重启')
      reportRestore(job,'failed',{error:'恢复未完成，原数据已重新启用。'+error.message})
      clearRestoreLock(job.root,job.id)
      recovery.unref?.()
    } catch(recoveryError) {
      reportRestore(job,'failed',{error:recoveryError.message,rollback_path:fs.existsSync(previous)?previous:job.root})
      clearRestoreLock(job.root,job.id)
    }
    return false
  }
}

async function main(root,id) {
  const {lock}=restorePaths(root)
  const until=Date.now()+90_000
  let job
  while(Date.now()<until) {
    job=readRestoreJson(lock)
    if(!job || job.id!==id || job.root!==root)return
    if(job.worker_pid===process.pid && !pidIsAlive(job.parent_pid)) {
      await switchMemoryRestore(job)
      return
    }
    await wait(200)
  }
  if(job?.id===id && job.worker_pid===process.pid) {
    reportRestore(job,'failed',{error:'星域未能及时停止，原目录仍可使用'})
    clearRestoreLock(root,id)
  }
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv[2],process.argv[3]).catch(()=>{process.exitCode=1})
}
