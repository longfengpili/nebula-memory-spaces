import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'

test('自动维护默认关闭，手动巡检和重启补跑各自独立', t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-relation-automation-'))
  const root = path.join(scratch,'data')
  let db = MemoryDatabase.open(root)
  t.after(() => { db.close(); fs.rmSync(scratch,{ recursive:true,force:true }) })
  let maintenance = db.relationMaintenance
  assert.deepEqual(maintenance.settings(),{
    enabled:false,last_scan:null,next_scan_at:null,issue_count:0,pending_count:0
  })
  const sidecar = path.join(scratch,'.nebula-relation-maintenance','relations.sqlite3')
  assert.equal(fs.existsSync(sidecar),false)
  const original = db.db.prepare('SELECT * FROM memory_relations').all()
  const manual = maintenance.manualAudit()
  assert.equal(manual.last_scan.trigger,'manual')
  assert.equal(manual.enabled,false)
  assert.equal(manual.next_scan_at,null)
  assert.deepEqual(db.db.prepare('SELECT * FROM memory_relations').all(),original)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM scans').get().n,1)
  assert.throws(()=>maintenance.log.withConnection(reader=>reader.exec('DELETE FROM scans'),{readOnly:true}),/readonly/)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM scans').get().n,1)
  assert.equal(fs.existsSync(sidecar),false)
  const start = Date.parse('2026-11-01T00:00:00Z')
  const firstDue = '2026-11-08T00:00:00.000Z'
  const missed = Date.parse('2026-11-20T00:00:00Z')
  assert.equal(maintenance.configure({ enabled:true },start).next_scan_at,firstDue)
  assert.equal(maintenance.configure({ enabled:true },start + 1000).next_scan_at,firstDue)
  assert.equal(maintenance.manualAudit().next_scan_at,firstDue)
  assert.equal(maintenance.runDue(start),null)
  db.close()
  db = MemoryDatabase.open(root)
  maintenance = db.relationMaintenance
  assert.equal(maintenance.settings().enabled,true)
  db.db.exec('PRAGMA journal_mode=WAL')
  assert.throws(()=>maintenance.runDue(missed),/WAL/)
  assert.equal(maintenance.settings().next_scan_at,firstDue)
  assert.ok(maintenance.settings().last_failure_at)
  db.db.exec('PRAGMA journal_mode=DELETE')
  assert.equal(maintenance.runDue(missed).trigger,'weekly')
  assert.equal(maintenance.settings().last_failure_at,undefined)
  assert.equal(maintenance.runDue(missed),null)
  assert.equal(maintenance.settings().last_scan.trigger,'weekly')
  assert.equal(maintenance.settings().next_scan_at,'2026-11-27T00:00:00.000Z')
  assert.equal(db.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  assert.equal(maintenance.configure({ enabled:false }).next_scan_at,null)
  assert.equal(maintenance.runDue(missed + 100 * 86400000),null)
  assert.equal(maintenance.manualAudit().last_scan.trigger,'manual')
})
