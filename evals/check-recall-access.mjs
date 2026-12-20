import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { teamRead } from '../lib/team/team-catalog.mjs'
import { storeTeamSearch,readTeamSearch } from '../lib/team/team-search-history.mjs'
import { readRecallSettings } from '../lib/recall/recall-settings.mjs'

const [dir,labels]=process.argv.slice(2)
assert.ok(fs.existsSync(dir+'/.recall-evaluation'))
const service=new ProjectMemory(dir)
const {scope,cases}=JSON.parse(fs.readFileSync(labels))
const settings={...readRecallSettings(service),universal:true}
const read=service.configRecord.bind(service)
service.configRecord=(kind,...args)=>kind==='recall-settings'?settings:read(kind,...args)
const target={...scope,layer:'project'}
const project={...target,permissions:['read_memory']}
const workspace={workspace_id:scope.workspace_id,layer:'workspace',permissions:['read_memory']}
const full={id:'test-1',grants:[project,workspace]}
const restricted={id:'test-1',grants:[project]}
const other={...full,id:'test-2'}
const query=(principal,query,extra={})=>teamRead(service,principal,'search',{query,...extra},target)
const db=service.database.db
db.exec('BEGIN IMMEDIATE')
try{
  const result=query(full,cases[0].query)
  assert.ok(result.next_context)
  const follow={query_context:result.next_context}
  const next=query(full,'怎么核验',follow)
  assert.ok(next.hits.some(h=>h.layer==='workspace'))
  assert.throws(()=>query(other,'怎么核验',follow))
  assert.throws(()=>query(restricted,'怎么核验',follow))
  assert.ok(query(restricted,cases[0].query).hits.every(h=>h.layer==='project'&&h.project_id===scope.project_id))
  const id=storeTeamSearch(db,full,'怎么核验',next)
  assert.ok(!readTeamSearch(service,full,id).result.next_context)
  assert.throws(()=>readTeamSearch(service,restricted,id))
  assert.throws(()=>readTeamSearch(service,other,id))
  assert.throws(()=>query(full,'怎么核验'))
  console.log('scope, membership, reduced grants, history and missing subject: ok')
}finally{
  db.exec('ROLLBACK')
  service.database.close()
}
