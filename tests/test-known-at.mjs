import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {recallWikiEvidence} from '../lib/recall/wiki-evidence.mjs'
import {knownAtPages, parseKnownAt} from '../lib/recall/known-at.mjs'

const workspace='studio'
const id=raw=>JSON.stringify([workspace,raw])
function fixture(t) {
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  database.registerWorkspace(workspace)
  const create=(raw,body,date,extra={})=>({
    id:id(raw),workspace_id:workspace,project_id:'project-a',entry_type:'memory',owner_level:'project',
    title:'活跃人数',body,status:'published',updated_at:date, ...extra,
    record:{id:raw,level:'project',project_id:'project-a',status:'confirmed',concept_key:'test',confirmed_at:date,
      scope:'全部活跃',validity:{from:'2026-01-01',to:null,evidence:'测试依据'},...extra.record}
  })
  return {database,create}
}
test('记录时点按明确时区对齐，拒绝不存在的日期',()=>{
  assert.equal(parseKnownAt('2026-02-01T08:00:00+08:00'),'2026-02-01T00:00:00.000Z')
  assert.throws(()=>parseKnownAt('2026-02-30T00:00:00Z'),/时间/)
  assert.throws(()=>parseKnownAt('2026-02-01'),/时间/)
})
test('补录和修订不会倒灌，较早业务时点可组合查询',t=>{
  const {database,create}=fixture(t)
  const old=create('original','旧分母','2026-01-05T00:00:00Z')
  database.putMemory(old)
  database.putMemory({...old,body:'新分母',updated_at:'2026-02-03T00:00:00Z'})
  database.putMemory(create('backfill','补录口径','2026-02-05T00:00:00Z'))
  const visible=[{path:'native/original',level:'project',task_id:'未来任务',manual_revision:{reason:'未来修订'},
    evidence_refs:['未来证据']},{path:'native/backfill',level:'project'}]
  const result=knownAtPages({database},{workspace_id:workspace,project_id:'project-a'},visible,'2026-02-01T00:00:00.000Z')
  assert.deepEqual(result.pages.map(page=>[page.path,page.definition,page.revision_number]),[['native/original','旧分母',1]])
  assert.equal(result.pages[0].validity.from,'2026-01-01')
  assert.equal(result.pages[0].task_id,undefined)
  assert.equal(result.pages[0].manual_revision,undefined)
  assert.deepEqual(result.pages[0].evidence_refs,[])
})
test('同范围前身可回看，未授权记忆和未知基线留在结果外',t=>{
  const {database,create}=fixture(t)
  const old=create('old','旧版','2026-01-05T00:00:00Z')
  database.putMemory(old)
  database.putMemory(create('live','新版','2026-03-01T00:00:00Z'))
  database.putMemory({...old,status:'superseded',record:{...old.record,superseded_by:'live',superseded_at:'2026-03-01T00:00:00Z'}})
  database.putMemory(create('other','其他项目','2026-01-01T00:00:00Z',{project_id:'project-b'}))
  database.putMemory(create('unknown','旧库','2026-01-01T00:00:00Z'))
  database.db.prepare('UPDATE memory_revisions SET changed_at=NULL WHERE entry_id=?').run(id('unknown'))
  const unverified=database.memory(id('unknown'))
  database.putMemory({...unverified,body:'已登记的新修订',updated_at:'2026-04-01T00:00:00Z'})
  const result=knownAtPages({database},{workspace_id:workspace,project_id:'project-a'},
    [{path:'native/live',level:'project'},{path:'native/unknown',level:'project'}],'2026-02-01T00:00:00.000Z')
  assert.deepEqual(result.pages.map(page=>page.definition),['旧版'])
  assert.equal(result.unverified,1)
})

test('Wiki 模型只收到已知时点的正文，引用保留旧版修订和业务生效日',async t=>{
  const {database,create}=fixture(t)
  const old=create('original','分母是旧版的全部成熟新增','2026-01-05T00:00:00Z')
  database.putMemory(old)
  database.putMemory({...old,body:'分母是新版的全部日活',updated_at:'2026-02-03T00:00:00Z'})
  const scope={workspace_id:workspace,project_id:'project-a'}
  const pages=[{path:'native/original',level:'project',title:old.title,definition:'分母是新版的全部日活'}]
  const known_at='2026-02-01T00:00:00.000Z'
  const tasks=[]
  const service={database,workspace:()=>({storage:'native'}),resolveProfile:()=>({pages}),
    configRecord:(_kind,key)=>key==='ai-directory-settings'?{enabled:true,scopes:[scope]}:undefined,
    inspectionModel:{async recallEvidence({task,input}) {
      tasks.push(task)
      assert.doesNotMatch(JSON.stringify(input),/新版的全部日活/)
      if (task==='recall_select') return {status:'ok',reply:{id:'native/original'}}
      if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
      return {status:'ok',reply:{enough:true,answer:old.body,gap:'',cites:['1.1']}}
    }}}
  const {evidence}=await recallWikiEvidence(service,{query:'统计分母',known_at,as_of:'2026-01-19'},
    {scope,hits:[{path:'native/original'}]},{visiblePages:()=>pages,readSource:()=>assert.fail('历史时点不读取现行正文')})
  assert.equal(evidence.status,'sufficient',JSON.stringify(evidence))
  assert.deepEqual(evidence.trace.conditions,{as_of:'2026-01-19',known_at,version:undefined})
  assert.equal(evidence.citations[0].quote,old.body)
  assert.equal(evidence.citations[0].revision_number,1)
  assert.ok(tasks.includes('recall_verify'))
})
