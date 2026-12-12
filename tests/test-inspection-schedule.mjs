import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { scheduleInspectionSources } from '../lib/inspection/inspection-schedule.mjs'

test('按修改时间和来源分页，默认仅检查启用后，并在选择补查时包含存量',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE memory_entries(entry_id,record_id,owner_level,entry_type,workspace_id,project_id,context_id,title,status,updated_at,attributes);
    CREATE TABLE source_archives(id,version,scope_json,provenance_json,updated_at);`)
  const insert=db.prepare("INSERT INTO memory_entries VALUES(?,?,'project','memory','W','P',null,'测试','published',?,'{}')")
  const now=Date.UTC(2026,0,1)
  insert.run('1','old',new Date(now-2000).toISOString())
  for (let i=0;i<4;i++) insert.run(String(2+i),'new'+i,new Date(now+i).toISOString())
  const seen=[]
  const service={database:{db},profileRecommendations:{queue(input){seen.push(...input.record_ids)}}}
  const task='recommend_profile'
  for(let i=0;i<4;i++) scheduleInspectionSources(service,[task],now,now+10,2)
  assert.deepEqual([...new Set(seen)].sort(),['new0','new1','new2','new3'])
  seen.length=0
  scheduleInspectionSources(service,[task],null,now+100,10)
  assert.ok(seen.includes('old'))
  db.close()
})
