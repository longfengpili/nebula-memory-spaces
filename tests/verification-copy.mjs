// Reads an offline SQLite file in read-only mode. All writes go to a private test database.
import {DatabaseSync,backup} from 'node:sqlite'
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {issueProof,readProof,checkAdoption} from '../lib/wiki/verification-ledger.mjs'

function sample(db) {
  return db.prepare(`SELECT owner_level,workspace_id,project_id,context_id,record_id,substr(body,1,60) AS quote
    FROM memory_entries WHERE entry_type='memory' AND status='published' AND length(trim(body))>0 ORDER BY entry_id`).all()
}
function exercise(database,row){
  const {workspace_id,project_id,context_id,quote}=row
  const scope={workspace_id,project_id,context_id,task_id:'offline',query:'副本复核 '+row.record_id}
  const id='business:'+JSON.stringify([workspace_id??'personal',(workspace_id?'native/':'personal/')+row.record_id])
  const service={database}
  const result={hits:[{id}],evidence:{status:'sufficient',answer:quote,citations:[{id,quote}]}}
  const proof=issueProof(service,scope,result,'offline','fixture')
  const item={...proof,memory_id:id,claim:quote}
  assert.equal(checkAdoption(service,{...scope,items:[item]},'offline')[0].status,'verified')
  assert.throws(()=>readProof(service,{...scope,...proof},'unrelated'))
  return proof.receipt_id
}

if(isMainThread){
  const source=new DatabaseSync(process.argv[2],{readOnly:true})
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-verify-copy-'))
  const target=path.join(root,'nebula.sqlite3')
  try{
    await backup(source,target)
    source.close()
    const database=MemoryDatabase.prepare(root)
    const rows=sample(database.db)
    assert.ok(rows.length)
    const start=performance.now()
    const ids=rows.map(row=>exercise(database,row))
    assert.equal(new Set(ids).size,rows.length)
    const elapsed=Math.round(performance.now()-start)
    database.close()
    const workers=await Promise.all(Array.from({length:6},()=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:target})
      worker.once('error',reject)
      worker.once('message',resolve)
    })))
    assert.equal(new Set(workers).size,1)
    const copy=new DatabaseSync(target)
    assert.equal(copy.prepare('PRAGMA quick_check').get().quick_check,'ok')
    assert.equal(copy.prepare("SELECT count(*) AS n FROM verification_requirements WHERE actor='offline' AND task='concurrent'").get().n,1)
    console.log({sample:rows.length,elapsed_ms:elapsed,concurrent:workers.length,receipts:new Set(workers).size})
    copy.close()
  } finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3})
  }
}else{
  const db=new DatabaseSync(workerData)
  db.exec('PRAGMA busy_timeout=15000')
  const row=sample(db)[0]
  const database={db,memory:MemoryDatabase.prototype.memory,transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    const result=fn()
    db.exec('COMMIT')
    return result
  }}
  const id='business:'+JSON.stringify([row.workspace_id??'personal',(row.workspace_id?'native/':'personal/')+row.record_id])
  const proof=issueProof({database},{...row,task_id:'concurrent',query:'并发复核'},
    {hits:[{id}],evidence:{status:'sufficient',answer:row.quote,citations:[{id,quote:row.quote}]}},'offline','fixture')
  db.close()
  parentPort.postMessage(proof.receipt_id)
}
