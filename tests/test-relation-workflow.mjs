import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { RelationAiJobs, relationAiSchema } from '../lib/inspection/job-queue.mjs'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { MemoryRelations } from '../lib/relations/memory-relations.mjs'
import { SourceArchive } from '../lib/storage/source-archive.mjs'
import { handleTeamInspection } from '../lib/team/team-inspection.mjs'
import { auditRelations, checkMaintenancePath } from '../lib/relations/relation-maintenance.mjs'

import { readReviewResource, reviewQueue, reviewDetail, reviewDecision, reviewSource } from '../lib/reviews/review-resources.mjs'

const workspace_id = 'studio'
const project_id = 'P000001'
const workspace = { workspace_id, name:'测试空间', schema_version:1, storage:'native' }

function setup(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-relation-workflow-'))
  const root = path.join(scratch,'db')
  const db = MemoryDatabase.open(root)
  t.after(()=>{ db.close(); fs.rmSync(scratch,{ recursive:true,force:true }) })
  db.relationMaintenance.configure({ enabled:true })
  new SourceArchive(root,db.db)
  db.writeRecord('workspaces','','studio',workspace,false)
  const state = { projects:{ [project_id]:{ name:'测试项目' } },items:[] }
  db.saveBusiness(workspace_id,state)
  db.writeRecord('bindings',workspace_id,project_id+'_C001',{project_id,context_id:'C001',work_directory:root,owner:'data-agent'})
  return { db, state, root, relations:new MemoryRelations(root,db) }
}

function row(id,definition) {
  return { id, project_id, level:'project', status:'confirmed', concept_key:'level-denominator',
    title:'主线关卡到达 人数漏斗', scope:'注册后首日的主线关卡', definition }
}

const scope = { workspace_id, project_id }
const choices = id=>({ ...scope,id,reviewer:'测试审核人', reason:'已核对来源、版本和适用范围' })

test('已提交的入库变更形成可复核候选，重复保存不重复，确认通过现有关联写入', t=>{
  const { db,state,relations } = setup(t)
  assert(db.relationMaintenance)
  db.saveBusiness(workspace_id,{ ...state,items:[row('old','分母取首关闯关人数')] })
  assert.equal(db.relationMaintenance.list(scope).length,0)
  const items = [row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')]
  db.saveBusiness(workspace_id,{ ...state,items })
  const [candidate] = db.relationMaintenance.list(scope)
  assert.equal(candidate.type,'difference')
  assert.equal(candidate.status,'pending')
  const pendingQueue = db.relationMaintenance.queue({ kind:'candidates' })
  assert.deepEqual(pendingQueue.map(item=>item.id),[candidate.id])
  assert.equal(pendingQueue[0].workspace_id,workspace_id)
  assert.equal(pendingQueue[0].project_id,project_id)
  assert.equal(pendingQueue[0].titles.length,2)
  assert.equal(Object.hasOwn(pendingQueue[0],'decisions'),false)
  assert.equal(db.relationMaintenance.detail({ ...scope,id:candidate.id }).endpoints.length,2)
  db.saveBusiness(workspace_id,{ ...state,items })
  assert.equal(db.relationMaintenance.list(scope).length,1)
  assert.equal(relations.stored().length,0)
  const service = {database:db}
  const [review] = reviewQueue(service,{...scope,kind:'relation'},false).items
  const resource = {review_id:review.review_id}
  assert.deepEqual(reviewDetail(service,resource,false).allowed_actions,['confirm','reject','defer'])
  assert.equal(reviewSource(service,resource,false).endpoints.length,2)
  assert.throws(()=>reviewDecision(service,{...resource,...choices(candidate.id),decision:'PASS'},false,{isAdmin:true}),/不允许/)
  const deferred = reviewDecision(service,{...resource,...choices(candidate.id),decision:'defer'},false,{isAdmin:true})
  assert.equal(deferred.status,'deferred')
  assert.equal(db.relationMaintenance.queue({ ...scope,kind:'candidates' })[0].status,'deferred')
  assert.equal(db.relationMaintenance.review({ ...choices(candidate.id), decision:'defer' }).decisions.length,1)
  const approved = db.relationMaintenance.review({ ...choices(candidate.id), decision:'confirm' })
  assert.equal(approved.status,'confirmed')
  assert.deepEqual(db.relationMaintenance.queue({ ...scope,kind:'candidates' }),[])
  assert.deepEqual(approved.decisions.map(item=>item.decision),['defer','confirm'])
  assert.equal(approved.decisions[1].reason,choices(candidate.id).reason)
  assert.equal(relations.stored()[0].type,'difference')
  assert.equal(db.relationMaintenance.review({ ...choices(candidate.id),decision:'confirm' }).status,'confirmed')
  assert.equal(relations.stored().length,1)
})

test('处理依据选填，空白暂缓可重试，审核回执可省略理由', t=>{
  const { db,state,relations } = setup(t)
  db.saveBusiness(workspace_id,{ ...state,items:[
    row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')
  ] })
  const [candidate] = db.relationMaintenance.list(scope)
  const input = { ...scope,id:candidate.id,reviewer:'网页手动审核' }
  assert.throws(()=>db.relationMaintenance.review({ ...input,decision:'defer',reason:{text:'invalid'} }),/确认依据无效/)
  assert.throws(()=>db.relationMaintenance.review({ ...input,decision:'defer',reason:'字'.repeat(1001) }),/确认依据无效/)
  const deferred = db.relationMaintenance.review({ ...input,decision:'defer' })
  assert.equal(deferred.status,'deferred')
  assert.equal(Object.hasOwn(deferred.decisions[0],'reason'),false)
  const retried = db.relationMaintenance.review({ ...input,decision:'defer',reason:'   ' })
  assert.deepEqual(retried.decisions,deferred.decisions)
  const confirmed = db.relationMaintenance.review({ ...input,decision:'confirm',reason:'' })
  assert.equal(confirmed.status,'confirmed')
  assert.equal(confirmed.decisions.length,2)
  assert.equal(Object.hasOwn(confirmed.decisions[1],'reason'),false)
  assert.equal(Object.hasOwn(relations.stored()[0],'reason'),false)
})

test('事务回滚不登记候选，条目修订后旧候选无法确认，候选范围不能外扩', t=>{
  const { db,state,relations } = setup(t)
  const items = [row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')]
  assert.throws(()=>db.transaction(()=>{
    db.saveBusiness(workspace_id,{ ...state,items })
    throw new Error('rollback fixture')
  }),/rollback fixture/)
  assert.equal(db.relationMaintenance.list(scope).length,0)
  db.saveBusiness(workspace_id,{ ...state,items })
  const [original] = db.relationMaintenance.list(scope)
  assert.throws(()=>db.relationMaintenance.review({ ...choices(original.id), project_id:'P000002', decision:'confirm' }),/范围|找不到/)
  db.saveBusiness(workspace_id,{ ...state,items:[items[0],row('new','分母取观察满 24 小时的全部新增人数')] })
  assert.equal(db.relationMaintenance.review({ ...choices(original.id),decision:'confirm' }).status,'stale')
  assert.equal(relations.stored().length,0)
  const next = db.relationMaintenance.list(scope).find(item=>item.status==='pending')
  assert(next)
  assert.equal(db.relationMaintenance.review({ ...choices(next.id),decision:'reject' }).status,'rejected')
  assert.equal(relations.stored().length,0)
})


test('当前问题列表只展示可访问的端点，复查后移除已解决问题', t=>{
  const { db,state } = setup(t)
  const { relationMaintenance } = db
  db.saveBusiness(workspace_id,{ ...state,items:[row('visible','测试条目')] })
  const from = 'business:'+JSON.stringify([workspace_id,'native/visible'])
  const to = 'business:'+JSON.stringify(['foreign-workspace','native/private-missing'])
  db.writeRecord('relations','','edges',[{ from,to,type:'related' }])
  relationMaintenance.manualAudit()
  const [issue] = relationMaintenance.queue({ ...scope,kind:'issues' })
  const api=readReviewResource({database:db},'reviews',{...scope,kind:'relation'})
  assert.deepEqual(api.issues,[issue])
  assert.equal(api.counts.relation,api.items.length+1)
  assert.equal(api.queue_total,api.total+1)
  assert.equal(issue.kind,'edge-dangling')
  assert.equal(issue.references[0].id,from)
  assert.equal(issue.unavailable_count,1)
  assert.ok(issue.first_seen && issue.last_seen)
  assert.doesNotMatch(JSON.stringify(issue),/foreign-workspace|private-missing/)
  assert.equal(relationMaintenance.queue({ kind:'issues' }).length,1)
  db.writeRecord('relations','','edges',[])
  relationMaintenance.manualAudit(scope)
  assert.deepEqual(relationMaintenance.queue({ kind:'issues' }),[])
})

test('只读巡检预览不保存报告，且禁止在数据根内写输出', t=>{
  const { db,root } = setup(t)
  const target = path.join(root,'mistaken-report.json')
  assert.equal(auditRelations(root).trigger,'manual')
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM scans').get().n,0)
  assert.throws(()=>checkMaintenancePath(root,target),/数据根之外/)
  assert.equal(fs.existsSync(target),false)
})

test('已有关系改变会让候选失效，覆盖关系必须显式确认', t=>{
  const { db,state,relations } = setup(t)
  const first = row('old','分母取首关闯关人数')
  const second = row('new','分母取同组全部新增人数')
  db.saveBusiness(workspace_id,{ ...state,items:[first,second] })
  const [candidate]=db.relationMaintenance.list(scope)
  const { from,to }=candidate
  relations.confirm([{ id:from },{ id:to }],{ from,to,type:'related',reason:'已有核对记录' })
  assert.equal(db.relationMaintenance.settings(scope).pending_count,0)
  assert.equal(db.relationMaintenance.list(scope)[0].status,'stale')
  assert.equal(db.relationMaintenance.review({ ...choices(candidate.id),decision:'confirm' }).status,'stale')
  db.saveBusiness(workspace_id,{ ...state,items:[first,row('new','分母取观察满 24 小时的新增人数')] })
  const next=db.relationMaintenance.list(scope).find(item=>item.status==='pending')
  assert(next && next.existing.type==='related')
  assert.throws(()=>db.relationMaintenance.review({ ...choices(next.id),decision:'confirm' }),/明确确认替换/)
  assert.equal(relations.stored()[0].type,'related')
  const result=db.relationMaintenance.review({ ...scope,id:next.id,reviewer:'网页手动审核',
    decision:'confirm',replace_existing:true })
  assert.equal(result.status,'confirmed')
  assert.equal(relations.stored()[0].type,'difference')
  assert.equal(Object.hasOwn(relations.stored()[0],'reason'),false)
})

test('保存确认回执失败时，正式关系与审核状态同时回滚', t=>{
  const { db,state,root,relations } = setup(t)
  db.saveBusiness(workspace_id,{ ...state,items:[row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')] })
  const [candidate] = db.relationMaintenance.list(scope)
  const ledger=new DatabaseSync(path.join(root,'nebula.sqlite3'))
  try {
    ledger.exec("CREATE TRIGGER fail_review BEFORE UPDATE OF status ON candidates WHEN NEW.status='confirmed' BEGIN SELECT RAISE(ABORT,'fixture'); END")
    assert.throws(()=>db.relationMaintenance.review({ ...choices(candidate.id),decision:'confirm' }),/fixture/)
    assert.equal(relations.stored().length,0)
    assert.equal(db.relationMaintenance.list(scope)[0].status,'pending')
    ledger.exec('DROP TRIGGER fail_review')
    assert.equal(db.relationMaintenance.review({ ...choices(candidate.id),decision:'confirm' }).status,'confirmed')
  } finally { ledger.close() }
})

test('记忆版本或生效范围标注写入后也触发增量检查', t=>{
  const { db } = setup(t)
  const calls=[]
  const committed=db.relationMaintenance.committed.bind(db.relationMaintenance)
  db.relationMaintenance.committed=changes=>{
    if (changes.entries.length || changes.archives.length) calls.push(changes)
    committed(changes)
  }
  db.writeRecord('context_annotations',workspace_id,'P000001_C000001/path-hash',{
    path:'native/entry-fixture', versions:['1.0.4'],
    validity:{ from:'2026-11-01',to:null,evidence:'已核对范围' }
  })
  assert.deepEqual(calls,[{ entries:[JSON.stringify([workspace_id,'entry-fixture'])],archives:[] }])
})

const aiScope = { ...scope, context_id:'C001' }
const aiId = id => 'business:'+JSON.stringify([workspace_id,'native/'+id])

function proposal(pair, task='discover_existing', action='add', type='difference') {
  return { ...aiScope, from:pair.endpoints[0].id, to:pair.endpoints[1].id,
    snapshot:pair.snapshot, task, action, type, reason:'内部分母定义需要对照',
    quotes:{ from:pair.endpoints[0].body, to:pair.endpoints[1].body } }
}

test('AI 建议进入原队列，和规则候选去重并保留双方证据', t=>{
  const { db,state,relations } = setup(t)
  db.saveBusiness(workspace_id,{ ...state,items:[row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')] })
  const maintenance=db.relationMaintenance
  const [rule]=maintenance.list(scope)
  const pair=maintenance.advicePair({ ...aiScope,from:rule.to,to:rule.from })
  const request=proposal(pair)
  assert.equal(maintenance.submitAdvice(request).id,rule.id)
  assert.equal(maintenance.submitAdvice(request).id,rule.id)
  const queued=maintenance.queue({ ...scope,kind:'candidates' })
  assert.equal(queued.length,1)
  assert.equal(queued[0].ai_task,'discover_existing')
  const detail=maintenance.detail({ ...scope,id:rule.id })
  assert.equal(detail.rule,true)
  assert.equal(detail.evidence,rule.evidence)
  assert.deepEqual(detail.ai.quotes,{ from:'分母取同组全部新增人数',to:'分母取首关闯关人数' })
  assert.deepEqual(relations.stored(),[])
  assert.equal(maintenance.review({ ...choices(rule.id),decision:'confirm' }).status,'confirmed')
  assert.equal(relations.stored()[0].type,'difference')
})

test('规则在 AI 建议之后运行时合并来源，修订和证据校验拦截无效建议', t=>{
  const { db,state,relations } = setup(t)
  const maintenance=db.relationMaintenance
  maintenance.configure({enabled:false})
  const items=[row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')]
  db.saveBusiness(workspace_id,{ ...state,items })
  const pair=maintenance.advicePair({ ...aiScope,from:aiId('old'),to:aiId('new') })
  const request=proposal(pair,'match_new')
  assert.throws(()=>maintenance.advicePair({ ...aiScope,from:aiId('old'),to:aiId('missing') }),/不可用|找不到/)
  assert.throws(()=>maintenance.submitAdvice({ ...request,quotes:{ ...request.quotes,to:'模型编造的摘录' } }),/原文/)
  const submitted=maintenance.submitAdvice(request)
  assert.equal(maintenance.detail({ ...scope,id:submitted.id }).rule,undefined)
  maintenance.manualAudit(scope)
  const merged=maintenance.detail({ ...scope,id:submitted.id })
  assert.equal(merged.rule,true)
  assert.equal(merged.ai.task,'match_new')
  assert.equal(maintenance.list(scope).length,1)
  db.saveBusiness(workspace_id,{ ...state,items:[items[0],{ ...items[1],definition:'口径修订' }] })
  assert.throws(()=>maintenance.submitAdvice(request),/变化|过期/)
  assert.equal(maintenance.review({ ...choices(submitted.id),decision:'confirm' }).status,'stale')
  assert.equal(maintenance.queue({ ...scope,kind:'candidates' }).length,0)
  assert.deepEqual(relations.stored(),[])
})

test('复核已有关系时保留原关系，替换和撤销要求显式确认', t=>{
  const { db,state,relations } = setup(t)
  const maintenance=db.relationMaintenance
  maintenance.configure({enabled:false})
  db.saveBusiness(workspace_id,{ ...state,items:[row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')] })
  const query={ ...aiScope,from:aiId('old'),to:aiId('new') }
  relations.confirm([{id:query.from},{id:query.to}],{ from:query.from,to:query.to,type:'related',reason:'旧依据' })
  const original=relations.stored()
  const snapshot=maintenance.advicePair(query)
  const keep=maintenance.submitAdvice(proposal(snapshot,'review_existing','keep','related'))
  maintenance.review({ ...choices(keep.id),decision:'confirm' })
  assert.deepEqual(relations.stored(),original)
  const replace=maintenance.submitAdvice(proposal(snapshot,'review_existing','replace','difference'))
  assert.throws(()=>maintenance.review({ ...choices(replace.id),decision:'confirm' }),/明确确认替换/)
  maintenance.review({ ...choices(replace.id),decision:'confirm',replace_existing:true })
  assert.equal(relations.stored()[0].type,'difference')
  const changed=maintenance.advicePair(query)
  const withdraw=maintenance.submitAdvice(proposal(changed,'review_existing','remove','difference'))
  assert.throws(()=>maintenance.review({ ...choices(withdraw.id),decision:'confirm' }),/明确确认撤销/)
  const confirmed=maintenance.review({ ...choices(withdraw.id),decision:'confirm',remove_existing:true })
  assert.equal(confirmed.existing.type,'difference')
  assert.equal(confirmed.decisions[0].remove_existing,true)
  assert.deepEqual(relations.stored(),[])
})

test('后台 AI 默认关闭，启用后增量任务去重，建议仍需要人工确认', t=>{
  const { db,state,relations } = setup(t)
  const m=db.relationMaintenance
  const earlier=row('old','分母取首关闯关人数')
  const later=row('new','分母取同组全部新增人数')
  db.saveBusiness(workspace_id,{ ...state,items:[earlier] })
  assert.equal(m.aiStatus(aiScope).enabled,false)
  assert.equal(m.claimAi(aiScope),null)
  m.configureAi({ enabled:true,max_pairs:2 })
  db.saveBusiness(workspace_id,{ ...state,items:[earlier,later] })
  m.committed({entries:[JSON.stringify([workspace_id,'new'])],archives:[]})
  assert.equal(m.aiStatus(aiScope).counts.pending,1)
  const job=m.claimAi(aiScope)
  assert.equal(job.task,'match_new')
  assert.equal(job.endpoints.length,2)
  assert.equal(m.claimAi(aiScope),null)
  assert.throws(()=>m.finishAi({ ...aiScope,id:job.id,lease:'wrong',result:{skip:true} }),/领取|失效/)
  const {status,candidate_id}=m.finishAi({ ...aiScope,id:job.id,lease:job.lease,result:{
    action:'add',type:'difference',reason:'分母口径不同',
    quotes:{from:job.endpoints[0].body,to:job.endpoints[1].body}
  } })
  assert.equal(status,'done')
  assert.equal(m.finishAi({ ...aiScope,id:job.id,lease:job.lease,result:{skip:true} }).candidate_id,candidate_id)
  assert.equal(m.queue({ ...scope,kind:'candidates' }).length,1)
  assert.equal(m.detail({ ...scope,id:candidate_id }).ai.task,'match_new')
  assert.deepEqual(relations.stored(),[])
  m.review({ ...choices(candidate_id),decision:'confirm' })
  assert.equal(relations.stored().length,1)
})

test('团队入口重领同项目新增巡检，旧租约失效且有效回传只登记一个待审候选', async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const {db,state,relations}=setup(t)
  const maintenance=db.relationMaintenance
  const earlier=row('old','分母取首关闯关人数')
  const later=row('new','分母取同组全部新增人数')
  db.saveBusiness(workspace_id,{...state,items:[earlier]})
  maintenance.configureAi({enabled:true,max_pairs:1})
  db.saveBusiness(workspace_id,{...state,items:[earlier,later]})
  const [ruleCandidate]=maintenance.list(scope)
  assert.equal(ruleCandidate.type,'difference')
  assert.equal(ruleCandidate.status,'pending')

  const principal={id:'team-member',grants:[{layer:'project',...scope,permissions:['inspect']}]}
  const service={database:db}
  async function call(pathname,body) {
    const req=Readable.from(body===undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method=body===undefined ? 'GET' : 'POST'
    let response
    const res={
      writeHead(statusCode) { response={statusCode} },
      end(text) { response.body=JSON.parse(text) }
    }
    assert.equal(await handleTeamInspection({req,res,url:{pathname},principal,service}),true)
    return response
  }

  const base='/api/team/inspections'
  assert.deepEqual(await call(base),{statusCode:200,body:{counts:{pending:1}}})
  const claimed=await call(base+'/claims',{capabilities:['match_new']})
  assert.equal(claimed.statusCode,200)
  const first=claimed.body.job
  assert.equal(first.task,'match_new')
  assert.deepEqual(first.endpoints.map(item=>item.id).sort(),[aiId(earlier.id),aiId(later.id)].sort())
  assert.equal(maintenance.claimAi(aiScope),null)

  t.mock.timers.setTime(Date.parse(first.lease_expires_at)+1)
  const reclaimed=await call(base+'/claims',{capabilities:['match_new']})
  assert.equal(reclaimed.statusCode,200)
  const second=reclaimed.body.job
  assert.equal(second.id,first.id)
  assert.notEqual(second.lease,first.lease)
  const result={
    action:'add',type:'difference',reason:'分母口径不同',
    quotes:{from:second.endpoints[0].body,to:second.endpoints[1].body}
  }
  const submission={id:second.id,lease:second.lease,result}
  assert.equal((await call(base+'/results',{...submission,lease:first.lease})).statusCode,403)
  assert.equal(maintenance.detail({...scope,id:ruleCandidate.id}).ai,undefined)

  const finished=await call(base+'/results',submission)
  assert.deepEqual(finished,{statusCode:200,body:{id:second.id,status:'done',candidate_id:ruleCandidate.id}})
  assert.deepEqual(await call(base+'/results',submission),finished)
  assert.deepEqual(await call(base),{statusCode:200,body:{counts:{done:1}}})
  const candidates=maintenance.list(scope)
  assert.equal(candidates.length,1)
  const [candidate]=candidates
  assert.equal(candidate.status,'pending')
  assert.ok(candidate.rule)
  assert.equal(candidate.evidence,ruleCandidate.evidence)
  assert.equal(candidate.ai.reason,result.reason)
  assert.deepEqual(Object.values(candidate.ai.quotes).sort(),[earlier.definition,later.definition].sort())
  assert.deepEqual(relations.stored(),[])

  const [review]=reviewQueue(service,{...scope,kind:'relation'},false).items
  const confirmed=reviewDecision(service,{review_id:review.review_id,...choices(candidate.id),decision:'confirm'},false,{isAdmin:true})
  assert.equal(confirmed.status,'confirmed')
  assert.equal(confirmed.decisions.length,1)
  assert.deepEqual(relations.stored().map(relation=>relation.type),['difference'])
})

test('本机实例巡检 HTTP 验证授权，重领后拒绝旧租约并复用已提交的回执', async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-instance-inspection-http-'))
  const previous=process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR=root
  MemoryDatabase.prepare(root).close()
  const {activateSqliteProjectMemory,handleProjectMemory}=await import('../lib/project-memory-http.mjs')
  const service=activateSqliteProjectMemory()
  const db=service.database
  const listener=createServer(async (req,res)=>{
    if (await handleProjectMemory(req,res,new URL(req.url,'http://'+req.headers.host))) return
    res.writeHead(404,{'content-type':'application/json'})
    res.end(JSON.stringify({error:'未匹配到巡检路由'}))
  })
  t.after(async ()=>{
    listener.closeAllConnections()
    listener.close()
    await service.inspectionModel.stop()
    db.close()
    if (previous===undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  const maintenance=db.relationMaintenance
  maintenance.configure({enabled:true})
  db.writeRecord('workspaces','',workspace_id,workspace,false)
  const state={projects:{[project_id]:{name:'测试项目'}}}
  const earlier=row('old','分母取首关闯关人数')
  const later=row('new','分母取同组全部新增人数')
  db.saveBusiness(workspace_id,{...state,items:[earlier]})
  maintenance.configureAi({enabled:true,max_pairs:1})
  db.saveBusiness(workspace_id,{...state,items:[earlier,later]})
  const [candidate]=maintenance.list(scope)

  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  const origin='http://127.0.0.1:'+listener.address().port
  async function call(endpoint,options,status) {
    const response=await fetch(origin+'/api/inspections/'+endpoint,options)
    const body=await response.json()
    assert.equal(response.status,status,JSON.stringify(body))
    return body
  }
  const panel={origin,'sec-fetch-site':'same-origin','content-type':'application/json'}
  await call('authorization',{method:'POST'},403)
  const {authorization}=await call('authorization',{method:'POST',headers:panel},200)
  const headers={'x-nebula-inspector-instance':authorization.instance_id,authorization:'Bearer '+authorization.token,
    'content-type':'application/json'}
  const post=(endpoint,input,status=200)=>call(endpoint,{method:'POST',headers,body:JSON.stringify(input)},status)
  await call('queue',{},403)
  await call('queue',{headers:{...headers,'x-nebula-inspector-instance':'different'}},403)
  const status=await call('queue',{headers},200)
  assert.equal(status.instance_id,authorization.instance_id)
  assert.equal(status.result.counts.pending,1)
  const invalid=await post('claims',{capabilities:[]},400)
  assert.equal(invalid.error,'巡检任务类型无效')

  const {result:{job:first}}=await post('claims',{capabilities:['match_new']})
  assert.equal(first.task,'match_new')
  t.mock.timers.setTime(Date.parse(first.lease_expires_at)+1)
  const {result:{job:second}}=await post('claims',{capabilities:['match_new']})
  assert.equal(second.id,first.id)
  assert.notEqual(second.lease,first.lease)
  const endpoint='tasks/'+second.id+'/results'
  const result={action:'add',type:'difference',reason:'分母口径不同',
    quotes:{from:second.endpoints[0].body,to:second.endpoints[1].body}}
  const expired=await post(endpoint,{lease:first.lease,result},400)
  assert.match(expired.error,/失效/)
  const finished=await post(endpoint,{lease:second.lease,result})
  assert.deepEqual(finished,{instance_id:authorization.instance_id,result:{id:second.id,status:'done',candidate_id:candidate.id}})
  assert.deepEqual(await post(endpoint,{lease:second.lease,result}),finished)
  assert.equal(maintenance.list(scope).length,1)
  assert.deepEqual(service.relations.stored(),[])
  await call('authorization',{method:'DELETE',headers:panel},200)
  await call('queue',{headers},403)
})

test('每周后台 AI 为存量关系复核和发现排队，单次任务有上限', t=>{
  const { db,state,relations } = setup(t)
  const m=db.relationMaintenance
  const at=Date.UTC(2026,5,1)
  const items=[row('a','分母取首关闯关人数'),row('b','分母取同组全部新增人数'),
    { ...row('c','按每次进入记录关卡间隔'),concept_key:'time-between' }]
  db.saveBusiness(workspace_id,{ ...state,items })
  relations.confirm([{id:aiId('a')},{id:aiId('b')}],{ from:aiId('a'),to:aiId('b'),type:'related' })
  m.configureAi({ enabled:true,max_pairs:1 },at)
  assert.equal(m.runAiDue(at),0)
  const week=7*24*60*60*1000
  assert.equal(m.runAiDue(at+week+1000),2)
  assert.equal(m.runAiDue(at+week+1001),0)
  const jobs=[m.claimAi(aiScope,at+week+1001),m.claimAi(aiScope,at+week+1001)]
  assert.deepEqual(jobs.map(job=>job.task).sort(),['discover_existing','review_existing'])
  assert.equal(m.claimAi(aiScope,at+week+1001),null)
  assert.equal(m.finishAi({ ...aiScope,id:jobs[0].id,lease:jobs[0].lease,result:{skip:true} },at+week+1002).status,'done')
})

test('手动巡检在固定到期边界拒绝旧租约，重领后的结果只登记一次', t=>{
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(relationAiSchema)
  const jobs = new RelationAiJobs({dataset:'test',withConnection:run=>run(db)})
  const at = Date.parse('2026-12-14T12:00:00Z')
  jobs.configure(true,1,at)
  assert.equal(jobs.enqueue([{
    scope:{...scope,context_id:'C001'},
    groups:[[{id:'resume',task:'match_new'}],[{id:'timeout',task:'match_new'}]]
  }],at,at),2)

  const action = t.mock.fn(()=>({status:'done',candidate_id:'candidate'}))
  const first = jobs.claim(null,at)
  const expires = at + 5 * 60 * 1000
  assert.equal(Date.parse(first.lease_expires_at),expires)
  assert.throws(()=>jobs.finish(null,first.id,first.lease,expires,action),/失效.*重新领取/)
  const second = jobs.claim(null,expires)
  assert.equal(second.id,first.id)
  assert.equal(second.attempt,2)
  assert.notEqual(second.lease,first.lease)
  assert.throws(()=>jobs.finish(null,first.id,first.lease,expires,action),/失效/)
  assert.equal(action.mock.callCount(),0)

  const lastValid = Date.parse(second.lease_expires_at) - 1
  const receipt = jobs.finish(null,second.id,second.lease,lastValid,action)
  assert.deepEqual(receipt,{id:second.id,status:'done',candidate_id:'candidate'})
  assert.deepEqual(jobs.finish(null,second.id,second.lease,lastValid,action),receipt)
  assert.throws(()=>jobs.finish(null,second.id,second.lease,lastValid+1,action),/失效.*重新领取/)
  db.prepare('UPDATE relation_ai_jobs SET lease_until=NULL WHERE id=?').run(second.id)
  assert.throws(()=>jobs.finish(null,second.id,second.lease,lastValid,action),/失效.*重新领取/)
  assert.throws(()=>jobs.finish(null,first.id,first.lease,lastValid,action),/失效/)

  const timeout = jobs.claim(null,lastValid)
  const retry = jobs.claim(null,Date.parse(timeout.lease_expires_at))
  const final = jobs.claim(null,Date.parse(retry.lease_expires_at))
  assert.equal(final.id,'timeout')
  assert.equal(final.attempt,3)
  const finalExpiry = Date.parse(final.lease_expires_at)
  assert.equal(jobs.claim(null,finalExpiry),null)
  assert.equal(jobs.status().counts.failed,1)
  assert.throws(()=>jobs.finish(null,final.id,final.lease,finalExpiry,action),/失效/)
  assert.equal(action.mock.callCount(),1)
})

test('后台 AI 支持限次重试、超时重领、暂停和修订失效', t=>{
  const { db,state,relations } = setup(t)
  const m=db.relationMaintenance
  const earlier=row('old','分母取首关闯关人数')
  const later=row('new','分母取同组全部新增人数')
  db.saveBusiness(workspace_id,{ ...state,items:[earlier] })
  m.configureAi({ enabled:true,max_pairs:1 })
  db.saveBusiness(workspace_id,{ ...state,items:[earlier,later] })
  const at=Date.now()
  const first=m.claimAi(aiScope,at)
  assert.equal(first.attempt,1)
  const again=m.claimAi(aiScope,at+6*60*1000)
  assert.equal(again.id,first.id)
  assert.equal(again.attempt,2)
  assert.notEqual(again.lease,first.lease)
  assert.throws(()=>m.finishAi({ ...aiScope,id:first.id,lease:first.lease,result:{skip:true} },at+6*60*1000),/领取|失效/)
  assert.equal(m.finishAi({ ...aiScope,id:again.id,lease:again.lease,retry:true },at+6*60*1000).status,'pending')
  assert.equal(m.claimAi(aiScope,at+6*60*1000),null)
  const final=m.claimAi(aiScope,at+20*60*1000)
  assert.equal(final.attempt,3)
  assert.equal(m.finishAi({ ...aiScope,id:final.id,lease:final.lease,retry:true },at+20*60*1000).status,'failed')
  assert.equal(m.claimAi(aiScope,at+21*60*1000),null)
  db.saveBusiness(workspace_id,{ ...state,items:[earlier,{...later,definition:'分母修订'}] })
  const stale=m.claimAi(aiScope,at+22*60*1000)
  m.configureAi({ enabled:false })
  assert.equal(m.claimAi(aiScope,at+22*60*1000),null)
  assert.throws(()=>m.finishAi({ ...aiScope,id:stale.id,lease:stale.lease,result:{skip:true} },at+22*60*1000),/关闭/)
  m.configureAi({ enabled:true,max_pairs:1 })
  db.saveBusiness(workspace_id,{ ...state,items:[earlier,{...later,definition:'分母再次修订'}] })
  assert.equal(m.finishAi({ ...aiScope,id:stale.id,lease:stale.lease,result:{skip:true} },at+22*60*1000).status,'stale')
  assert.deepEqual(relations.stored(),[])
})

test('后台 AI 恢复成功提交后未排队的增量事件，重复补放不生成第二项', t=>{
  const { db,state } = setup(t)
  const m=db.relationMaintenance
  const earlier=row('old','分母取首关闯关人数')
  db.saveBusiness(workspace_id,{ ...state,items:[earlier] })
  m.configureAi({ enabled:true,max_pairs:1 })
  const committed=m.committed
  m.committed=()=>{throw new Error('模拟提交后进程中断')}
  try {
    db.saveBusiness(workspace_id,{ ...state,items:[earlier,row('new','分母取同组全部新增人数')] })
  } finally { m.committed=committed }
  assert.equal(m.aiStatus(aiScope).counts.pending,0)
  m.runAiDue()
  m.runAiDue()
  assert.equal(m.aiStatus(aiScope).counts.pending,1)
  assert.equal(m.claimAi(aiScope).task,'match_new')
})

test('后台 AI 配对读取不解析另一目录上下文的正文元数据', t=>{
  const { db,state } = setup(t)
  db.saveBusiness(workspace_id,{ ...state,items:[
    { ...row('a','本目录原文甲'),context_id:'C001' },
    { ...row('b','本目录原文乙'),context_id:'C001' },
    { ...row('private','其他目录正文'),context_id:'C002' }
  ] })
  db.db.exec('PRAGMA ignore_check_constraints=ON')
  db.db.prepare('UPDATE memory_entries SET attributes=? WHERE entry_id=?')
    .run('{outside scope corrupted',JSON.stringify([workspace_id,'private']))
  const pair=db.relationMaintenance.advicePair({ ...aiScope,from:aiId('a'),to:aiId('b') })
  assert.deepEqual(pair.endpoints.map(item=>item.body),['本目录原文甲','本目录原文乙'])
  assert.throws(()=>db.relationMaintenance.advicePair({ ...aiScope,from:aiId('a'),to:aiId('private') }),/不可用/)
})

test('后台 AI 对同一未关联配对的新增和周期发现只请求一次模型', t=>{
  const { db,state }=setup(t)
  const m=db.relationMaintenance
  const at=Date.now()
  const old=row('old','分母取首关闯关人数')
  db.saveBusiness(workspace_id,{...state,items:[old]})
  m.configureAi({enabled:true,max_pairs:1},at)
  db.saveBusiness(workspace_id,{...state,items:[old,row('new','分母取同组全部新增人数')]})
  const job=m.claimAi(aiScope)
  assert.equal(m.finishAi({...aiScope,id:job.id,lease:job.lease,result:{skip:true}}).status,'done')
  m.runAiDue(at+8*24*60*60*1000)
  assert.equal(m.aiStatus(aiScope).counts.pending,0)
})

test('AI 建议按提交目录的修订快照复验共享记忆，其他目录的标注不使它失效', t=>{
  const { db,state }=setup(t)
  const m=db.relationMaintenance
  m.configure({enabled:false})
  db.saveBusiness(workspace_id,{...state,items:[
    row('shared','同项目共享的首关闯关人数'),
    {...row('bound','本目录按全部新增人数'),context_id:'C001'}
  ]})
  const pair=m.advicePair({...aiScope,from:aiId('shared'),to:aiId('bound')})
  const candidate=m.submitAdvice(proposal(pair,'discover_existing','add','related'))
  const ref='native/shared'
  const key=project_id+'_C002/'+createHash('sha256').update(ref).digest('hex')
  db.writeRecord('context_annotations',workspace_id,key,{path:ref,versions:['v002']})
  assert.equal(m.settings(scope).pending_count,1)
  assert.equal(m.detail({...scope,id:candidate.id}).status,'pending')
  assert.equal(m.review({...choices(candidate.id),decision:'confirm'}).status,'confirmed')
})

test('已有 SQLite v2 库打开时兼容补建后台 AI 增量事件表', t=>{
  const { root,db }=setup(t)
  const version=db.db.prepare('PRAGMA user_version').get().user_version
  db.db.exec('DROP TABLE relation_ai_changes')
  const opened=new MemoryDatabase(new DatabaseSync(path.join(root,'nebula.sqlite3')))
  try {
    assert.equal(opened.db.prepare('PRAGMA user_version').get().user_version,version)
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM relation_ai_changes').get().n,0)
  } finally {opened.close()}
})

test('全局 AI 开关一次覆盖两个项目，各绑定只能领取自己的任务', t=>{
  const { db,state,root }=setup(t)
  const m=db.relationMaintenance
  const project2='P000002'
  const second={...aiScope,project_id:project2,context_id:'C007'}
  db.writeRecord('bindings',workspace_id,project2+'_C007',{project_id:project2,context_id:'C007',
    work_directory:root,owner:'data-agent'})
  const projects={...state.projects,[project2]:{name:'第二个测试项目'}}
  const item=(id,project)=>project===project_id ? row(id,'分母定义相同') : {
    ...row(id,'median latency'),project_id:project,concept_key:'latency',title:'network latency'
  }
  const before=[item('old-a',project_id),item('old-b',project2)]
  db.saveBusiness(workspace_id,{...state,projects,items:before})
  assert.equal(m.aiSettings().enabled,false)
  m.configureAi({enabled:true,max_pairs:1})
  db.saveBusiness(workspace_id,{...state,projects,items:[...before,item('new-a',project_id),item('new-b',project2)]})
  assert.equal(m.aiSettings().counts.pending,2)
  const a=m.claimAi(aiScope)
  const b=m.claimAi(second)
  assert(a.endpoints.every(endpoint=>endpoint.project_id===project_id))
  assert(b.endpoints.every(endpoint=>endpoint.project_id===project2))
  assert.throws(()=>m.finishAi({...aiScope,id:b.id,lease:b.lease,result:{skip:true}}),/领取/)
  m.configureAi({enabled:false})
  assert.equal(m.aiStatus(aiScope).enabled,false)
  assert.equal(m.aiStatus(second).enabled,false)
  assert.throws(()=>m.finishAi({...second,id:b.id,lease:b.lease,result:{skip:true}}),/关闭/)
})

test('全局 AI 覆盖同一项目的多个绑定目录，共享条目对只排一次', t=>{
  const { db,state,root }=setup(t)
  const m=db.relationMaintenance
  const other={...aiScope,context_id:'C002'}
  db.writeRecord('bindings',workspace_id,project_id+'_C002',{project_id,context_id:'C002',
    work_directory:root,owner:'data-agent'})
  const old=row('old','注册首日主线关卡分母')
  const related=row('shared','注册首日主线关卡分母与其他口径')
  const contextual={...row('contextual','注册首日主线关卡具体排除条件'),context_id:'C002'}
  db.saveBusiness(workspace_id,{...state,items:[old]})
  m.configureAi({enabled:true,max_pairs:3})
  db.saveBusiness(workspace_id,{...state,items:[old,related]})
  assert.equal(m.aiStatus(aiScope).counts.pending,1)
  assert.equal(m.aiStatus(other).counts.pending,0)
  db.saveBusiness(workspace_id,{...state,items:[old,related,contextual]})
  const job=m.claimAi(other)
  assert(job.endpoints.some(endpoint=>endpoint.context_id==='C002'))
  assert(job.endpoints.every(endpoint=>!endpoint.context_id || endpoint.context_id==='C002'))
  assert.equal(m.aiStatus(aiScope).counts.pending,1)
})

test('跨项目 AI 自动参与同空间绑定项目，增量候选由人工确认', t=>{
  const { db,state,root,relations }=setup(t)
  const m=db.relationMaintenance
  const peer='P000002'
  const projects={...state.projects,[peer]:{name:'对照项目'}}
  db.writeRecord('bindings',workspace_id,peer+'_C007',
    {project_id:peer,context_id:'C007',work_directory:root,owner:'data-agent'})
  const old={...row('peer','分母取所有到达用户'),project_id:peer,context_id:'C007'}
  const hidden={...old,id:'private-peer',context_id:'C008'}
  db.saveBusiness(workspace_id,{...state,projects,items:[old,hidden]})
  m.configureAi({enabled:true,max_pairs:1})
  const added=row('fresh','分母仅取已开始用户')
  db.saveBusiness(workspace_id,{...state,projects,items:[old,hidden,added]})
  const job=m.claimAi(aiScope)
  assert.equal(job?.task,'match_new')
  assert.equal(job.cross_project,true)
  assert.deepEqual(job.endpoints.map(node=>node.id),[aiId('fresh'),aiId('peer')])
  assert.throws(()=>m.advicePair({...aiScope,from:aiId('fresh'),to:aiId('private-peer')}),/不可用/)
  const finished=m.finishAi({...aiScope,id:job.id,lease:job.lease,result:{
    action:'add',type:'difference',reason:'统计分母不同',
    quotes:{from:added.definition,to:old.definition}
  }})
  assert.equal(finished.status,'done')
  const candidate=m.detail({...scope,id:finished.candidate_id})
  assert.deepEqual(candidate.endpoints.map(node=>node.project_name),['测试项目','对照项目'])
  assert.equal(m.queue({ kind:'candidates' })[0].cross_project,true)
  assert.equal(relations.stored().length,0)
  assert.equal(m.review({...choices(candidate.id),decision:'confirm'}).status,'confirmed')
  assert.equal(relations.stored()[0].type,'difference')
  assert(!m.manualAudit(scope).last_scan.issues.some(issue=>issue.kind==='edge-inaccessible'))
  const due=Date.now()+7*24*60*60*1000+100
  assert.equal(m.runAiDue(due),1)
  const followup=m.claimAi(aiScope,due)
  assert.equal(followup.task,'review_existing')
  assert.equal(followup.existing.type,'difference')
})

test('每周 AI 巡检比较同空间的不同项目，同一对只排一次', t=>{
  const { db,state,root }=setup(t)
  const m=db.relationMaintenance
  const peer='P000002'
  const peerScope={...aiScope,project_id:peer,context_id:'C007'}
  db.writeRecord('bindings',workspace_id,peer+'_C007',
    {project_id:peer,context_id:'C007',work_directory:root,owner:'data-agent'})
  db.saveBusiness(workspace_id,{...state,projects:{...state.projects,[peer]:{name:'对照项目'}},
    items:[row('first','分母取已开始用户'),{...row('second','分母取到达用户'),project_id:peer}]})
  const at=Date.now()
  m.configureAi({enabled:true,max_pairs:1},at)
  const due=at+7*24*60*60*1000+1
  assert.equal(m.runAiDue(due),1)
  const job=m.claimAi(aiScope,due)
  assert.equal(job?.task,'discover_existing')
  assert.equal(job.cross_project,true)
  assert.equal(m.claimAi(peerScope,due),null)
})

test('跨项目引用保留方向，解除绑定后停止展示证据并使候选失效', t=>{
  const { db,state,root,relations }=setup(t)
  const m=db.relationMaintenance
  const peer='P000002'
  const binding=peer+'_C007'
  db.writeRecord('bindings',workspace_id,binding,
    {project_id:peer,context_id:'C007',work_directory:root,owner:'data-agent'})
  const projects={...state.projects,[peer]:{name:'被引用项目'}}
  const cited={...row('a-cited','分母取到达用户'),project_id:peer,context_id:'C007'}
  db.saveBusiness(workspace_id,{...state,projects,items:[cited]})
  m.configureAi({enabled:true})
  const link='/memories?memory='+encodeURIComponent(aiId(cited.id))
  const citing=row('z-citing','复用 [分母口径]('+link+')')
  db.saveBusiness(workspace_id,{...state,projects,items:[cited,citing]})
  const job=m.claimAi(aiScope)
  assert.equal(job.rule_type,'reference')
  const { candidate_id:id }=m.finishAi({...aiScope,id:job.id,lease:job.lease,result:{
    action:'add',type:'reference',reason:'明确引用项目口径',quotes:{from:'复用',to:cited.definition}
  }})
  assert.equal(m.detail({...scope,id}).from,aiId(citing.id))
  assert.equal(m.detail({...scope,id}).to,aiId(cited.id))
  m.aiBindingAllowed = (_workspace,value)=>value.project_id!==peer
  const detail=m.detail({...scope,id})
  assert.equal(detail.status,'stale')
  assert.equal(detail.ai,undefined)
  assert.deepEqual(detail.endpoints,[])
  assert(!m.queue({ kind:'candidates' }).some(item=>item.id===id))
  assert.equal(m.review({...choices(id),decision:'confirm'}).status,'stale')
  assert.deepEqual(relations.stored(),[])
})

test('实例巡检纳入未绑定项目的新增匹配、每周发现和关系复核', t=>{
  const { db,state,relations }=setup(t)
  const m=db.relationMaintenance
  const peer='P000002'
  const projects={...state.projects,[peer]:{name:'网页原生项目'}}
  const old=row('bound-old','分母取到达用户')
  const added={...row('unbound-new','分母仅取已开始用户'),project_id:peer}
  const hidden={...added,id:'unbound-private',context_id:'C008'}
  const at=Date.now()
  db.saveBusiness(workspace_id,{...state,projects,items:[old,hidden]})
  m.configureAi({enabled:true,max_pairs:1},at)
  db.saveBusiness(workspace_id,{...state,projects,items:[old,hidden,added]})
  assert.equal(m.claimAi(aiScope),null)
  const job=m.claimAiInstance()
  assert.equal(job.task,'match_new')
  assert.deepEqual(job.endpoints.map(item=>item.id),[aiId(added.id),aiId(old.id)])
  assert.equal(m.claimAiInstance(),null)
  const finished=m.finishAiInstance({id:job.id,lease:job.lease,result:{
    action:'add',type:'difference',reason:'两个项目的统计分母有差异',
    quotes:{from:added.definition,to:old.definition}
  }})
  assert.equal(finished.status,'done')
  assert.deepEqual(m.finishAiInstance({id:job.id,lease:job.lease,result:{skip:true}}),finished)
  assert.deepEqual(relations.stored(),[])
  assert.equal(m.review({...choices(finished.candidate_id),project_id:peer,decision:'confirm'}).status,'confirmed')
  assert.equal(relations.stored().length,1)
  const due=at+7*24*60*60*1000+100
  assert.equal(m.runAiDue(due),1)
  assert.equal(m.claimAiInstance(due).task,'review_existing')
})

test('未绑定项目参与每周存量发现，租约超时后可接续', t=>{
  const { db,state }=setup(t)
  const m=db.relationMaintenance
  const peer='P000002'
  db.saveBusiness(workspace_id,{...state,projects:{...state.projects,[peer]:{name:'网页原生项目'}},
    items:[row('bound-old','分母取到达用户'),{...row('unbound-old','分母仅取已开始用户'),project_id:peer}]})
  const at=Date.now()
  m.configureAi({enabled:true,max_pairs:1},at)
  const due=at+7*24*60*60*1000+100
  assert.equal(m.runAiDue(due),1)
  const first=m.claimAiInstance(due)
  assert.equal(first.task,'discover_existing')
  assert.equal(m.claimAiInstance(due),null)
  const later=m.claimAiInstance(due+5*60*1000+1)
  assert.equal(later.id,first.id)
  assert.notEqual(later.lease,first.lease)
  assert.throws(()=>m.finishAiInstance({id:first.id,lease:first.lease,result:{skip:true}},due+5*60*1000+1),/领取/)
})

test('实例入口接续旧目录领取记录和审核回执', t=>{
  const { db,state,relations }=setup(t)
  const m=db.relationMaintenance
  const from=row('old-format-from','分母取到达人数')
  const to=row('old-format-to','分母仅取开始人数')
  db.saveBusiness(workspace_id,{...state,items:[from]})
  m.configureAi({enabled:true,max_pairs:1})
  db.saveBusiness(workspace_id,{...state,items:[from,to]})
  const leased=m.claimAi(aiScope)
  assert(leased)
  const excerpts = leased.endpoints.map(endpoint=>endpoint.body.trim())
  const result={action:'add',type:'difference',reason:'口径范围不同',quotes:{from:excerpts[0],to:excerpts[1]}}
  const output=m.finishAiInstance({id:leased.id,lease:leased.lease,result})
  assert.equal(output.status,'done')
  assert.equal(m.review({...choices(output.candidate_id),decision:'confirm'}).status,'confirmed')
  assert.equal(relations.stored().length,1)
  assert.deepEqual(m.finishAiInstance({id:leased.id,lease:leased.lease,result:{skip:true}}),output)
  assert.equal(m.detail({...scope,id:output.candidate_id}).decisions.length,1)
})

test('实例巡检保留空间之间的隔离，即使项目和概念标识相同', t=>{
  const { db,state }=setup(t)
  const m=db.relationMaintenance
  db.writeRecord('workspaces','','other',{...workspace,workspace_id:'other'},false)
  db.saveBusiness('other',{...state,items:[row('other-secret','分母取到达人数')]})
  db.saveBusiness(workspace_id,{...state,items:[row('local','分母仅取开始人数')]})
  const at=Date.now()
  m.configureAi({enabled:true,max_pairs:3},at)
  assert.equal(m.runAiDue(at+7*24*60*60*1000+100),0)
  assert.equal(m.claimAiInstance(),null)
})

import {manageSmartReviews,runSmartReviews} from '../lib/reviews/smart-review.mjs'
test('智能关系审核核对引文，拒绝冲突，撤销后不循环通过',t=>{
  for(const finding of ['scope','conflict']){
    const {db,state,relations}=setup(t)
    const m=db.relationMaintenance
    m.configure({enabled:false})
    db.saveBusiness(workspace_id,{...state,items:[row('old','分母取首关闯关人数'),row('new','分母取同组全部新增人数')]})
    const pair=m.advicePair({...aiScope,from:aiId('old'),to:aiId('new')})
    m.submitAdvice({...proposal(pair),finding})
    const service={database:db,configRecord:()=>({relation:'smart'})}
    assert.equal(runSmartReviews(service)[0].status,finding==='scope'?'accepted':'held')
    if(finding==='scope'){
      assert.equal(relations.stored().length,1)
      manageSmartReviews(service,{undo:1},{isAdmin:true,actor_name:'本人'})
      assert.deepEqual(runSmartReviews(service),[])
    }
    assert.equal(relations.stored().length,0)
    assert.equal(m.list(scope)[0].status,'pending')
  }
})
