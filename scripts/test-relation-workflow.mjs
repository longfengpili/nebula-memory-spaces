import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { MemoryRelations } from '../lib/memory-relations.mjs'
import { SourceArchive } from '../lib/source-archive.mjs'
import { auditRelations } from '../lib/relation-maintenance.mjs'

const workspace_id = 'studio'
const project_id = 'P000001'
const workspace = { workspace_id, name:'测试空间', schema_version:1, storage:'native' }

function setup(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-relation-workflow-'))
  const root = path.join(scratch,'db')
  const previous = process.env.NEBULA_RELATION_MAINTENANCE_DIR
  process.env.NEBULA_RELATION_MAINTENANCE_DIR = path.join(scratch,'maintenance')
  let db
  try { db = MemoryDatabase.open(root) }
  finally {
    if (previous === undefined) delete process.env.NEBULA_RELATION_MAINTENANCE_DIR
    else process.env.NEBULA_RELATION_MAINTENANCE_DIR = previous
  }
  t.after(()=>{ db.close(); fs.rmSync(scratch,{ recursive:true,force:true }) })
  db.relationMaintenance.configure({ enabled:true })
  new SourceArchive(root,db.db)
  db.writeRecord('workspaces','','studio',workspace,false)
  const state = { projects:{ [project_id]:{ name:'测试项目' } },items:[] }
  db.saveBusiness(workspace_id,state)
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
  const deferred = db.relationMaintenance.review({ ...choices(candidate.id), decision:'defer' })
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

test('只读巡检拒绝在数据根内创建维护库', t=>{
  const { root } = setup(t)
  const target = path.join(root,'mistaken-maintenance')
  assert.throws(()=>auditRelations(root,target),/数据根之外/)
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
  const ledger=new DatabaseSync(path.join(path.dirname(root),'maintenance','relations.sqlite3'))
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
