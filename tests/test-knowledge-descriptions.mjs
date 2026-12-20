import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {descriptorStore} from '../lib/recall/knowledge-descriptors.mjs'

function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`CREATE TABLE memory_entries(entry_id TEXT, title TEXT, body TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE profiles(entry_id TEXT, title TEXT, body TEXT, status TEXT, updated_at TEXT, origin TEXT);
    CREATE TABLE source_archives(id TEXT, version TEXT, title TEXT, chat_summary TEXT, saved_at TEXT, updated_at TEXT);`)
  return {db,store:descriptorStore({db,transaction:fn=>fn()})}
}

test('知识描述进度按当前来源统计，排除旧修订和撤回，人工维护计入已生成',t=>{
  const {db,store}=fixture(t)
  assert.deepEqual(store.progress(),{total:0,completed:0,pending:0,manual:0,batch_size:20,latest:null})
  db.exec(`INSERT INTO memory_entries VALUES ('1','DAU 口径','非公开正文','published','1'),('2','草稿','','draft','1');
    INSERT INTO profiles VALUES ('3','设计偏好','','published','1','text'),('4','记忆选用','','published','1','memory');
    INSERT INTO source_archives VALUES ('A','v001','原件','','1','1'),('A','v002','原件','','2','2');`)
  assert.equal(store.progress().pending,4)
  assert.equal(store.batch(),4)
  const state=store.inspect('business:1')
  store.edit({...state,revision:state.current.revision,payload:{...state.current.payload,domains:['数据分析']}})
  const stats=store.progress()
  assert.deepEqual([stats.total,stats.completed,stats.manual,stats.pending],[4,4,1,0])
  assert.ok(stats.latest)
  store.term({kind:'domains',term:'数据分析',canonical:'软件工程'})
  const rows=store.list({domain:'软件工程',usage:'定义',state:'manual'}).items
  assert.equal(rows.length,1)
  assert.deepEqual(rows[0].payload.domains,['软件工程'])
  assert.ok(!JSON.stringify(rows).includes('非公开正文'))
  db.exec('UPDATE memory_descriptors SET rule=0')
  assert.equal(store.progress().pending,3)
  assert.equal(store.list({state:'pending',domain:'设计创意'}).items.length,0)
  assert.equal(store.list({state:'pending'}).items.length,3)
  assert.equal(store.batch(),3)
  assert.equal(store.progress().manual,1)
  db.exec("UPDATE memory_entries SET status='withdrawn'; UPDATE profiles SET updated_at='2'")
  assert.equal(store.progress().manual,0)
  assert.equal(store.progress().total,3)
  assert.deepEqual(store.list({state:'pending'}).items,[{id:'profile:3',title:'设计偏好',state:'pending'}])
})

test('知识描述按批生成，分页稳定且只读',t=>{
  const {db,store}=fixture(t)
  for(let i=0;i<28;i++)db.prepare("INSERT INTO memory_entries VALUES (?, '示例','','published','1')").run(String(i))
  assert.equal(store.batch(),20)
  const before=store.progress()
  const first=store.list({})
  assert.equal(first.more,true)
  const second=store.list({offset:String(first.limit)})
  assert.equal(second.more,false)
  assert.equal(new Set([...first.items,...second.items].map(item=>item.id)).size,28)
  assert.deepEqual(store.progress(),before)
  assert.throws(()=>store.list({offset:'-1'}))
  assert.throws(()=>store.list({state:'other'}))
})

test('三层描述保留空值锁、历史和基础层，来源变化后旧人工字段转待复核',t=>{
  const {db,store}=fixture(t)
  db.exec("INSERT INTO memory_entries VALUES ('1','访问口径','用户访问','published','1')")
  store.batch()
  const id='business:1',base=store.get(id)
  const edited=store.edit({...base,payload:{...base.payload,expressions:[]}})
  const enhanced=store.save({...edited.current,payload:{expressions:['用户访问'],entities:['用户']}},'ai',{model:'mock'})
  assert.deepEqual(enhanced.current.payload.expressions,[])
  assert.deepEqual(enhanced.current.payload.entities,['用户'])
  const restored=store.edit({...enhanced.current,unlock:['expressions']})
  assert.deepEqual(restored.current.payload.expressions,['访问口径','用户访问'])
  assert.equal(restored.current.origin,'ai')
  assert.deepEqual(restored.layers.base.expressions,['访问口径'])
  const pinned=store.edit({...restored.current,payload:{...restored.current.payload,entities:['人工']}})
  db.exec("UPDATE memory_entries SET body='新来源',updated_at='2'")
  assert.throws(()=>store.save(pinned.current,'ai'),/更新/)
  store.batch()
  const fresh=store.inspect(id,true)
  assert.equal(fresh.history.length,6)
  assert.deepEqual(fresh.layers.held.entities,['人工'])
  assert.deepEqual(fresh.current.payload.entities,[])
  assert.deepEqual(fresh.layers.ai,{})
  assert.deepEqual(store.edit({...fresh.current,reset:true}).layers.held,{})
})
