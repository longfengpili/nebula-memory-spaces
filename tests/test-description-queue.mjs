import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {descriptorStore} from '../lib/recall/knowledge-descriptors.mjs'
import {enhanceNext,enhancementOverview,decideEnhancement} from '../lib/recall/description-queue.mjs'
import {policyDefaults,background} from '../lib/inspection/ai-policy.mjs'

function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`CREATE TABLE memory_entries(entry_id,title,body,status,updated_at,owner_level,workspace_id,project_id);
    CREATE TABLE profiles(entry_id,title,body,status,updated_at,owner_level,workspace_id,project_id,origin);
    CREATE TABLE source_archives(id,version,title,chat_summary,saved_at,updated_at,scope_json);
    INSERT INTO memory_entries VALUES('1','口径','每周到访用户','published','2020-01-01','project','w','p'),
      ('2','越权','外部项目','published','2020-01-02','project','w','other');`)
  const database={db,transaction:fn=>fn()},descriptors=descriptorStore(database)
  descriptors.batch()
  const config={model_configured:true,model:'mock',scopes:{projects:[{workspace_id:'w',project_id:'p'}],workspaces:[]},
    policy:{...policyDefaults,enhance:true,enhance_backlog:true},enhance_since:Date.now()}
  const reply={entities:['到访用户'],expressions:[]},calls=[]
  const inspectionModel={settings:()=>config,status:()=>({usage:{}}),recallEvidence:async job=>{
    assert.equal(background.getStore(),'enhance')
    assert.equal(job.input.title,'口径')
    calls.push(job)
    return {status:'ok',reply}
  }}
  const service={database,descriptors,inspectionModel,configRecord:()=>({universal:true})}
  let now=Date.now()
  return {db,descriptors,service,config,reply,calls,run:(delta=0)=>{now+=delta;return enhanceNext(service,()=>now)}}
}

test('默认不回填，额度及授权生效，只执行一次并保护人工锁',async t=>{
  const {config,service,calls,descriptors,run}=fixture(t)
  config.policy.enhance_backlog=false
  assert.equal(await run(),'idle')
  config.policy.enhance_backlog=true
  service.inspectionModel.status=()=>({usage:{enhance:50}})
  assert.equal(await run(),'paused')
  service.inspectionModel.status=()=>({usage:{}})
  const entry=descriptors.get('business:1')
  descriptors.edit({...entry,lock:['entities']})
  assert.equal(await run(),'done')
  assert.equal(await run(),'idle')
  const state=descriptors.inspect(entry.id)
  assert.deepEqual(state.current.payload.entities,[])
  assert.deepEqual(state.layers.ai.entities,['到访用户'])
  assert.equal(calls.length,1)
})
test('同义词和限制先审核，拒绝非管理员、重复决定及失去授权后的采用',async t=>{
  const {service,descriptors,config,reply,run}=fixture(t)
  Object.assign(reply,{synonyms:['来访人数'],conditions:['按周'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const {revision}=enhancementOverview(service).items[0]
  const decision={revision,approve:true},admin={isAdmin:true,actor_name:'测试'}
  assert.deepEqual(descriptors.get('business:1').payload.synonyms,[])
  assert.throws(()=>decideEnhancement(service,decision,{}))
  config.scopes.projects=[]
  assert.throws(()=>decideEnhancement(service,decision,admin),/授权/)
  config.scopes.all=true
  decideEnhancement(service,decision,admin)
  assert.throws(()=>decideEnhancement(service,decision,admin),/已处理/)
  assert.deepEqual(descriptors.get('business:1').payload.synonyms,['来访人数'])
})
test('无效引文三次退避后失败，保持本地结果',async t=>{
  const {descriptors,reply,calls,run}=fixture(t)
  reply.expressions=['伪造']
  assert.equal(await run(),'ready')
  assert.equal(await run(),'idle')
  assert.equal(await run(130000),'ready')
  assert.equal(await run(250000),'failed')
  assert.equal(await run(600000),'idle')
  assert.equal(descriptors.get('business:1').origin,'rules')
  assert.equal(calls.length,3)
})
test('单并发，超时重领拒绝旧租约，撤回来源后拒绝回传',async t=>{
  const {service,run,db,descriptors,reply}=fixture(t)
  let finish
  const fn=service.inspectionModel.recallEvidence
  service.inspectionModel.recallEvidence=()=>new Promise(resolve=>{finish=resolve})
  const pending=run()
  assert.equal(await run(),'idle')
  service.inspectionModel.recallEvidence=fn
  assert.equal(await run(125000),'done')
  finish({status:'ok',reply})
  assert.equal(await pending,'stale')
  db.exec("UPDATE memory_entries SET body='已修订' WHERE entry_id='1'")
  descriptors.batch()
  service.inspectionModel.recallEvidence=async()=>{db.exec("UPDATE memory_entries SET status='withdrawn'");return {status:'ok',reply}}
  assert.equal(await run(),'stale')
  assert.equal(descriptors.get('business:1'),undefined)
})

test('模型返回时权限变化不得落地，关停后不再派单',async t=>{
  const {service,descriptors,config,reply,run}=fixture(t)
  service.inspectionModel.recallEvidence=async()=>{
    config.scopes.projects=[]
    return {status:'ok',reply}
  }
  assert.equal(await run(),'stale')
  config.policy.background=false
  assert.equal(await run(),'disabled')
  assert.equal(descriptors.get('business:1').origin,'rules')
})

test('按实际补查记录前置主题，驳回后同来源不重复送审',async t=>{
  const {db,service,descriptors,config,reply,run}=fixture(t)
  db.exec(`CREATE TABLE search_history(id,value);
    INSERT INTO memory_entries VALUES ('["w","abc"]','口径','每周到访用户','published','2019-01-01','project','w','p')`)
  descriptors.batch()
  const value={recall_run:{lexical:{retry:{queries:['补查']}}},hits:[{id:'business:["w","native/abc"]'}]}
  db.prepare('INSERT INTO search_history VALUES(?,?)').run('1',JSON.stringify(value))
  Object.assign(reply,{synonyms:['来访人数'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const [entry]=enhancementOverview(service).items
  const record=descriptors.get('business:["w","abc"]')
  assert.equal(entry.revision,record.revision)
  decideEnhancement(service,{revision:entry.revision,approve:false},{isAdmin:true})
  descriptors.edit({...record,lock:['entities']})
  assert.equal(await run(),'review')
  assert.equal(await run(),'idle')
  assert.equal(enhancementOverview(service).counts.rejected,1)
})
