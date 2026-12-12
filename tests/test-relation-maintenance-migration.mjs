import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { relationAiSchema } from '../lib/inspection/job-queue.mjs'
import { memoryRootFingerprint } from '../lib/storage-paths.mjs'
import { migrateRelationMaintenance } from '../lib/relations/relation-maintenance-store.mjs'

test('合库保留当前实例任务和回执，重复运行不重复导入，换数据根仍可打开', t=>{
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-single-db-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const root = path.join(base,'target')
  const oldRoot = path.join(base,'original')
  const oldFile = path.join(base,'.nebula-relation-maintenance','relations.sqlite3')
  fs.mkdirSync(oldRoot)
  fs.mkdirSync(path.dirname(oldFile))
  const older = MemoryDatabase.open(oldRoot,{migration:true})
  older.writeRecord('migration','','pending',false)
  older.close()
  fs.mkdirSync(root)
  fs.copyFileSync(path.join(oldRoot,'nebula.sqlite3'),path.join(root,'nebula.sqlite3'))
  const oldDataset = memoryRootFingerprint(oldRoot)
  const ledger = new DatabaseSync(oldFile)
  try {
    ledger.exec(relationAiSchema + `
      CREATE TABLE candidates (
        dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL,
        payload TEXT NOT NULL, status TEXT NOT NULL, decisions TEXT NOT NULL,
        first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (dataset,id)
      ) STRICT;
    `)
    const job = ledger.prepare('INSERT INTO relation_ai_jobs(dataset,id,workspace_id,project_id,context_id,payload,available_at) VALUES (?,?,?,?,?,?,?)')
    job.run(oldDataset,'pending-id','studio','P1','','{}',70)
    job.run('different-instance','other-id','studio','P1','','{}',70)
    ledger.prepare('INSERT INTO relation_ai_automation VALUES (?,?,?,?,?)').run(oldDataset,1,3,20,90)
    const data = JSON.stringify([{ status:'confirmed',reason:'审核已保存' }])
    ledger.prepare('INSERT INTO candidates VALUES (?,?,?,?,?,?,?,?,?)')
      .run(oldDataset,'receipt-id','studio','P1','{}','confirmed',data,'a','b')
  } finally { ledger.close() }
  const oldBytes = fs.readFileSync(oldFile)
  assert.throws(()=>MemoryDatabase.open(oldRoot),/先运行.*合库/)
  assert.throws(()=>migrateRelationMaintenance(root,oldFile,'wrong-dataset'),/找不到.*归属/)
  const result = migrateRelationMaintenance(root,oldFile,oldDataset)
  assert.equal(result.already_migrated,false)
  assert.equal(result.counts.relation_ai_jobs,1)
  assert.equal(result.counts.candidates,1)
  assert.equal(migrateRelationMaintenance(root,oldFile,oldDataset).already_migrated,true)
  assert.deepEqual(fs.readFileSync(oldFile),oldBytes)
  const moved = path.join(base,'restored')
  fs.mkdirSync(moved)
  fs.copyFileSync(path.join(root,'nebula.sqlite3'),path.join(moved,'nebula.sqlite3'))
  const restored = MemoryDatabase.open(moved)
  try {
    assert.equal(restored.relationMaintenance.aiSettings().counts.pending,1)
    assert.equal(restored.db.prepare('SELECT id FROM relation_ai_jobs').get().id,'pending-id')
    assert.equal(JSON.parse(restored.db.prepare('SELECT decisions FROM candidates').get().decisions)[0].reason,'审核已保存')
  } finally { restored.close() }
})
