import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'

test('画像正文、选用状态和检索标记各有唯一存储位置', () => {
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  database.registerWorkspace('studio')
  database.putMemory({ id:'profile', owner_level:'personal', entry_type:'profile', title:'偏好',
    body:'先给结论', status:'published' })
  database.writeRecord('profile_selections','personal','profile',{ id:'profile', enabled:true })
  database.writeRecord('personal_profile_revisions','profile','000001',{ body:'旧正文' })
  const entry = { id:'note', level:'project', project_id:'P001', status:'confirmed',
    title:'漏斗', definition:'口径' }
  database.saveBusiness('studio',{ items:[entry] })
  const selection = { path:'native/note', revision:'r1', aliases:['关卡'], versions:['v2'],
    validity:{from:'2026-11-01'}, project_profile:true, selected_revision:'r1', selected_snapshot:{body:'口径'} }
  database.writeRecord('context_annotations','studio','P001_C001/key',selection)
  database.saveBusiness('studio',{ items:[{...entry,definition:'新口径'}] })
  const db = database.db
  assert.equal(db.prepare('SELECT count(*) AS n FROM profiles').get().n,2)
  assert.equal(db.prepare("SELECT count(*) AS n FROM memory_entries WHERE entry_type='profile'").get().n,0)
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='profile_selections'").get(),undefined)
  assert.equal(db.prepare('SELECT count(*) AS n FROM context_annotations').get().n,0)
  const attributes = JSON.parse(db.prepare("SELECT attributes FROM memory_entries WHERE record_id='note'").get().attributes)
  assert.deepEqual(attributes.retrieval_annotations['P001_C001/key'].aliases,['关卡'])
  assert.equal(attributes.retrieval_annotations['P001_C001/key'].project_profile,undefined)
  assert.deepEqual(database.readRecord('context_annotations','studio','P001_C001/key'),selection)
  assert.equal(database.readRecord('profile_selections','personal','profile').enabled,true)
  assert.equal(database.readRecord('personal_profile_revisions','profile','000001').body,'旧正文')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  database.close()
})


test('v2 事务迁移保留文本画像历史、目录各自的检索标记及旧文件记忆选用', () => {
  const db = new DatabaseSync(':memory:')
  const seed = new MemoryDatabase(db)
  seed.registerWorkspace('studio')
  seed.saveBusiness('studio',{ items:[{ id:'note', level:'project', project_id:'P001', status:'confirmed',
    title:'漏斗', definition:'口径' }] })
  db.exec(`
    DROP TABLE personal_profile_revisions;
    DROP VIEW catalog_entries;
    DROP VIEW authored_profiles;
    DROP TABLE profiles;
    DROP INDEX memory_retrieval_annotations;
    CREATE TABLE profile_selections(scope_key TEXT,entry_ref TEXT,value TEXT,PRIMARY KEY(scope_key,entry_ref));
    CREATE TABLE personal_profile_revisions(profile_id TEXT REFERENCES memory_entries(entry_id),
      revision_key TEXT,value TEXT,PRIMARY KEY(profile_id,revision_key));
    INSERT INTO memory_entries VALUES ('profile','profile','personal','profile',NULL,NULL,NULL,
      '偏好','先给结论','published',NULL,'{}');
    INSERT INTO personal_profile_revisions VALUES ('profile','000001','{"body":"旧正文"}');
    INSERT INTO profile_selections VALUES ('personal','profile','{"id":"profile","enabled":true}');
    PRAGMA user_version=2;
  `)
  const annotations = [
    ['P001_C001/key',{ path:'native/note', revision:'r1', aliases:['关卡'], versions:['v1'], project_profile:true,
      selected_revision:'r1', selected_snapshot:{body:'口径'} }],
    ['P001_C002/key',{ path:'native/note', revision:'r1', aliases:['通过率'], versions:['v2'],
      validity:{from:'2026-11-01'}, project_profile:false }],
    ['P002_C001/key',{ path:'definitions/guide.md', revision:'r2', aliases:['文档'], project_profile:true }]
  ]
  const insert = db.prepare("INSERT INTO context_annotations VALUES ('studio',?,?)")
  for (const [key,value] of annotations) insert.run(key,JSON.stringify(value))
  const database = new MemoryDatabase(db)
  assert.deepEqual(database.records('context_annotations','studio'),annotations)
  assert.equal(db.prepare('SELECT count(*) AS n FROM profiles').get().n,3)
  assert.equal(db.prepare('SELECT count(*) AS n FROM context_annotations').get().n,1)
  assert.equal(database.readRecord('profile_selections','personal','profile').enabled,true)
  assert.equal(database.readRecord('personal_profile_revisions','profile','000001').body,'旧正文')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,3)
  assert.deepEqual(new MemoryDatabase(db).records('context_annotations','studio'),annotations)
  database.close()
})
