import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { defaultBackupDirectory, MemoryBackup, nextBackupDelay } from '../lib/backup/memory-backup.mjs'
import { backupGit, publishBackupCommit, saveKnowledgeCommit } from '../lib/backup/backup-git.mjs'
import { verifyRootSnapshot } from '../lib/backup/backup-root.mjs'
import { backupHash, backupManifest, readBackupRevision } from '../lib/backup/backup-snapshot.mjs'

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
  const patched=await backup.configure({auto_backup:false})
  assert.deepEqual(patched.settings,{...first.settings,auto_backup:false})
  await assert.rejects(backup.configure({unexpected:true}),/可修改/)
  await backup.configure({auto_backup:true})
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
  await assert.rejects(fs.stat(path.join(directory,backupManifest)),{code:'ENOENT'})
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
  for (const file of ['BACKUP.md','.gitattributes',backupManifest]) {
    await assert.rejects(fs.stat(path.join(directory,file)),{code:'ENOENT'})
  }
  const clone = path.join(temp,'clone')
  await backupGit(temp,['-c','core.autocrlf=false','clone','--quiet',remote,clone])
  const { readBackupCommit } = await import('../lib/backup/backup-git.mjs')
  const manifest = await readBackupCommit(clone,'HEAD')
  assert.equal(manifest.format,3)
  await verifyRootSnapshot(clone,manifest)
  assert.deepEqual(await fs.readFile(path.join(clone,'docs','manual.md')),Buffer.from('文档一\r\n'))
  const reconnect = new MemoryBackup(root,db,{stateDirectory:path.join(temp,'new-machine')})
  await reconnect.configure({directory:clone,git:true,remote:'',branch:'main',auto_backup:false,auto_push:false})
  await reconnect.start('backup')
  assert.equal((await reconnect.status()).local_commit,second.local_commit)
  assert.equal((await reconnect.status()).error,null)
  assert.match(await fs.readFile(path.join(clone,'.git','info','attributes'),'utf8'),/working-tree-encoding/)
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
  await assert.rejects(fs.stat(path.join(directory,'BACKUP.md')),{code:'ENOENT'})
  assert.equal(await backupGit(directory,['show','HEAD^:README.md']),original.trimEnd())
  assert.deepEqual(await fs.readFile(path.join(directory,'README.md')),Buffer.from('# Source README\r\n'))
  assert.equal(await fs.readFile(path.join(directory,'scripts','local.txt'),'utf8'),'Keep this unrelated file')
  assert.equal(await backupGit(directory,['rev-parse','HEAD^']),previousCommit)
  assert.equal(await backupGit(directory,['status','--short']),'')
  await assert.rejects(fs.stat(path.join(directory,'snapshot')),{code:'ENOENT'})
})

test('migration retires only the three legacy control files and keeps the manifest in Git',async t=>{
  const {root,directory,backup} = await fixture(t)
  await backup.initialize({directory,name:'Nebula Tests',email:'tests@example.invalid'})
  await fs.writeFile(path.join(root,'README.md'),'# Shared guide\r\n')
  for (const name of ['nebula.sqlite3','README.md']) await fs.copyFile(path.join(root,name),path.join(directory,name))
  await fs.writeFile(path.join(directory,'BACKUP.md'),'# 星域备份说明\n\n请参见 README.md。\n')
  await fs.writeFile(path.join(directory,'.gitattributes'),'# BEGIN NEBULA BACKUP PATHS\n/README.md binary\n# END NEBULA BACKUP PATHS\n')
  const files = await Promise.all(['README.md','nebula.sqlite3'].map(async name=>{
    const file=path.join(directory,name)
    return {path:name,size:(await fs.stat(file)).size,sha256:await backupHash(file)}
  }))
  await fs.writeFile(path.join(directory,backupManifest),JSON.stringify({format:2,files,directories:[]}))
  await backupGit(directory,['add','--all'])
  await backupGit(directory,['commit','-m','Legacy root backup'])
  await backup.configure({directory,git:true,auto_backup:false,auto_push:false,remote:'',branch:'main'})
  await backup.start('backup')
  assert.equal((await backup.status()).error,null)
  assert.deepEqual((await fs.readdir(directory)).toSorted(),['.git','README.md','nebula.sqlite3'].toSorted())
  const {readBackupCommit}=await import('../lib/backup/backup-git.mjs')
  const latest=await readBackupCommit(directory,'HEAD')
  assert.equal(latest.format,3)
  await verifyRootSnapshot(directory,latest)
  assert.equal((await readBackupCommit(directory,'HEAD^')).format,2)
})

test('split Git backs up one scheduled snapshot after 12:00, exports meaningful changes and retries the same commit', async t => {
  let clock = '2026-12-12T03:59:00Z' // December 12, 11:59 in Beijing.
  assert.equal(nextBackupDelay(Date.parse(clock)),60_000)
  let failedBranch = 'backup/daily'
  let remote
  const options = {
    now: () => new Date(clock),
    verifyPrivate: async () => {},
    publish: async (directory, url, branch, verify) => {
      if (branch === failedBranch) throw new Error('模拟推送失败')
      return publishBackupCommit(directory, remote, branch, verify)
    },
  }
  const {root,temp,directory,db,dbProject,backup} = await fixture(t,options)
  remote = path.join(temp,'remote')
  await fs.mkdir(remote)
  await backupGit(remote,['init','--bare','--initial-branch=main'])
  await fs.mkdir(directory)
  await backupGit(directory,['init','--initial-branch=backup/daily'])
  await backupGit(directory,['config','user.name','Nebula Tests'])
  await backupGit(directory,['config','user.email','tests@example.invalid'])
  await backup.configure({directory,git:true,auto_backup:true,auto_push:true,remote:sampleRemote,branch:'backup/daily'})
  const source = path.join(root,'example.txt')
  await fs.writeFile(source,'source bytes')
  dbProject.sourceArchive.save({id:'S000321',version:'v001',title:'验收原件',files:[{name:'原件.txt',source}]})
  await fs.unlink(source)
  const saved = dbProject.sourceArchive.savePersonalKnowledge({title:'验收知识',text:'第一版说明'})
  db.exec("INSERT INTO memory_relations(position,value) VALUES (1,'{\"from\":\"a\",\"to\":\"b\",\"type\":\"related\"}')")
  await backup.start('auto')
  const before = await backup.status()
  assert.match(before.local_commit,/^[a-f0-9]{40}$/)
  assert.match(before.error,/模拟推送失败/)
  const firstKnowledge = await backupGit(remote,['rev-parse','refs/heads/knowledge'])
  const contents = (await backupGit(remote,['ls-tree','-r','--name-only','knowledge'])).split(/\r?\n/)
  const entry = contents.find(name=>name.startsWith('entries/'))
  assert.match(await backupGit(remote,['show','knowledge:'+entry]),/第一版说明/)
  assert.match(await backupGit(remote,['show','knowledge:sources.jsonl']),/S000321/)
  assert.match(await backupGit(remote,['show','knowledge:relations.jsonl']),/"relation"/)
  assert.ok(contents.every(name=>name===entry || ['profiles.jsonl','relations.jsonl','sources.jsonl'].includes(name)))

  db.prepare("UPDATE source_archives SET updated_at=? WHERE id=?").run('2026-12-13T01:57:00Z',saved.id.split(':')[1])
  db.prepare("INSERT INTO app_settings(kind,key,value) VALUES ('settings','qa','1')").run()
  dbProject.searchHistory.record({operation:'overview-search',client:'web',query:'仅运行日志',
    hits:[],scope:{kind:'personal'}})
  const restarted = new MemoryBackup(root,db,{stateDirectory:path.join(temp,'state'),...options})
  failedBranch = null
  await restarted.start('auto')
  assert.equal((await restarted.status()).pushed_commit,before.local_commit)
  assert.equal(await backupGit(remote,['rev-parse','refs/heads/knowledge']),firstKnowledge)

  db.prepare("UPDATE source_archives SET body=? WHERE id=?").run('第二版说明',saved.id.split(':')[1])
  db.prepare("UPDATE memory_relations SET value=? WHERE position=1").run(JSON.stringify({from:'a',to:'b',type:'update'}))
  clock = '2026-12-12T04:05:00Z'
  await restarted.start('auto')
  const second=await restarted.status()
  assert.equal(second.error,null)
  assert.notEqual(second.pushed_commit,before.local_commit)
  assert.equal(await backupGit(remote,['rev-list','--count','refs/heads/backup/daily']),'2')
  assert.equal(await backupGit(remote,['rev-list','--count','refs/heads/knowledge']),'2')
  const difference=await backupGit(remote,['diff','knowledge~1','knowledge','--',entry,'relations.jsonl'])
  assert.match(difference,/-.*第一版说明/)
  assert.match(difference,/\+.*第二版说明/)
  assert.match(difference,/\+.*update/)
  await restarted.start('auto')
  assert.equal((await restarted.status()).pushed_commit,second.pushed_commit)

  clock = '2026-12-13T04:00:00Z'
  await restarted.start('auto')
  const third = await restarted.status()
  assert.equal(third.error,null)
  assert.notEqual(third.pushed_commit,second.pushed_commit)
  assert.equal(await backupGit(remote,['rev-list','--count','refs/heads/backup/daily']),'3')
  assert.equal(await backupGit(remote,['rev-list','--count','refs/heads/knowledge']),'2')

  const clone=path.join(temp,'downloaded')
  await backupGit(temp,['-c','core.autocrlf=false','clone','--quiet','--single-branch','--branch','backup/daily',remote,clone])
  const {readBackupCommit}=await import('../lib/backup/backup-git.mjs')
  const {inspectRestoredDatabase}=await import('../lib/backup/restore-archive.mjs')
  for (const commit of [second.pushed_commit,before.local_commit]) {
    await backupGit(clone,['checkout','--quiet','--detach',commit])
    const manifest=await readBackupCommit(clone,commit)
    await verifyRootSnapshot(clone,manifest)
    assert.doesNotThrow(()=>inspectRestoredDatabase(clone,manifest))
    const isolated=new ProjectMemory(clone)
    try {
      assert.match(isolated.sourceArchive.document(saved.id).text,/第[一二]版说明/)
      assert.equal(await fs.readFile(isolated.sourceArchive.file('source-archive:S000321:v001','0').path,'utf8'),'source bytes')
    } finally { isolated.database.close() }
  }
  await fs.writeFile(path.join(clone,'sources','S000321','v001','0'),'corrupted')
  await assert.rejects(verifyRootSnapshot(clone,await readBackupCommit(clone)),/校验失败/)
})

test('knowledge Markdown migration preserves old commits, writes sentence diffs and retries a mixed push',async t=>{
  const {temp,directory} = await fixture(t)
  const remote = path.join(temp,'remote')
  await fs.mkdir(remote)
  await fs.mkdir(directory)
  await backupGit(remote,['init','--bare','--initial-branch=main'])
  await backupGit(directory,['init','--initial-branch=backup/daily'])
  await backupGit(directory,['config','user.name','Nebula Tests'])
  await backupGit(directory,['config','user.email','tests@example.invalid'])

  const key = ['stable-entry',null,null,null,null]
  const filename = 'entries/stable-entry.md'
  const fence = ['```md','    ```','段内文本。原样保留。','```'].join('\n')
  const inlineCode = '`示例\n段内文本。原样保留。\n结束`'
  const original = '第一句。原来分页。最后一句。\n\n- **列表** 保留这句。原来一次一页。\n\n'+fence+'\n\n'+inlineCode+'\n\n| 列名 | 值 |\n| --- | --- |\n| 原句。表格保持。 | 是 |'
  const revised = original.replace('原来分页。','现在整表滚动。').replace('原来一次一页。','现在固定表头。')
  const serialize = (title,body,extras=[])=>[{kind:'knowledge',key,title,body,status:'published',record:{scope:'personal'}},...extras].map(row=>JSON.stringify(row)).join('\n')+'\n'
  const oldHead = async (content,parent) => {
    const blob = await backupGit(directory,['hash-object','-w','--stdin'],{input:content})
    const tree = await backupGit(directory,['mktree'],{input:'100644 blob '+blob+'\tknowledge.jsonl\n'})
    const commit = await backupGit(directory,['commit-tree',tree,...(parent?['-p',parent]:[]),'-F','-'],{input:'旧知识导出\n\nNebula-Knowledge: 1\n'})
    await backupGit(directory,['update-ref','refs/heads/knowledge',commit])
    return commit
  }
  const old = await oldHead(serialize('旧标题',original))
  const pending = await oldHead(serialize('Current sample title',original),old)
  const records = [{kind:'archive',key:['archive-id','v007',null,null,null],title:'报告.html'},
    {kind:'source',key:['archive-id','v007',0,null,null],name:'报告.html',size:42,sha256:'a'.repeat(64)}]
  const current = serialize('Current sample title',revised,records)
  const head = await saveKnowledgeCommit(directory,current)
  const baseline = await backupGit(directory,['rev-parse',head+'^'])
  assert.equal(await backupGit(directory,['rev-parse',baseline+'^']),pending)
  assert.equal(await backupGit(directory,['rev-parse',pending+'^']),old)
  assert.equal(await backupGit(directory,['show',pending+':knowledge.jsonl']),serialize('Current sample title',original).trimEnd())
  assert.equal(await saveKnowledgeCommit(directory,serialize('Current sample title',revised,records.toReversed())),head)
  const markdown = await backupGit(directory,['show',head+':'+filename])
  assert.ok(markdown.includes('# Current sample title'))
  assert.ok(markdown.includes(fence))
  assert.ok(markdown.includes(inlineCode))
  assert.ok(markdown.includes('| 原句。表格保持。 | 是 |'))
  const diff = await backupGit(directory,['diff',baseline,head,'--',filename])
  assert.match(diff,/^-原来分页。$/m)
  assert.match(diff,/^\+现在整表滚动。$/m)
  assert.match(diff,/^-  原来一次一页。$/m)
  assert.match(diff,/^\+  现在固定表头。$/m)
  assert.doesNotMatch(diff,/^[+-].*(第一句|段内文本|表格保持)/m)
  assert.match(await backupGit(directory,['show',head+':sources.jsonl']),/"v007".*"报告\.html"/)
  const renamed = await saveKnowledgeCommit(directory,serialize('换个标题',revised,records))
  assert.equal(await backupGit(directory,['diff','--name-status',head,renamed]),'M\t'+filename)

  await assert.rejects(publishBackupCommit(directory,remote,'knowledge',async()=>{throw Error('模拟推送中断')}),/模拟推送中断/)
  assert.equal(await backupGit(remote,['rev-parse','--verify','refs/heads/knowledge'],{allowFailure:true}),null)
  assert.equal(await publishBackupCommit(directory,remote,'knowledge',async()=>{}),renamed)
  assert.equal(await backupGit(remote,['rev-parse','refs/heads/knowledge']),renamed)

  const prohibited = await backupGit(directory,['hash-object','-w','--stdin'],{input:'private snapshot'})
  const badTree = await backupGit(directory,['mktree'],{input:'100644 blob '+prohibited+'\tnebula.sqlite3\n'})
  const invalid = await backupGit(directory,['commit-tree',badTree,'-p',renamed,'-F','-'],{input:'伪造导出\n\nNebula-Knowledge: 2\n'})
  await backupGit(directory,['update-ref','refs/heads/knowledge',invalid])
  await assert.rejects(publishBackupCommit(directory,remote,'knowledge',async()=>{}),/非知识/)
  assert.equal(await backupGit(remote,['rev-parse','refs/heads/knowledge']),renamed)
})
