import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {recordRelationChanges} from '../lib/relations/relation-history.mjs'
import {runTeamOperation} from '../lib/team/team-operations.mjs'

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-team-known-at-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root),{database}=service
  t.after(()=>{ database.close(); fs.rmSync(root,{recursive:true,force:true}) })
  return {service,database}
}

test('团队截至已知只扩散当时确认且当前有权读取的两端',t=>{
  const {service,database}=fixture(t)
  const {workspace_id}=service.management.createWorkspace({name:'Relations'})
  const project=name=>service.management.createProject({workspace_id,name,project_type:'product'}).project_id
  const projectId=project('Visible'),otherProject=project('Hidden')
  const entryId=id=>JSON.stringify([workspace_id,id])
  const catalogId=id=>'business:'+JSON.stringify([workspace_id,'native/'+id])
  for (const [id,project_id,title] of [['a',projectId,'foxtrot-marker-z9'],['b',projectId,'第二份样本'],['c',otherProject,'第三份样本']]) {
    database.putMemory({id:entryId(id),owner_level:'project',entry_type:'memory',status:'published',workspace_id,project_id,title,body:title,
      updated_at:'2026-01-01T00:00:00Z',record:{id,project_id,status:'confirmed',level:'project',concept_key:'same-concept',
        confirmed_at:'2026-01-01T00:00:00Z'}})
  }
  const visible={from:catalogId('a'),to:catalogId('b'),type:'related'}
  const hidden={from:catalogId('a'),to:catalogId('c'),type:'related'}
  recordRelationChanges(database.db,[],[visible,hidden],'2026-01-03T00:00:00Z')
  recordRelationChanges(database.db,[visible,hidden],[hidden],'2026-01-05T00:00:00Z')
  const principal={grants:[{layer:'project',workspace_id,project_id:projectId,permissions:['read_memory']}]}
  const search=day=>runTeamOperation({service,principal,method:'GET',route:'search',
    input:{q:'foxtrot-marker-z9',known_at:`2026-01-0${day}T00:00:00Z`}})
  assert.deepEqual(search(2).recall.graph,[])
  const during=search(4)
  assert.deepEqual(during.recall.graph.map(row=>row.id),[entryId('b')])
  assert.deepEqual(during.hits.map(row=>row.id),[entryId('a'),entryId('b')])
  assert.deepEqual(search(6).recall.graph,[])
  service.saveConfigRecord('recall-settings','current',{graph:false},{replace:true})
  assert.deepEqual(search(4).recall.graph,[])
})

test('成员回读个人归档的历史原件与摘要时使用检索返回的固定编号',t=>{
  const {service,database}=fixture(t)
  const pdf=Buffer.from('%PDF-1.4\n%%EOF\n')
  const {id}=service.sourceArchive.savePersonalKnowledge({title:'original-marker-x7',text:'个人知识正文',original:{filename:'original.pdf',
    base64:pdf.toString('base64'),sha256:createHash('sha256').update(pdf).digest('hex')}})
  const {id:archiveId,version}=service.sourceArchive.manifest(id)
  database.db.prepare('UPDATE source_archives SET saved_at=? WHERE id=? AND version=?').run('2026-01-01T00:00:00Z',archiveId,version)
  service.sourceArchive.setChatSummary(id,'first-summary-x8')
  service.sourceArchive.setChatSummary(id,'later-summary-x9')
  database.db.prepare('UPDATE chat_summary_revisions SET changed_at=? WHERE archive_id=? AND archive_version=? AND version=?')
    .run('2026-01-03T00:00:00Z',archiveId,version,1)
  database.db.prepare('UPDATE chat_summary_revisions SET changed_at=? WHERE archive_id=? AND archive_version=? AND version=?')
    .run('2026-01-05T00:00:00Z',archiveId,version,2)
  const scope={layer:'personal'}
  const principal={grants:[{...scope,permissions:['read_memory','read_source']}]}
  const run=(route,input)=>runTeamOperation({service,principal,method:'GET',route,input:{...scope,...input}})
  const older=run('search',{q:'original-marker-x7',known_at:'2026-01-02T00:00:00Z'}).hits[0]
  assert.equal(older?.id,id)
  assert.equal(older.text,'个人知识正文')
  assert.equal(run('source',{id,revision_id:older.revision_id}).text,'个人知识正文')
  const raw=run('source',{id,revision_id:JSON.stringify([id,'archive',version])})
  assert.equal(raw.text,'已保存原件。可从下方文件清单打开或下载。')
  assert.equal(raw.files[0].base64,pdf.toString('base64'))
  assert.deepEqual(run('source',{id,archive_original:'true'}),raw)
  const firstSummary=run('search',{q:'first-summary-x8',known_at:'2026-01-04T00:00:00Z'}).hits[0]
  assert.equal(firstSummary.text,'first-summary-x8')
  assert.equal(run('source',{id,revision_id:firstSummary.revision_id}).text,'first-summary-x8')
  assert.equal(run('revisions',{id,revision_id:firstSummary.revision_id}).revisions[0].text,'first-summary-x8')
  principal.grants[0].permissions=['read_memory']
  assert.throws(()=>run('source',{id,revision_id:older.revision_id}),error=>error.status===403)
})
