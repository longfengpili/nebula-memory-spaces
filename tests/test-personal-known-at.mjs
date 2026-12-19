import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {SourceArchive,deliverySourceId} from '../lib/storage/source-archive.mjs'
import {knownAtPersonalArchives} from '../lib/recall/known-at.mjs'
import {backfillHistoricalDates} from '../lib/recall/history-backfill.mjs'
import {readMemoryHistory} from '../lib/reviews/memory-revision-history.mjs'

function fixture(t) {
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  new SourceArchive('.',database.db)
  return database
}

test('个人原件按归档时间可见，后补摘要按修订时间可见',t=>{
  const {db}=fixture(t)
  db.prepare('INSERT INTO source_archives VALUES (?,?,?,?,?,?,?,?,?,?)').run(
    'demo','v001','用户分组报告','2026-06-10T00:00:00Z','2026-06-10T00:00:00Z',null,null,null,null,null)
  db.prepare('UPDATE source_archives SET chat_summary=?,updated_at=? WHERE id=?').run('分组以首日为准','2026-06-20T00:00:00Z','demo')
  const at=value=>knownAtPersonalArchives({db},{kind:'personal'},value)
  assert.equal(at('2026-06-09T00:00:00Z').pages.length,0)
  const [original]=at('2026-06-15T00:00:00Z').pages
  assert.equal(original.historical_archive_only,true)
  assert.equal(original.definition,'')
  const [summary]=at('2026-06-21T00:00:00Z').pages
  assert.equal(summary.definition,'分组以首日为准')
  assert.equal(summary.revision_id,JSON.stringify(['source-archive:demo:v001','memory',1]))
  db.exec('UPDATE chat_summary_revisions SET changed_at=NULL')
  assert.equal(at('2026-06-21T00:00:00Z').unverified,1)
})

test('后补摘要不改变同一归档版本的知识发布时间与历史链接',t=>{
  const database=fixture(t)
  const {db}=database
  const sourceArchive=new SourceArchive('.',db)
  const rawId='W00000000000000000000000000000001'
  const id='source-archive:'+rawId+':v001'
  db.prepare('INSERT INTO source_archives VALUES (?,?,?,?,?,?,?,?,?,?)').run(
    rawId,'v001','原知识','2026-06-01T00:00:00Z','2026-06-01T00:00:00Z',null,
    JSON.stringify({kind:'published_wiki',status:'published',origin:'test',references:[]}),
    '原知识正文','markdown',null)
  db.prepare('UPDATE source_archives SET chat_summary=?,updated_at=? WHERE id=?').run('后来附上的摘要','2026-06-20T00:00:00Z',rawId)
  const [older]=knownAtPersonalArchives(database,{kind:'personal'},'2026-06-10T00:00:00Z').pages
  assert.equal(older.definition,'原知识正文')
  assert.equal(older.revision_id,JSON.stringify([rawId,'memory',1]))
  const result=readMemoryHistory({database,sourceArchive,assertArchiveVisible:()=>{}},{id,entry:rawId,track:'memory',version:1})
  assert.equal(result.revision.snapshot.body,'原知识正文')
})

test('旧库时间补登须有相同修订的已归档正式回执，重复执行去重',t=>{
  const database=fixture(t)
  const {db}=database
  const scope={workspace_id:'studio',project_id:'p1',context_id:'C001'}
  const entry=JSON.stringify(['studio','entry1'])
  database.registerWorkspace(scope.workspace_id)
  database.putMemory({id:entry,owner_level:'project',entry_type:'memory',status:'published',...scope,title:'口径',
    body:'原文',record:{id:'entry1',scope:'全量',confirmed_at:'2026-06-10T00:00:00Z'}})
  db.prepare('UPDATE memory_revisions SET changed_at=NULL WHERE entry_id=?').run(entry)
  const review='analysis-runs/T1/state.json'
  const report='analysis-runs/T1/report.md'
  const bytes=Buffer.from('已验收的交付')
  const sha=content=>createHash('sha256').update(content).digest('hex')
  const reportHash=sha(bytes)
  const state=Buffer.from(JSON.stringify({task_id:'T1',status:'completed',report:{[report]:reportHash},
    report_review:{status:'passed',reviewer:'验收人',report,fingerprints:{[report]:reportHash}}}))
  const receipt={issued_at:'2026-06-10T00:00:00Z',task_summary:{kind:'formal',task_id:'T1',review_ref:review,
    review_status:'independent_reviewed',deliverables:[report],evidence:[{ref:review,sha256:sha(state)},{ref:report,sha256:reportHash}]},
    outcomes:[{status:'published',memory_id:'business:["studio","native/entry1"]',memory_version:1}]}
  db.prepare('INSERT INTO capture_receipts VALUES (?,?,?,?,?,?,?)').run('studio','p1','C001','formal','T1','fixture',JSON.stringify(receipt))
  assert.equal(backfillHistoricalDates(db).memory_revisions,0)
  const archive=deliverySourceId(scope,'T1','formal')
  db.prepare('INSERT INTO source_archives VALUES (?,?,?,?,?,?,?,?,?,?)').run(
    archive,'v001','凭证','2026-06-10T00:00:00Z','2026-06-10T00:00:00Z',JSON.stringify(scope),null,null,null,null)
  const add=db.prepare('INSERT INTO source_files VALUES (?,?,?,?,?,?)')
  add.run(archive,'v001',0,review,state.length,sha(state))
  add.run(archive,'v001',1,report,bytes.length,reportHash)
  const proof={readArchiveFile:(id,file)=>id==='source-archive:'+archive+':v001' ? [state,bytes][file.file_index] : null}
  assert.equal(backfillHistoricalDates(db).memory_revisions,0)
  assert.equal(backfillHistoricalDates(db,proof).memory_revisions,1)
  assert.equal(backfillHistoricalDates(db,{...proof,readArchiveFile:()=>Buffer.from('错误原件')}).memory_revisions,0)
  db.prepare("UPDATE memory_revisions SET kind='baseline' WHERE entry_id=?").run(entry)
  assert.equal(backfillHistoricalDates(db,proof).memory_revisions,0)
  db.prepare("UPDATE memory_revisions SET kind='published' WHERE entry_id=?").run(entry)
  assert.equal(database.memoryRevisions(entry)[0].changed_at,null)
  assert.equal(backfillHistoricalDates(db,{...proof,apply:true}).memory_revisions,1)
  assert.equal(database.memoryRevisions(entry)[0].changed_at,'2026-06-10T00:00:00.000Z')
  assert.equal(backfillHistoricalDates(db,{...proof,apply:true}).memory_revisions,0)
})
