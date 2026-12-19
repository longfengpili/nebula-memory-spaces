import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {listMemoryMergeSources,queueMemoryMerge,decideMemoryMerge} from '../lib/reviews/manual-memory-revisions.mjs'
import {readMemoryHistory} from '../lib/reviews/memory-revision-history.mjs'
import {SourceArchive} from '../lib/storage/source-archive.mjs'
import {TeamAccess} from '../lib/team/team-access.mjs'
import {runTeamOperation} from '../lib/team/team-operations.mjs'

const workspace='studio'
const entryId=id=>JSON.stringify([workspace,id])
const catalogId=id=>'business:'+JSON.stringify([workspace,'native/'+id])
const personalId=id=>'business:'+JSON.stringify(['personal','personal/'+id])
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
        confirmed_at:'2026-01-01T00:00:00.000Z',sources:['source-'+id],supplementary_sources:['supplement-'+id],evidence_refs:['evidence-'+id]}})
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
  assert.deepEqual(database.memory(entryId('a')).record.supplementary_sources,['supplement-a','supplement-b'])
  const history=readMemoryHistory(service,{id:catalogId('a')})
  assert.ok(history.revisions.some(row=>row.entry==='b'))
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

test('合并前复验启用的画像和空间升级来源',t=>{
  const {service,database}=fixture(t)
  const input={id:catalogId('a'),source_id:catalogId('b')}
  const queued=queueMemoryMerge(service,input)
  database.writeRecord('context_annotations',workspace,'p1_C001/approval-profile',
    {path:'native/b',project_profile:true,selected_revision:'profile-v1'})
  assert.throws(()=>decideMemoryMerge(service,{id:queued.id,decision:'merge',confirmation_ref:'试合并'}),/画像/)
  database.writeRecord('context_annotations',workspace,'p1_C001/approval-profile',{path:'native/b',project_profile:false})
  const promoted=database.memory(entryId('c'))
  for (const field of ['promotion_sources','supplementary_sources']) {
    database.putMemory({...promoted,id:entryId('workspace-rule'),owner_level:'workspace',project_id:null,
      record:{...promoted.record,id:'workspace-rule',project_id:null,level:'company',[field]:['b']}})
    assert.throws(()=>decideMemoryMerge(service,{id:queued.id,decision:'merge',confirmation_ref:'试合并'}),/来源/)
  }
  assert.equal(database.memory(entryId('b')).status,'published')
})

test('正式合并区分 SQL 字面值的内部空格',t=>{
  const {service,database}=fixture(t)
  const input={id:catalogId('a'),source_id:catalogId('b')}
  const source=database.memory(entryId('b'))
  database.putMemory({...source,body:"CASE WHEN value = 'a  b' THEN 1 END"})
  const kept=database.memory(entryId('a'))
  database.putMemory({...kept,body:"CASE WHEN value = 'a b' THEN 1 END"})
  assert.throws(()=>queueMemoryMerge(service,input),/不同/)
  assert.equal(database.memory(entryId('b')).status,'published')
})

function archiveFixture(t,database,service) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-merge-test-'))
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}))
  service.sourceArchive=new SourceArchive(directory,database.db)
  service.assertArchiveVisible=id=>service.sourceArchive.manifest(id)
  return {directory,save(number,scope) {
    const id='S'+String(number).padStart(6,'0'), version='v001'
    const content='合成归档原件 '+id
    const source=path.join(directory,id+'.md')
    fs.writeFileSync(source,content)
    service.sourceArchive.save({id,version,title:id,scope,files:[{source,name:'source.md'}]})
    return {id:'source-archive:'+id+':'+version,content}
  }}
}

test('个人原生记忆合并保留两份固定版本原件和旧修订链接，只召回现行入口',t=>{
  const {database,service}=fixture(t)
  const {save}=archiveFixture(t,database,service)
  const originals=[save(1),save(2)]
  for (const [index,id] of ['personal-a','personal-b'].entries()) {
    database.putPersonalKnowledge({id,title:id,definition:'独立验证的同义口径',level:'personal',concept_key:'rate',
      confirmed_at:'2026-01-01T00:00:00.000Z',scope:'成熟用户',archive_id:originals[index].id})
  }
  const input={id:personalId('personal-a'),source_id:personalId('personal-b')}
  assert.deepEqual(listMemoryMergeSources(service,input.id).items.map(item=>item.id),[input.source_id])
  const queued=queueMemoryMerge(service,input)
  assert.equal(decideMemoryMerge(service,{id:queued.id,decision:'merge',confirmation_ref:'原件已核对'}).status,'confirmed')
  assert.deepEqual(database.personalKnowledge().map(row=>row.id),['personal-a'])
  const history=readMemoryHistory(service,{id:input.id})
  assert.deepEqual(new Set(history.revisions.map(row=>row.snapshot.archive_id)),new Set(originals.map(row=>row.id)))
  for (const [index,entry] of ['personal-a','personal-b'].entries()) {
    const id=personalId(entry)
    const {revision}=readMemoryHistory(service,{id,entry,track:'memory',version:1})
    assert.equal(revision.snapshot.archive_id,originals[index].id)
    assert.equal(revision.snapshot.files[0].name,'source.md')
    assert.equal(service.sourceArchive.document(originals[index].id).text,originals[index].content)
  }
})

function crossDirectoryFixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-merge-service-'))
  MemoryDatabase.prepare(root).close()
  const service=new ProjectMemory(root),{database}=service
  t.after(()=>{ database.close(); fs.rmSync(root,{recursive:true,force:true}) })
  service.createWorkspace({workspace_id:workspace,name:'Studio',storage:'native'})
  const {project_id}=service.management.createProject({workspace_id:workspace,name:'Example',project_type:'product'})
  const projectScope={workspace_id:workspace,project_id}
  const {save}=archiveFixture(t,database,service)
  const contexts=['C001','C002'].map(context_id=>({...projectScope,context_id}))
  const originals=contexts.map((scope,index)=>save(index+1,scope))
  const teamContexts=Object.fromEntries(contexts.map(scope=>[scope.context_id,{...scope,grant_id:'writer'}]))
  const setContext=(context_id,value)=>{
    const state=service.native.load(workspace)
    state.team_contexts ??= {}
    if (value) state.team_contexts[context_id]=value
    else delete state.team_contexts[context_id]
    service.native.save(workspace,state)
  }
  for (const [id,context] of Object.entries(teamContexts)) setContext(id,context)
  for (const [index,id] of ['a','b'].entries()) database.putMemory({id:entryId(id),entry_type:'memory',owner_level:'project',
    status:'published',...contexts[index],title:id,body:'分母是全部成熟新增',updated_at:'2026-01-01T00:00:00.000Z',
    record:{...contexts[index],id,status:'confirmed',level:'project',concept_key:'retention',scope:'首日用户',
      confirmed_at:'2026-01-01T00:00:00.000Z',archive_id:originals[index].id}})
  return {database,service,projectScope,originals,teamContexts,setContext}
}

test('跨目录合并在审批时检查原目录授权以及两侧固定原件字节',t=>{
  const {database,service,originals,teamContexts,setContext}=crossDirectoryFixture(t)
  const input={id:catalogId('a'),source_id:catalogId('b')}
  const queued=queueMemoryMerge(service,input)
  const decision={id:queued.id,decision:'merge',confirmation_ref:'已复核两个目录'}
  setContext('C002',null)
  assert.throws(()=>decideMemoryMerge(service,decision),/目录/)
  setContext('C002',teamContexts.C002)
  const source=service.sourceArchive.file(originals[1].id,'0')
  fs.writeFileSync(source.path,Buffer.alloc(source.size,65))
  assert.throws(()=>decideMemoryMerge(service,decision),/原件/)
  assert.equal(database.memory(entryId('b')).status,'published')
  fs.writeFileSync(source.path,originals[1].content)
  assert.equal(decideMemoryMerge(service,decision).status,'confirmed')
  assert.equal(readMemoryHistory(service,{id:input.id,entry:'b',track:'memory',version:1}).revision.snapshot.archive_id,originals[1].id)
  assert.equal(readMemoryHistory(service,{id:input.source_id,entry:'b',track:'memory',version:1}).revision.snapshot.body,'分母是全部成熟新增')
  setContext('C002',null)
  assert.throws(()=>readMemoryHistory(service,{id:input.source_id,entry:'b',track:'memory',version:1}),/找不到/)
})

test('团队历史检索和原有修订链接按当前权限读取跨目录前身',t=>{
  const {database,service,projectScope,originals}=crossDirectoryFixture(t)
  const accessDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-merge-access-'))
  const access=new TeamAccess(path.join(accessDirectory,'access.sqlite'))
  t.after(()=>{ access.close(); fs.rmSync(accessDirectory,{recursive:true,force:true}) })
  const scope={layer:'project',...projectScope}
  const grant=permissions=>[{...scope,permissions}]
  const {token,credential}=access.issue({actor_id:'reader',actor_name:'reader',client:'test',grants:grant(['read_memory','read_source'])})
  const run=(route,input)=>runTeamOperation({service,principal:access.authenticate(token),method:'GET',route,input:{...scope,...input}})
  const previous=run('search',{q:'全部成熟新增',context_id:'C002'}).hits[0]
  const queued=queueMemoryMerge(service,{id:catalogId('a'),source_id:catalogId('b')})
  decideMemoryMerge(service,{id:queued.id,decision:'merge',confirmation_ref:'已核对'})
  const query={q:'全部成熟新增',context_id:'C002'}
  assert(!run('search',query).hits.some(hit=>hit.id===previous.id))
  const historical={...query,known_at:'2026-01-02T00:00:00Z'}
  assert.deepEqual(run('search',historical).hits.map(hit=>hit.id),[previous.id])
  const link={context_id:'C002',id:previous.id,revision_id:previous.revision_id}
  assert.equal(run('revisions',link).revisions[0].text,'分母是全部成熟新增')
  assert.equal(run('source',link).text,originals[1].content)
  assert.throws(()=>run('source',{...link,context_id:'C001'}),error=>error.status===404)
  access.update(credential.id,grant(['read_memory']))
  assert.equal(run('revisions',link).revisions[0].text,'分母是全部成熟新增')
  assert.throws(()=>run('source',link),error=>error.status===403)
  access.update(credential.id,grant(['read_source']))
  for (const [route,input] of [['search',historical],['revisions',link],['source',link]]) {
    assert.throws(()=>run(route,input),error=>error.status===403 || error.status===404)
  }
  assert.equal(access.revoke(credential.id),true)
  assert.equal(access.authenticate(token),null)
  assert.equal(database.memory(previous.id).status,'superseded')
})

test('成员不能读取被替换且从未发布的候选正文',t=>{
  const {database,service}=fixture(t)
  const scope={layer:'project',workspace_id:workspace,project_id:'p1'}
  const row={...database.memory(entryId('a')),id:entryId('rejected'),status:'rejected',body:'待审草稿',
    record:{id:'rejected',project_id:scope.project_id,status:'rejected',level:'project'}}
  database.putMemory(row)
  database.putMemory({...row,status:'superseded',record:{...row.record,superseded_by:'a'}})
  const principal={grants:[{...scope,permissions:['read_memory','read_source']}]}
  assert.throws(()=>runTeamOperation({service,principal,method:'GET',route:'revisions',input:{...scope,id:row.id}}),
    error=>error.status===404)
})
