import {runTeamOperation} from '../lib/team/team-operations.mjs'
import {teamToolOperation} from '../lib/team/team-mcp.mjs'
import {ownerPrincipal} from '../lib/owner/owner-principal.mjs'
import {readReviewResource} from '../lib/reviews/review-resources.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {descriptorStore} from '../lib/recall/knowledge-descriptors.mjs'
import {enhanceNext,enhancementOverview,decideEnhancement} from '../lib/recall/description-queue.mjs'
import {reviewQueue,reviewDetail,reviewSource,reviewDecision} from '../lib/reviews/review-resources.mjs'
import {policyDefaults,background} from '../lib/inspection/ai-policy.mjs'

function fixture(t,path=':memory:'){
  const db=new DatabaseSync(path)
  t.after(()=>{if(db.isOpen)db.close()})
  db.exec(`CREATE TABLE memory_entries(entry_id,title,body,status,updated_at,owner_level,workspace_id,project_id,context_id);
    CREATE TABLE profiles(entry_id,title,body,status,updated_at,owner_level,workspace_id,project_id,origin);
    CREATE TABLE source_archives(id,version,title,chat_summary,saved_at,updated_at,scope_json);
    INSERT INTO memory_entries VALUES('1','口径','每周到访用户','published','2020-01-01','project','w','p',NULL),
      ('2','越权','外部项目','published','2020-01-02','project','w','other',NULL);`)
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
    INSERT INTO memory_entries VALUES ('["w","abc"]','口径','每周到访用户','published','2019-01-01','project','w','p',NULL)`)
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

test('原文明示的别称和完整标题问法自动采用，不需再审或重调模型',async t=>{
  const {db,descriptors,service,reply,run,calls}=fixture(t)
  db.exec("UPDATE memory_entries SET body='口径又称「统计口径」。' WHERE entry_id='1'")
  descriptors.batch()
  Object.assign(reply,{entities:['统计口径'],synonyms:['统计口径'],questions:['什么是口径？'],quote:'口径又称「统计口径」。'})
  assert.equal(await run(),'done')
  const entry=descriptors.get('business:1')
  assert.deepEqual(entry.payload.synonyms,['统计口径'])
  assert.deepEqual(descriptors.matches('什么是口径'),[entry.id])
  assert.equal(enhancementOverview(service).items.length,0)
  assert.equal(await run(),'idle')
  assert.equal(calls.length,1)
})
for(const approve of [true,false])test('混合建议按项分流，'+(approve?'通过时合并同字段':'驳回保留已自动采用的内容'),async t=>{
  const {descriptors,service,reply,run}=fixture(t)
  Object.assign(reply,{questions:['什么是口径？','每日活跃人数怎么计算？'],synonyms:['新增用户'],conditions:['适用于全部项目'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const [item]=enhancementOverview(service).items
  const id='business:1'
  assert.deepEqual(item.review.review.suggestions.questions,['每日活跃人数怎么计算？'])
  assert.deepEqual(descriptors.get(id).payload.entities,['到访用户'])
  assert.deepEqual(descriptors.get(id).payload.questions,['什么是口径？'])
  assert.deepEqual(descriptors.matches('每日活跃人数'),[])
  assert.deepEqual(descriptors.get(id).payload.conditions,[])
  assert.equal(await run(),'idle')
  decideEnhancement(service,{revision:item.revision,approve},{isAdmin:true,actor_name:'测试'})
  assert.deepEqual(descriptors.get(id).payload.questions,approve?reply.questions:['什么是口径？'])
  assert.deepEqual(descriptors.get(id).payload.entities,['到访用户'])
  assert.deepEqual(descriptors.matches('每日活跃人数'),approve?[id]:[])
  assert.equal(await run(),'idle')
})
test('截短条件、否定别名、变更分母和 schema 都必须审核',async t=>{
  const {db,descriptors,service,reply,run}=fixture(t)
  const quote='每周到访用户不等于新增用户，不能简称「活跃用户」。'
  db.prepare("UPDATE memory_entries SET body=? WHERE entry_id='1'").run(quote+'仅限 da.ads_daily 的首日新增用户。')
  descriptors.batch()
  Object.assign(reply,{questions:['什么是到访用户？','money.ads_daily 的首日新增用户？'],synonyms:['新增用户','活跃用户'],conditions:['首日新增用户'],quote})
  assert.equal(await run(),'review')
  const pending=enhancementOverview(service).items[0].review.review.suggestions
  for(const k of ['questions','synonyms','conditions'])assert.deepEqual(pending[k],reply[k])
})
test('混合建议待审时人工改动使旧建议作废，锁定字段不自动覆盖',async t=>{
  const {descriptors,service,reply,run}=fixture(t)
  const id='business:1'
  descriptors.edit({...descriptors.get(id),lock:['entities']})
  Object.assign(reply,{questions:['什么是口径？'],conditions:['每周'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const [item]=enhancementOverview(service).items
  assert.deepEqual(descriptors.get(id).payload.entities,[])
  assert.deepEqual(descriptors.get(id).payload.questions,reply.questions)
  descriptors.edit({...descriptors.get(id),lock:['expressions']})
  assert.throws(()=>decideEnhancement(service,{revision:item.revision,approve:true},{isAdmin:true}),/已处理/)
  assert.equal(enhancementOverview(service).counts.stale,1)
})

test('旧待审项仅在授权范围内本地分流，配额用尽不重调，旧页面提交失效',async t=>{
  const {db,service,descriptors,config,calls,run}=fixture(t)
  const {id,revision,fingerprint}=descriptors.get('business:1')
  const scope={workspace_id:'w',project_id:'p',kind:'memory',owner_level:'project',stamp:'2020-01-01'}
  const legacy={source:fingerprint,model:'mock',generated_at:1,auto:{entities:['到访用户']},
    review:{suggestions:{questions:['口径是什么？','每天有多少人？']},quote:'每周到访用户'}}
  db.prepare("INSERT INTO description_jobs(id,revision,fingerprint,scope,state,review,updated) VALUES(?,?,?,?,'review',?,1)")
    .run(id,revision,fingerprint,JSON.stringify(scope),JSON.stringify(legacy))
  service.inspectionModel.status=()=>({usage:{enhance:50}})
  config.policy.pause_all=true
  assert.equal(await run(),'disabled')
  config.policy.pause_all=false
  config.scopes.projects=[]
  assert.equal(await run(),'paused')
  assert.equal(descriptors.get(id).revision,revision)
  config.scopes.all=true
  assert.equal(await run(),'paused')
  const [item]=enhancementOverview(service).items
  assert.notEqual(item.revision,revision)
  assert.deepEqual(item.review.applied,{entities:['到访用户'],questions:['口径是什么？']})
  assert.deepEqual(item.review.review.suggestions,{questions:['每天有多少人？']})
  assert.throws(()=>decideEnhancement(service,{revision,approve:true},{isAdmin:true}),/已处理/)
  assert.equal(await run(),'paused')
  assert.equal(descriptors.get(id).revision,item.revision)
  assert.equal(calls.length,0)
})
test('只采用独立明示的完整范围，截掉例外和伪造引用不得自动通过',async t=>{
  for(const [body,expected] of [['适用范围：首日用户。','done'],['适用范围：首日用户。\n例外：测试账号。','review']]){
    const {db,descriptors,reply,run}=fixture(t)
    db.prepare("UPDATE memory_entries SET body=? WHERE entry_id='1'").run(body)
    descriptors.batch()
    Object.assign(reply,{entities:[],conditions:['首日用户'],quote:'适用范围：首日用户。'})
    assert.equal(await run(),expected)
    assert.deepEqual(descriptors.get('business:1').payload.conditions,expected==='done'?['首日用户']:[])
  }
  const {reply,descriptors,run}=fixture(t)
  Object.assign(reply,{questions:['什么是口径？'],quote:'无关的伪造证据'})
  assert.equal(await run(),'ready')
  assert.equal(descriptors.get('business:1').origin,'rules')
})

test('统一审核按项目分页，保留描述证据、历史和审核权限',async t=>{
  const {service,db,reply,run}=fixture(t)
  Object.assign(reply,{synonyms:['来访人数'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const seed=db.prepare(`INSERT INTO description_jobs(id,revision,fingerprint,scope,state,review,updated)
    SELECT id,?,fingerprint,scope,'review',review,updated FROM description_jobs WHERE revision=?`)
  const revision=enhancementOverview(service).items[0].revision
  for (let index=0; index<25; index++) seed.run(1000+index,revision)
  const scope={workspace_id:'w',project_id:'p',kind:'description'}
  assert.throws(()=>reviewQueue(service,scope,false),{httpStatus:403})
  const first=reviewQueue(service,{...scope,limit:'20'},true)
  assert.equal(first.total,26)
  assert.equal(first.items.length,20)
  assert.equal(reviewQueue(service,{...scope,offset:'20',limit:'20'},true).items.length,6)
  assert.equal(reviewQueue(service,{...scope,project_id:'other'},true).items.length,0)
  const {review_id}=first.items[0]
  const api=readReviewResource(service,'reviews',{...scope,limit:20})
  assert.deepEqual(api.items.map(r=>r.review_id),first.items.map(r=>r.review_id))
  assert.equal(api.counts.description,26)
  assert.ok(api.items.every(r=>!r.permissions.decide&&!r.allowed_actions.length))
  const principal=ownerPrincipal({workspaces:()=>[]},{client_type:'mcp'})
  const call=(name,args)=>runTeamOperation({service,principal,...teamToolOperation(name,args)})
  assert.deepEqual(call('list_reviews',{...scope,limit:20}),api)
  assert.equal(call('get_review',{review_id}).permissions.decide,false)
  assert.equal(call('get_review_source',{review_id}).quote,'每周到访用户')
  assert.throws(()=>call('get_review',{review_id,project_id:'other'}),/范围不一致/)
  for(const denied of [{grants:[],client_type:'mcp'},ownerPrincipal({workspaces:()=>[]},{client_type:'data-agent'})]){
    assert.throws(()=>runTeamOperation({service,principal:denied,method:'GET',route:'reviews',
      input:{isAdmin:true,reviewReader:true}}),{status:403})
  }
  assert.throws(()=>runTeamOperation({service,principal,method:'POST',route:'reviews/'+review_id+'/decisions',
    input:{decision:'accept'}}),{status:403})
  assert.throws(()=>reviewDecision(service,{review_id,decision:'accept'},true,principal),{httpStatus:403})
  assert.throws(()=>reviewDetail(service,{review_id,project_id:'other'},true),/范围不一致/)
  assert.equal(reviewSource(service,{review_id},true).quote,'每周到访用户')
  assert.throws(()=>reviewDecision(service,{review_id,decision:'accept'},false),{httpStatus:403})
  assert.throws(()=>reviewDecision(service,{review_id,decision:'accept'},true,{}),{httpStatus:403})
  const admin={isAdmin:true,actor_name:'测试'}
  assert.deepEqual(reviewDecision(service,{review_id,decision:'accept'},true,admin),{approved:true})
  assert.throws(()=>reviewDecision(service,{review_id,decision:'accept'},true,admin),/已处理/)
  const history=reviewQueue(service,{...scope,status:'confirmed'},true).items
  assert.equal(history.length,1)
  assert.equal(history[0].reviewer,'测试')
  const next=reviewQueue(service,scope,true).items[0]
  reviewDecision(service,{review_id:next.review_id,decision:'reject'},true,admin)
  assert.equal(reviewQueue(service,{...scope,status:'rejected'},true).items.length,1)
})

test('同项目描述待审项按目录隔离，旧任务可从正式记忆恢复目录并审核',async t=>{
  const {service,db,reply,run,descriptors}=fixture(t)
  db.exec(`UPDATE memory_entries SET context_id='a' WHERE entry_id='1';
    INSERT INTO memory_entries VALUES ('3','口径','每周到访用户','published','2020-01-02','project','w','p','b')`)
  descriptors.batch()
  Object.assign(reply,{synonyms:['来访人数'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  assert.equal(await run(),'review')
  const queue=context_id=>reviewQueue(service,{workspace_id:'w',project_id:'p',kind:'description',context_id},true).items
  const sources=context_id=>queue(context_id).map(item=>item.source_id).sort()
  assert.deepEqual(sources(),['business:1','business:3'])
  assert.deepEqual(sources('a'),['business:1'])
  assert.deepEqual(sources('b'),['business:3'])
  assert.equal(db.prepare("SELECT json_extract(scope,'$.context_id') AS ctx FROM description_jobs WHERE id='business:1'").get().ctx,'a')

  db.exec("UPDATE description_jobs SET scope=json_remove(scope,'$.context_id') WHERE id='business:1'")
  assert.deepEqual(sources('a'),['business:1'])
  assert.deepEqual(sources('b'),['business:3'])
  assert.deepEqual(sources(),['business:1','business:3'])
  const {review_id}=queue('a')[0]
  assert.equal(reviewDetail(service,{review_id,context_id:'a'},true).context_id,'a')
  assert.deepEqual(reviewDecision(service,{review_id,decision:'accept'},true,{isAdmin:true,actor_name:'测试'}),{approved:true})
})

test('来源目录变更后不能采用原目录的建议，旧任务不跨项目推断目录',async t=>{
  const {service,db,reply,run,descriptors}=fixture(t)
  db.exec("UPDATE memory_entries SET context_id='a' WHERE entry_id='1'")
  descriptors.batch()
  Object.assign(reply,{synonyms:['来访人数'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const {revision}=enhancementOverview(service).items[0]
  db.exec("UPDATE memory_entries SET context_id='b' WHERE entry_id='1'")
  assert.throws(()=>decideEnhancement(service,{revision,approve:true},{isAdmin:true}),/来源已变化/)
  db.exec(`UPDATE description_jobs SET scope=json_remove(scope,'$.context_id');
    UPDATE memory_entries SET project_id='other' WHERE entry_id='1'`)
  const scope={workspace_id:'w',project_id:'p',kind:'description',status:'superseded'}
  assert.equal(reviewQueue(service,scope,true).items.length,1)
  assert.deepEqual(reviewQueue(service,{...scope,context_id:'b'},true).items,[])
})

function seedLegacy(db,descriptors,count){
  const add=db.prepare("INSERT INTO memory_entries VALUES (?,'口径','每周到访用户','published','2020-01-01','project','w','p',NULL)")
  for(let i=0;i<count;i++)add.run('old'+i)
  while(descriptors.batch()){}
  const scope=JSON.stringify({workspace_id:'w',project_id:'p',kind:'memory',owner_level:'project',stamp:'2020-01-01'})
  const insert=db.prepare("INSERT INTO description_jobs(id,revision,fingerprint,scope,state,review,updated) VALUES(?,?,?,?,'review',?,?)")
  for(let i=0;i<=count;i++){
    const tail=i===count
    const {id,revision,fingerprint}=descriptors.get(tail?'business:1':'business:old'+i)
    const legacy={source:!tail&&i%2?'过期指纹':fingerprint,model:'mock',generated_at:1,auto:{entities:['到访用户']},
      review:{suggestions:{questions:['口径是什么？']},quote:tail?'每周到访用户':'原文没有的引文'}}
    insert.run(id,revision,fingerprint,scope,JSON.stringify(legacy),tail?2:1)
  }
}

for(const count of [0,19,20,21,40])test(`旧待审轮转：${count} 条无法复核后仍能处理有效尾项`,async t=>{
  const {db,descriptors,run,calls,service}=fixture(t)
  seedLegacy(db,descriptors,count)
  const blocked=db.prepare("SELECT * FROM description_jobs WHERE id!='business:1' ORDER BY revision")
  const before=blocked.all()
  const prepare=db.prepare.bind(db)
  let checks=0
  t.mock.method(db,'prepare',sql=>{
    if(sql.includes('AND d.revision=?'))checks++
    return prepare(sql)
  })
  const save=t.mock.method(service.descriptors,'save')
  for(let round=1;round<=4;round++){
    checks=0
    assert.equal(await run(),'idle')
    assert.equal(checks,Math.min(20,count+(round===1?1:0)))
    assert.equal(save.mock.callCount(),round*20>count?1:0)
    assert.deepEqual(blocked.all(),before)
    assert.equal(calls.length,0)
  }
  assert.deepEqual(descriptors.get('business:1').payload.questions,['口径是什么？'])
  assert.equal(enhancementOverview(service).counts.done,1)
})

test('每轮重连仍能越过 40 条无效记录，第三轮复核尾项且不重复应用',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'nebula-queue-'))
  const path=join(dir,'queue.db')
  try{
    const {db,descriptors,service,run,calls}=fixture(t,path)
    db.exec('BEGIN')
    seedLegacy(db,descriptors,40)
    db.exec('COMMIT')
    const blocked="SELECT * FROM description_jobs WHERE id!='business:1' ORDER BY revision"
    const before=db.prepare(blocked).all()
    for(let round=1;round<=4;round++){
      const connection=round===1?db:new DatabaseSync(path)
      try{
        service.database.db=connection
        service.descriptors=descriptorStore(service.database)
        const save=t.mock.method(service.descriptors,'save')
        assert.equal(await run(),'idle')
        assert.equal(save.mock.callCount(),round===3?1:0)
        assert.equal(enhancementOverview(service).counts.done??0,round>=3?1:0)
        assert.deepEqual(connection.prepare(blocked).all(),before)
        assert.equal(calls.length,0)
      }finally{connection.close()}
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})

import {manageSmartReviews,runSmartReviews} from '../lib/reviews/smart-review.mjs'
import {overview as smartOverview} from '../lib/reviews/smart-ledger.mjs'

test('默认人工，智能审核仅通过保留完整主题的问法，撤销后保留原描述并防止重复通过',async t=>{
  const {service,descriptors,reply,run}=fixture(t)
  let settings
  service.configRecord=(_,key)=>key==='smart-review'?settings:{universal:true}
  service.saveConfigRecord=(_,key,value)=>{settings=value}
  const admin={isAdmin:true,actor_name:'本人'}
  Object.assign(reply,{questions:['如何理解口径？'],quote:'每周到访用户'})
  assert.equal(await run(),'review')
  const before=descriptors.get('business:1').payload
  assert.deepEqual(runSmartReviews(service),[])
  const body={kind:'description',mode:'smart'}
  assert.throws(()=>manageSmartReviews(service,body,{}),/管理员/)
  assert.throws(()=>manageSmartReviews(service,{...body,kind:'profile'},admin),/无效/)
  manageSmartReviews(service,body,admin)
  assert.deepEqual(runSmartReviews(service),[{kind:'description',status:'accepted'}])
  assert.ok(descriptors.get('business:1').payload.questions.includes('如何理解口径？'))
  const undo=smartOverview(service).records[0].seq
  assert.throws(()=>manageSmartReviews(service,{undo},{}),/管理员/)
  manageSmartReviews(service,{undo},admin)
  assert.deepEqual(descriptors.get('business:1').payload,before)
  assert.equal(reviewQueue(service,{kind:'description',status:'pending'},true).items.length,1)
  assert.deepEqual(runSmartReviews(service),[])
  assert.throws(()=>manageSmartReviews(service,{undo},admin),/撤销/)
})

test('推断限制不自动发布，来源变化后不覆盖人工描述',async t=>{
  for(const restricted of [true,false]){
    const {service,descriptors,reply,run}=fixture(t)
    const read=service.configRecord
    service.configRecord=(type,key)=>key==='smart-review'?{description:'smart'}:read(type,key)
    Object.assign(reply,{questions:['请解释口径'],quote:'每周到访用户',...(restricted?{conditions:['仅工作日']}: {})})
    assert.equal(await run(),'review')
    assert.equal(runSmartReviews(service)[0].status,restricted?'held':'accepted')
    if(restricted)continue
    const {current,fingerprint}=descriptors.inspect('business:1')
    descriptors.save({id:'business:1',revision:current.revision,fingerprint,payload:{...current.payload,questions:['人工问题']}})
    assert.throws(()=>manageSmartReviews(service,{undo:1},{isAdmin:true}),/更新/)
    assert.ok(descriptors.get('business:1').payload.questions.includes('人工问题'))
  }
})
