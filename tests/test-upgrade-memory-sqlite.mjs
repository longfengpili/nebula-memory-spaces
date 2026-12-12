
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SourceArchive } from '../lib/storage/source-archive.mjs'

function oldDatabase(t, { unknown=false, sources=true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-upgrade-test-'))
  const source = path.join(root,'old')
  const target = path.join(root,'new')
  fs.mkdirSync(source)
  const db = new DatabaseSync(path.join(source,'nebula.sqlite3'))
  db.exec(`
    CREATE TABLE workspace_registry (id TEXT PRIMARY KEY);
    CREATE TABLE configuration_records (kind TEXT,owner TEXT,key TEXT,value TEXT,PRIMARY KEY(kind,owner,key));
    CREATE TABLE memory_entries (id TEXT PRIMARY KEY,owner_level TEXT,entry_type TEXT,
      workspace_id TEXT REFERENCES workspace_registry(id),project_id TEXT,context_id TEXT,
      title TEXT,body TEXT,status TEXT,updated_at TEXT,attributes TEXT);
    INSERT INTO workspace_registry VALUES ('studio');
    INSERT INTO memory_entries VALUES ('["studio","note"]','workspace','memory','studio',NULL,NULL,
      '样本','保留正文','published','2026-11-29','{"record":{"id":"note"}}');
  `)
  const records = [
    ['workspaces','','studio',{ schema_version:1,workspace_id:'studio',name:'旧名',storage:'native' }],
    ['names','','studio',{ name:'新名' }],
    ['attachments','','studio',{ data_agent_root:'platform' }],
    ['bindings','studio','P001_C001',{ project_id:'P001',context_id:'C001',work_directory:'work' }],
    ['search_history','','search1',{ id:'search1',at:'2026-11-29',scope:{ kind:'workspace',workspace_id:'studio' } }],
    ['relations','','edges',[{ from:'note',to:'archived:other',type:'reference' }]],
    ['internal','','index_ready',true]
  ]
  if (unknown) records.push(['future_kind','','unexpected',{ keep:true }])
  for (const [kind,owner,key,value] of records) db.prepare('INSERT INTO configuration_records VALUES (?,?,?,?)').run(kind,owner,key,JSON.stringify(value))
  if (sources) new SourceArchive(source, db).savePersonalKnowledge({ title:'来源',text:'原始资料',original:{
    filename:'original.pdf',base64:'JVBERi0xLjQK',
    sha256:createHash('sha256').update(Buffer.from('JVBERi0xLjQK','base64')).digest('hex') } })
  db.close()
  return { source,target }
}

const upgrade = (source,target)=>spawnSync(process.execPath,
  [fileURLToPath(new URL('../scripts/upgrade-memory-sqlite.mjs',import.meta.url)),
    '--source',source,'--destination',target],{ encoding:'utf8' })

test('副本迁移保留旧主键、全部来源与引用，新库可全文搜索', t=>{
  const { source,target } = oldDatabase(t)
  const result = upgrade(source,target)
  assert.equal(result.status,0,result.stderr)
  const summary = JSON.parse(result.stdout)
  assert.equal(summary.memories,1)
  assert.equal(summary.source_files,1)
  assert.equal(summary.integrity_check,'ok')
  assert.equal(summary.foreign_key_violations,0)
  const db = MemoryDatabase.open(target)
  t.after(()=>db.close())
  assert.equal(db.memory('["studio","note"]').record_id,'note')
  assert.deepEqual([...db.textCandidates(['保留正文'],'studio')],['["studio","note"]'])
  assert.equal(db.readRecord('workspaces','','studio').name,'新名')
  assert.equal(db.readRecord('workspaces','','studio').data_agent_root,'platform')
  assert.equal(db.readRecord('bindings','studio','P001_C001').work_directory,'work')
  assert.equal(db.readRecord('search_history','','search1').scope.workspace_id,'studio')
  assert.equal(db.readRecord('relations','','edges')[0].to,'archived:other')
  assert.throws(()=>MemoryDatabase.open(source),/升级|旧版星域 SQLite/)
})

test('未知的旧类别让迁移停止，旧快照仍保留', t=>{
  const { source,target } = oldDatabase(t,{ unknown:true })
  const result = upgrade(source,target)
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/future_kind/)
  assert.equal(fs.existsSync(target),false)
  const db = new DatabaseSync(path.join(source,'nebula.sqlite3'),{ readOnly:true })
  t.after(()=>db.close())
  assert.equal(db.prepare("SELECT count(*) AS n FROM configuration_records WHERE kind='future_kind'").get().n,1)
})

test('没有归档表的旧库可升级为空归档', t=>{
  const { source,target } = oldDatabase(t,{ sources:false })
  const result = upgrade(source,target)
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).source_files,0)
  const db = MemoryDatabase.open(target)
  t.after(()=>db.close())
  assert.equal(db.memory('["studio","note"]').record_id,'note')
})
