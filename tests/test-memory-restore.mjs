import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import http from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { test } from 'node:test'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { captureMemoryBackup } from '../lib/backup/backup-snapshot.mjs'
import { backupGit } from '../lib/backup/backup-git.mjs'
import { inspectRestoredDatabase } from '../lib/backup/restore-archive.mjs'
import { MemoryRestore } from '../lib/backup/memory-restore.mjs'
import { switchMemoryRestore } from '../lib/backup/restore-worker.mjs'
import { readRestoreReport, restorePaths } from '../lib/backup/restore-journal.mjs'

import { MemoryBackup } from '../lib/backup/memory-backup.mjs'

const commit='a'.repeat(40)
const remote='https://github.com/example/private.git'
const branch='main'
const selected={remote,branch,commit}
const sha=value=>createHash('sha256').update(value).digest('hex')

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nebula-restore-fixture-'))
  let close=()=>{}
  t.after(async()=>{close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3})})
  const live=path.join(dir,'live')
  const source=path.join(dir,'source')
  MemoryDatabase.prepare(live).close()
  MemoryDatabase.prepare(source).close()
  const original=new ProjectMemory(source)
  const workspace=original.management.createWorkspace({name:'恢复后的空间'})
  original.management.createProject({workspace_id:workspace.workspace_id,name:'恢复后的项目',project_type:'product'})
  await fs.writeFile(path.join(source,'README.md'),'源说明\r\n')
  const inputFile=path.join(dir,'input.md')
  await fs.writeFile(inputFile,'恢复验证用归档原件\n')
  original.sourceArchive.save({id:'S000111',version:'v001',title:'原件',files:[{name:'evidence.md',source:inputFile}]})
  original.database.close()
  const snapshot=path.join(dir,'archive-data')
  const manifest=await captureMemoryBackup(source,snapshot)
  await backupGit(snapshot,['init','--initial-branch=main'])
  await fs.writeFile(path.join(snapshot,'.git','info','attributes'),'/** binary\n')
  await backupGit(snapshot,['add','--all'])
  await backupGit(snapshot,['-c','user.name=Restore Test','-c','user.email=test@example.invalid','commit','-m','Backup fixture'])
  const archive=path.join(dir,'fixture.zip')
  execFileSync('git',['-C',snapshot,'archive','--format=zip','--prefix=backup/','-o',archive,'HEAD'])
  const local=new ProjectMemory(live)
  let closed=false
  close=()=>{if(!closed){closed=true;local.database.close()}}
  function service(chosenManifest=manifest){
    return new MemoryRestore(live,local.database.db,{backup:{state:async()=>({settings:{remote,branch}})},transport:{
      async snapshots(){return {remote,branch,items:[{commit}]}},
      async download(_selection,filename){await fs.copyFile(archive,filename);return chosenManifest}
    }})
  }
  return {dir,live,local,service,manifest,close}
}

async function prepare(restore){
  await restore.snapshots(selected)
  const job=await restore.download(selected)
  for(let i=0;i<300;i++){
    const status=restore.status()
    if(status.phase!=='downloading')return status
    await new Promise(resolve=>setTimeout(resolve,15))
  }
  throw Error('Restore download did not complete: '+job.id)
}

test('restore into an empty database keeps checksum-verified originals and reconnects after switching',async t=>{
  const {live,service,manifest,close}=await fixture(t)
  const restore=service()
  const state=await prepare(restore)
  assert.equal(state.phase,'ready')
  assert.equal(state.existing,false)
  assert.equal(state.counts.projects,1)
  assert.throws(()=>restore.prepareApply({id:state.id},8898,()=>{}),/MCP/)
  let ticket
  const queued=restore.prepareApply({id:state.id,clients_closed:true},8898,job=>{ticket=job})
  assert.equal(queued.phase,'switching')
  close()
  assert.equal(await switchMemoryRestore(ticket,{start:()=>({}),isReady:async()=>true,stop:async()=>{}}),true)
  assert.equal(readRestoreReport(live).commit,commit)
  assert.equal(inspectRestoredDatabase(live,manifest).projects,1)
  const reopened=new ProjectMemory(live)
  try {
    const restoredFile=reopened.sourceArchive.file('source-archive:S000111:v001','0')
    const bytes=await fs.readFile(restoredFile.path)
    assert.equal(bytes.toString(),'恢复验证用归档原件\n')
    assert.equal(sha(bytes),restoredFile.sha256)
  } finally {reopened.database.close()}
  assert.equal(sha(await fs.readFile(path.join(live,'README.md'))),manifest.files.find(file=>file.path==='README.md').sha256)
  await assert.rejects(fs.stat(restorePaths(live).lock),{code:'ENOENT'})
})

test('a nonempty database requires explicit confirmation and a failed restart returns the original data',async t=>{
  const {live,local,service,close}=await fixture(t)
  local.management.createWorkspace({name:'换机前已有的空间'})
  await fs.writeFile(path.join(live,'before.md'),'原数据')
  const restore=service()
  const state=await prepare(restore)
  assert.equal(state.existing,true)
  assert.throws(()=>restore.prepareApply({id:state.id,clients_closed:true},8898,()=>{}),/已有数据/)
  let ticket
  restore.prepareApply({id:state.id,clients_closed:true,replace_existing:true},8898,job=>{ticket=job})
  close()
  let calls=0
  assert.equal(await switchMemoryRestore(ticket,{
    start:()=>({}),isReady:async()=>++calls>1,stop:async()=>{}
  }),false)
  assert.equal(readRestoreReport(live).phase,'failed')
  assert.equal(await fs.readFile(path.join(live,'before.md'),'utf8'),'原数据')
  const original=new ProjectMemory(live)
  try {assert.ok(original.workspaces().some(space=>space.name==='换机前已有的空间'))}
  finally {original.database.close()}
  await assert.rejects(fs.stat(restorePaths(live).lock),{code:'ENOENT'})
})

test('hash mismatches are rejected before a switch is offered',async t=>{
  const {live,service,manifest}=await fixture(t)
  const incorrect={...manifest,files:manifest.files.map(file=>file.path==='README.md'?{...file,sha256:'0'.repeat(64)}:file)}
  const restore=service(incorrect)
  const state=await prepare(restore)
  assert.equal(state.phase,'failed')
  assert.match(state.error,/校验失败/)
  assert.throws(()=>restore.prepareApply({id:state.id,clients_closed:true},8898,()=>{}),/先完成/)
  await assert.rejects(fs.stat(path.join(live,'README.md')),{code:'ENOENT'})
  await assert.rejects(fs.stat(restorePaths(live).lock),{code:'ENOENT'})
})

test('the first subsequent launch repairs interrupted directory switching from the journal',async t=>{
  const {live,dir,close}=await fixture(t)
  close()
  const stage=await fs.mkdtemp(path.join(dir,'.nebula-restore-'))
  await fs.rename(live,path.join(stage,'previous'))
  await fs.mkdir(live)
  await fs.writeFile(path.join(live,'interrupted.md'),'Staged data')
  const id=randomUUID()
  await fs.writeFile(restorePaths(live).lock,JSON.stringify({id,root:live,stage,commit,parent_pid:0,worker_pid:0}))
  const {enforceRestoreStartup}=await import('../lib/backup/restore-journal.mjs')
  assert.equal(enforceRestoreStartup(live),live)
  assert.equal(readRestoreReport(live).phase,'failed')
  await fs.access(path.join(live,'nebula.sqlite3'))
  await fs.access(path.join(stage,'failed','interrupted.md'))
})

test('restore uses only the saved backup target and rejects a selection after that target changes',async()=>{
  let settings={remote:'',branch:'main'}
  const restore=new MemoryRestore('',null,{backup:{state:async()=>({settings})},transport:{
    async snapshots(url,ref){return {remote:url,branch:ref,items:[{commit}]}}
  }})
  await assert.rejects(restore.snapshots(),/先在备份设置中保存/)
  settings={remote,branch}
  const snapshots=await restore.snapshots({remote:'https://github.com/example/other.git',branch:'other'})
  assert.equal(snapshots.remote,remote)
  assert.equal(snapshots.branch,branch)
  settings={remote,branch:'another-branch'}
  await assert.rejects(restore.download({commit}),/重新查询/)
})

test('backup settings and restore HTTP resources enforce origin, job identity and switch availability',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'nebula-backup-routes-'))
  const root=path.join(temp,'data'),directory=path.join(temp,'backup')
  const old=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=root
  MemoryDatabase.prepare(root).close()
  const {activateSqliteProjectMemory}=await import('../lib/project-memory-http.mjs')
  const {MemoryNebulaServer}=await import('../lib/runtime/index.mjs')
  const service=activateSqliteProjectMemory()
  service.backup=new MemoryBackup(root,service.database.db,{stateDirectory:path.join(temp,'state'),defaultDirectory:directory})
  service.restore=new MemoryRestore(root,service.database.db,{backup:service.backup})
  const panel=Object.create(MemoryNebulaServer.prototype)
  panel.cfg={dataDir:root}
  panel.currentState=async()=>({ready:true})
  const server=http.createServer((req,res)=>panel.handle(req,res))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    service.database.close()
    if(old===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=old
    await fs.rm(temp,{recursive:true,force:true,maxRetries:3})
  })
  const origin='http://127.0.0.1:'+server.address().port
  const request=(method,endpoint,body,web=true)=>fetch(origin+endpoint,{method,
    headers:{...(web?{origin,'sec-fetch-site':'same-origin'}:{}),...(body?{'content-type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})})
  assert.equal((await request('PATCH','/api/settings/backup',{auto_backup:true},false)).status,403)
  const saved=await request('PATCH','/api/settings/backup',{auto_backup:true})
  assert.equal(saved.status,200,await saved.clone().text())
  assert.equal((await saved.json()).settings.directory,directory)
  assert.equal((await request('POST','/api/settings/backup',{auto_backup:false})).status,405)
  service.restore.job={id:'restore-1',phase:'failed'}
  assert.equal((await request('DELETE','/api/restores/restore-1',{id:'another'})).status,400)
  assert.equal((await request('DELETE','/api/restores/restore-1')).status,200)
  assert.equal((await (await request('GET','/api/restores/status')).json()).phase,'idle')
  panel.restoreClosing=true
  for(const [method,endpoint,status] of [
    ['GET','/healthz',200],['GET','/api/restores/status',200],
    ['POST','/api/restores/status',503],['GET','/api/settings/memory-backup/restore',503],
    ['GET','/api/settings/backup',503],['POST','/api/restores/restore-1/apply',503]
  ]) assert.equal((await request(method,endpoint)).status,status)
})

test('latest backup uses the first available snapshot and waits for separate restore confirmation',async()=>{
  const {runInNewContext}=await import('node:vm')
  const html=await fs.readFile(new URL('../web/settings/memory-settings.html',import.meta.url),'utf8')
  assert.match(html,/<button[^>]+id="restore-latest"[^>]*>下载并校验最新备份<\/button>/)
  const events=new Map(), elements=new Map(), requests=[]
  const node=id=>{
    if (!elements.has(id)) elements.set(id,{
      addEventListener:(kind,handler)=>events.set(id+':'+kind,handler),
      replaceChildren(...options){this.value=options[0]?.value ?? ''},
    })
    return elements.get(id)
  }
  const backupState={settings:{remote,branch}}
  const saved={remote,branch}
  const code=html.slice(html.indexOf('let restoreState,'),html.lastIndexOf('</script>'))
  const latest='a'.repeat(40), earlier='b'.repeat(40)
  let listError=false
  const checked={phase:'ready',can_apply:true,existing:false}
  const context=runInNewContext(code+'\n;({showRestore,loadRestore})',{
    byId:node,backupState,backupPanel:{hidden:false},backupForm:node('form'),
    backupFields:key=>({value:saved[key]}),report:()=>{},
    Option:class{constructor(_label,value){this.value=value}},
    setTimeout:()=>0,clearTimeout:()=>{},
    async api(key,input){
      requests.push({key,commit:input?.body?.commit})
      if(key==='backup-restore-snapshots'){
        if(listError) throw new Error('snapshot list unavailable')
        return {items:[{commit:latest,files:2,bytes:12},{commit:earlier,files:1,bytes:8}]}
      }
      return checked
    }
  })
  context.showRestore()
  assert.equal(node('restore-latest').disabled,false)
  saved.branch='unsubmitted'
  events.get('form:input')()
  assert.equal(node('restore-latest').disabled,true)
  saved.branch=branch
  events.get('form:input')()
  listError=true
  await events.get('restore-latest:click')()
  assert.deepEqual(requests.map(x=>x.key),['backup-restore-snapshots'])
  listError=false
  requests.length=0
  await events.get('restore-latest:click')()
  assert.deepEqual(requests.map(x=>x.key),['backup-restore-snapshots','backup-restore-download','backup-restore-status'])
  assert.equal(requests[1].commit,latest)
  assert.equal(node('restore-commit').value,latest)
  assert.equal(node('restore-confirm').hidden,false)
  assert.equal(node('restore-apply').disabled,true)
  node('restore-clients').checked=true
  events.get('restore-clients:change')()
  assert.equal(node('restore-apply').disabled,false)
  assert(!requests.some(x=>x.key==='backup-restore-apply'))
})
