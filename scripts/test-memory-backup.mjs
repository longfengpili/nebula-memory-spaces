import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { defaultBackupDirectory, MemoryBackup } from '../lib/memory-backup.mjs'
import { backupGit, publishBackupCommit } from '../lib/backup-git.mjs'
import { backupHash, backupManifest, readBackupRevision } from '../lib/backup-snapshot.mjs'

const sampleRemote = 'https://github.com/example/private-memory.git'

async function fixture(t,options={}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'nebula-backup-test-'))
  const root = path.join(temp,'live')
  const directory = path.join(temp,'backup')
  MemoryDatabase.prepare(root).close()
  const dbProject = new ProjectMemory(root)
  assert.ok(dbProject.database)
  const db = dbProject.database.db
  t.after(async()=>{dbProject.database.close();await fs.rm(temp,{recursive:true,force:true})})
  const backup = new MemoryBackup(root,db,{stateDirectory:path.join(temp,'state'),...options})
  return {temp,root,directory,db,dbProject,backup}
}

test('backup defaults are opt-in and the chosen directory copies documents, dotfiles and a restorable database',async t=>{
  const {root,directory,db,dbProject,backup} = await fixture(t)
  const defaults = (await backup.status()).settings
  assert.equal(defaults.directory,defaultBackupDirectory)
  assert.equal(path.basename(defaults.directory),'nebula-memory-data')
  assert.equal(await backup.destination('../nebula-memory-data'),await backup.destination(defaults.directory))
  assert.equal(defaults.auto_backup,false)
  assert.equal(defaults.auto_push,false)
  await assert.rejects(backup.configure({...defaults,directory:root}),/独立/)
  await fs.mkdir(path.join(root,'docs','empty'),{recursive:true})
  await fs.writeFile(path.join(root,'README.md'),'原始说明\r\n')
  await fs.writeFile(path.join(root,'docs','口径.md'),'口径\r\n')
  await fs.writeFile(path.join(root,'.marker'),'标记')
  await backup.configure({...defaults,directory,auto_backup:true})
  await backup.start('auto')
  const first = await backup.status()
  assert.equal(first.error,null)
  assert.equal(first.pending_backup,false)
  assert.equal(first.snapshot_path,directory)
  await assert.rejects(fs.stat(path.join(directory,'snapshot')),{code:'ENOENT'})
  assert.deepEqual(await fs.readFile(path.join(directory,'README.md')),Buffer.from('原始说明\r\n'))
  assert.equal(await fs.readFile(path.join(directory,'.marker'),'utf8'),'标记')
  assert.ok((await fs.stat(path.join(directory,'docs','empty'))).isDirectory())
  const revision = readBackupRevision(db)
  assert.throws(()=>dbProject.database.transaction(()=>{
    dbProject.management.createWorkspace({name:'应当回滚'})
    throw new Error('rollback')
  }),/rollback/)
  assert.equal(readBackupRevision(db),revision)
  dbProject.searchHistory.record({operation:'overview-search',client:'web',query:'日报',
    hits:[],scope:{kind:'personal'}})
  assert.equal(readBackupRevision(db),revision)
  await backup.start('auto')
  assert.equal((await backup.status()).backup_at,first.backup_at)
  await fs.writeFile(path.join(root,'docs','口径.md'),'文档单独更新')
  await backup.start('auto')
  assert.equal((await backup.status()).error,null)
  assert.equal(await fs.readFile(path.join(directory,'docs','口径.md'),'utf8'),'文档单独更新')
  assert.notEqual((await backup.status()).backup_at,first.backup_at)
  const inputDocument = path.join(root,'unregistered-source.md')
  await fs.writeFile(inputDocument,'待归档内容')
  dbProject.sourceArchive.save({id:'S000321',version:'v001',title:'备份测试原件',
    files:[{name:'原件.md',source:inputDocument}]})
  dbProject.management.createWorkspace({name:'验收空间'})
  await backup.start('auto')
  assert.equal((await backup.status()).error,null)
  const snapshot = directory
  assert.equal(await fs.readFile(path.join(snapshot,'docs','口径.md'),'utf8'),'文档单独更新')
  assert.equal(await fs.readFile(path.join(snapshot,'sources','S000321','v001','0'),'utf8'),'待归档内容')
  const saved = new DatabaseSync(path.join(snapshot,'nebula.sqlite3'),{readOnly:true})
  try {
    assert.equal(saved.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(readBackupRevision(saved),readBackupRevision(db))
  } finally {saved.close()}
})

test('local Git commit survives failed push and existing commit can be pushed after restart',async t=>{
  let offline = true
  let remote
  const options = {
    verifyPrivate:async()=>{},
    publish:async(directory,url,branch,verify)=>{
      assert.equal(url,sampleRemote)
      if (offline) throw new Error('模拟断网')
      return publishBackupCommit(directory,remote,branch,verify)
    }
  }
  const {root,temp,directory,db,dbProject,backup} = await fixture(t,options)
  remote = path.join(temp,'remote')
  await fs.mkdir(remote)
  await backupGit(remote,['init','--bare','--initial-branch=main'])
  const found = await backup.initialize({directory,name:'Nebula Tests',email:'tests@example.invalid'})
  assert.equal(found.repository.branch,'main')
  await backup.configure({directory,git:true,auto_backup:false,auto_push:false,remote:sampleRemote,branch:'main'})
  await fs.mkdir(path.join(root,'docs'))
  await fs.writeFile(path.join(root,'docs','manual.md'),'文档一\r\n')
  await backup.start('backup-push')
  const failed = await backup.status()
  assert.equal(failed.pending_push,true)
  assert.match(failed.error,/断网/)
  assert.match(failed.local_commit,/^[0-9a-f]{40}$/)
  assert.equal(await backupGit(directory,['rev-parse','HEAD']),failed.local_commit)
  assert.equal(await backupGit(directory,['show','HEAD:docs/manual.md']),'文档一')
  const restarted = new MemoryBackup(root,db,{stateDirectory:path.join(temp,'state'),...options})
  await restarted.configure({directory,git:true,auto_backup:false,auto_push:true,remote:sampleRemote,branch:'main'})
  offline = false
  await restarted.start('auto')
  const pushed = await restarted.status()
  assert.equal(pushed.error,null)
  assert.equal(pushed.pushed_commit,failed.local_commit)
  assert.equal(await backupGit(remote,['rev-parse','main']),failed.local_commit)
  dbProject.management.createWorkspace({name:'第二次变更'})
  await restarted.start('backup-push')
  const second = await restarted.status()
  assert.equal(second.error,null)
  assert.notEqual(second.local_commit,failed.local_commit)
  assert.equal(await backupGit(remote,['rev-parse','main']),second.local_commit)
})

test('existing Git backup moves its instructions, verifies the root and retires only the duplicate snapshot',async t=>{
  const {root,directory,backup} = await fixture(t)
  await backup.initialize({directory,name:'Nebula Tests',email:'tests@example.invalid'})
  await fs.mkdir(path.join(directory,'snapshot'),{recursive:true})
  await fs.mkdir(path.join(directory,'scripts'))
  await fs.writeFile(path.join(directory,'scripts','local.txt'),'Keep this unrelated file')
  const original = '# Previous backup instructions\n\nPrivate historical explanation.\n'
  await fs.writeFile(path.join(directory,'README.md'),original)
  await fs.writeFile(path.join(directory,'.gitattributes'),'/README.md text eol=lf\n/snapshot/** binary -filter -ident -working-tree-encoding\n')
  await fs.writeFile(path.join(root,'README.md'),'# Source README\r\n')
  const previousDatabase = path.join(directory,'snapshot','nebula.sqlite3')
  await fs.copyFile(path.join(root,'nebula.sqlite3'),previousDatabase)
  await fs.copyFile(previousDatabase,path.join(directory,'nebula.sqlite3'))
  await backupGit(directory,['config','core.autocrlf','true'])
  for (const folder of [root,directory,path.join(directory,'snapshot')]) {
    await fs.mkdir(path.join(folder,'docs'))
    await fs.writeFile(path.join(folder,'docs','dictionary.md'),'# Dictionary\n\nField definitions.\n')
  }
  await fs.writeFile(path.join(directory,backupManifest),JSON.stringify({format:1,files:await Promise.all(
    ['nebula.sqlite3','docs/dictionary.md'].map(async name=>{
      const file = path.join(directory,'snapshot',name)
      return {path:name,size:(await fs.stat(file)).size,sha256:await backupHash(file)}
    })),directories:['docs']}))
  await backupGit(directory,['add','--all'])
  await backupGit(directory,['commit','-m','Old snapshot'])
  const previousCommit = await backupGit(directory,['rev-parse','HEAD'])
  await backup.configure({directory,git:true,auto_backup:false,auto_push:false,remote:'',branch:'main'})
  await backup.start('backup')
  const result = await backup.status()
  assert.equal(result.error,null)
  assert.equal(result.snapshot_path,directory)
  assert.ok((await fs.readFile(path.join(directory,'BACKUP.md'),'utf8')).replaceAll('\r\n','\n').includes(original))
  assert.deepEqual(await fs.readFile(path.join(directory,'README.md')),Buffer.from('# Source README\r\n'))
  assert.equal(await fs.readFile(path.join(directory,'scripts','local.txt'),'utf8'),'Keep this unrelated file')
  assert.equal(await backupGit(directory,['rev-parse','HEAD^']),previousCommit)
  assert.equal(await backupGit(directory,['status','--short']),'')
  await assert.rejects(fs.stat(path.join(directory,'snapshot')),{code:'ENOENT'})
})
