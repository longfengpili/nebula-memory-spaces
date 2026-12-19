import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {historicalRelationEdges, recordRelationChanges} from '../lib/relations/relation-history.mjs'

test('历史扩散按确认、变更与撤销选择边，两端必须可见',t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const first={from:'visible-a',to:'visible-b',type:'related'}
  const updated={...first,type:'same'}
  const hidden={from:'visible-a',to:'hidden-c',type:'source'}
  recordRelationChanges(database.db,[],[first,hidden],'2026-01-02T00:00:00Z')
  recordRelationChanges(database.db,[first,hidden],[updated,hidden],'2026-01-03T00:00:00Z')
  recordRelationChanges(database.db,[updated,hidden],[hidden],'2026-01-05T00:00:00Z')
  const ids=new Set(['visible-a','visible-b'])
  assert.deepEqual(historicalRelationEdges(database,ids,'2026-01-01T23:59:59Z'),[])
  assert.deepEqual(historicalRelationEdges(database,ids,'2026-01-02T00:00:00Z'),[['visible-a','visible-b','related']])
  assert.deepEqual(historicalRelationEdges(database,ids,'2026-01-04T00:00:00Z'),[['visible-a','visible-b','same']])
  assert.deepEqual(historicalRelationEdges(database,ids,'2026-01-05T00:00:00Z'),[])
})

test('无时间证据的存量边在普通写入时不取得虚构的确认时间',t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const edge={from:'a',to:'b',type:'related'}
  database.db.prepare('INSERT INTO memory_relations(position,value) VALUES (0,?)').run(JSON.stringify(edge))
  database.writeRecord('relations','','edges',[edge])
  assert.deepEqual(historicalRelationEdges(database,new Set(['a','b']),'2030-01-01T00:00:00Z'),[])
})
