import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {queueMemoryMerge,decideMemoryMerge} from '../lib/reviews/manual-memory-revisions.mjs'
import {readMemoryHistory} from '../lib/reviews/memory-revision-history.mjs'

const workspace='studio'
const entryId=id=>JSON.stringify([workspace,id])
const catalogId=id=>'business:'+JSON.stringify([workspace,'native/'+id])
function fixture(t) {
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  database.registerWorkspace(workspace)
  const service={database,workspace:()=>({storage:'native'}),native:{overviewPages:()=>['a','b','c'].filter(id=>
    database.memory(entryId(id))?.status==='published').map(id=>({path:'native/'+id}))}}
  for (const [id,project_id] of [['a','p1'],['b','p1'],['c','p2']]) {
    database.putMemory({id:entryId(id),entry_type:'memory',owner_level:'project',status:'published',workspace_id:workspace,project_id,
      title:id,body:'分母是全部成熟新增',updated_at:'2026-01-01T00:00:00.000Z',
      record:{id,project_id,status:'confirmed',level:'project',concept_key:'retention',scope:'首日用户',
        confirmed_at:'2026-01-01T00:00:00.000Z',sources:['source-'+id],archive_id:'archive-'+id,evidence_refs:['evidence-'+id]}})
  }
  return {database,service}
}

test('同范围等价才送审，批准时保留引用、前身版本和原件并支持重复回执',t=>{
  const {service,database}=fixture(t)
  const input={id:catalogId('a'),source_id:catalogId('b')}
  assert.throws(()=>queueMemoryMerge(service,{...input,source_id:catalogId('c')}),/同一范围/)
  const queued=queueMemoryMerge(service,input)
  assert.deepEqual(queueMemoryMerge(service,input),queued)
  assert.equal(database.memory(entryId('b')).status,'published')
  const decision={id:queued.id,decision:'merge',confirmation_ref:'保留首条归档'}
  const done=decideMemoryMerge(service,decision)
  assert.deepEqual(decideMemoryMerge(service,decision),done)
  assert.equal(database.memory(entryId('b')).status,'superseded')
  assert.deepEqual(database.memory(entryId('a')).record.sources,['source-a','source-b'])
  const history=readMemoryHistory(service,{id:catalogId('a')})
  assert.ok(history.revisions.some(row=>row.entry==='b' && row.snapshot.archive_id==='archive-b'))
})
test('审核前发生并发修订即拒绝合并，两个记忆保持各自原状态',t=>{
  const {service,database}=fixture(t)
  const queued=queueMemoryMerge(service,{id:catalogId('a'),source_id:catalogId('b')})
  const previous=database.memory(entryId('b'))
  database.putMemory({...previous,body:'分母调整为全部活跃用户'})
  assert.throws(()=>decideMemoryMerge(service,{id:queued.id,decision:'merge',confirmation_ref:'测试'}),/更新|不同/)
  assert.equal(database.memory(entryId('b')).status,'published')
  assert.deepEqual(database.memory(entryId('a')).record.sources,['source-a'])
})
