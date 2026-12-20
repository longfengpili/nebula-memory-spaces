import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {suggestDescription} from '../lib/recall/descriptor-inspection.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'

const dir=process.argv[2]
assert.ok(fs.existsSync(dir+'/.recall-evaluation'))
const service=new ProjectMemory(dir)
const db=service.database.db
const store=service.descriptors
function digest(){
  const hash=createHash('sha256')
  for(const table of ['memory_entries','profiles','memory_revisions','source_archives','source_files','memory_relations']){
    for(const row of db.prepare('SELECT * FROM '+table).iterate())hash.update(JSON.stringify(row))
  }
  return hash.digest('hex')
}
try{
  const before=digest()
  let n=0
  for(let count=store.batch();count;count=store.batch()){
    assert.ok(count<=20)
    n+=count
    assert.ok(n<100000)
  }
  assert.equal(store.batch(),0)
  const {id}=db.prepare("SELECT id FROM descriptor_sources WHERE id LIKE 'business:%' LIMIT 1").get()
  const {current}=store.inspect(id)
  const original=service.configRecord.bind(service)
  service.configRecord=(kind,...args)=>kind==='recall-settings'?{universal:true}:original(kind,...args)
  let calls=0
  const config={enabled:true,model_configured:true,scopes:{all:false,workspaces:[],projects:[]}}
  service.inspectionModel={settings:()=>config,recallEvidence:async({input})=>{
    calls++
    return {status:'ok',reply:{entities:[],expressions:[input.title.slice(0,5)]}}
  }}
  await assert.rejects(suggestDescription(service,current),/无权/)
  assert.equal(calls,0)
  config.scopes.all=true
  assert.equal((await suggestDescription(service,current)).expressions.length,1)
  assert.equal(store.get(id).revision,current.revision)
  service.inspectionModel.recallEvidence=async()=>({status:'ok',reply:{entities:['fake-unsupported-text'],expressions:[]}})
  await assert.rejects(suggestDescription(service,current),/原文/)
  db.exec('BEGIN IMMEDIATE')
  try{
    store.term({kind:'domains',term:'新分类'})
    store.term({kind:'domains',term:'新分类',canonical:'软件工程'})
    assert.throws(()=>store.term({kind:'domains',term:'新的',canonical:'不存在'}))
    const changed=store.save({...current,payload:{...current.payload,expressions:['自定义测试表达']}})
    assert.equal(store.batch(),0)
    assert.deepEqual(store.matches('测试表达',new Set()),[])
    assert.deepEqual(store.matches('测试表达',new Set([id])),[id])
    assert.throws(()=>store.save(current))
    db.prepare("UPDATE memory_entries SET body=body||'修订' WHERE entry_id=?").run(id.slice(9))
    assert.equal(store.get(id),undefined)
    assert.throws(()=>store.save(changed.current))
    assert.equal(store.batch(),1)
    assert.notEqual(store.get(id).fingerprint,current.fingerprint)
  }finally{db.exec('ROLLBACK')}
  assert.equal(before,digest())
  console.log({generated:n,active:db.prepare('SELECT count(*) n FROM memory_descriptors WHERE active=1').get().n,integrity:db.prepare('pragma integrity_check').get()})
}finally{service.database.close()}
