import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { reviewQueue, reviewDetail, reviewDecision } from '../lib/reviews/review-resources.mjs'
import { runTeamOperation } from '../lib/team/team-operations.mjs'

test('team recall admits exact layer before ranking, writing reuses without replacing creator',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-team-operations-'))
  MemoryDatabase.prepare(dir).close()
  const service=new ProjectMemory(dir)
  t.after(()=>{ service.database.close(); fs.rmSync(dir,{recursive:true,force:true}) })
  const scope={layer:'personal'}
  const make=(name)=>({id:name+'-grant',actor_id:name,actor_name:name,client:'test',
    grants:[{...scope,permissions:['read_memory','write_memory','read_profile','write_profile']}]})
  const alice=make('Alice'), bob=make('Bob')
  const run=(user,method,route,input={})=>runTeamOperation({principal:user,service,method,route,input})
  const input={...scope,title:'可见标题',text:'visible-example'}
  const first=run(alice,'POST','memories',input)
  const retry=run(bob,'POST','memories',input)
  assert.equal(first.id,retry.id)
  assert.equal(retry.stored,false)
  const profile=run(alice,'POST','profiles',{...input,text:'profile-example',enabled:true})
  const {workspace_id}=service.management.createWorkspace({name:'隐藏空间'})
  service.createAuthoredProfile({workspace_id,layer:'workspace',title:'隐藏画像',text:'visible-example hidden-canary',enabled:true})
  const found=run(alice,'GET','search',{q:'visible-example'})
  assert(found.hits.some(hit=>hit.id===first.id))
  assert(!JSON.stringify(found).includes('hidden-canary'))
  const detail=run(alice,'GET','detail',{id:first.id}).item
  assert.equal(detail.provenance.actor_id,'Alice')
  assert.equal(run(alice,'GET','stats').profiles,1)
  assert.throws(()=>run(alice,'GET','profiles',{layer:'workspace',workspace_id}))
  const limited={...alice,grants:[{...scope,permissions:['read_memory']}]}
  assert.throws(()=>run(limited,'GET','detail',{id:profile.id}))
  assert.deepEqual(run(limited,'GET','search',{q:'profile-example'}).recall.profile,[])
  assert.throws(()=>run(alice,'GET','source',{id:first.id}))

  const blind={...alice,grants:[{...scope,permissions:['write_memory']}]}
  const submitted=run(blind,'POST','memories',input)
  assert.deepEqual(submitted,run(blind,'POST','memories',{...input,text:'独立评审的新定义'}))
  assert.deepEqual(submitted,run(blind,'POST','memories',{...input,title:'毫无关联的条目',text:'new content'}))
  const candidate=reviewQueue(service,{kind:'personal'},true).items[0]
  assert.equal(candidate.title,input.title)
  assert.deepEqual(reviewDetail(service,{review_id:candidate.review_id},false).allowed_actions,[])
  const decision={review_id:candidate.review_id,decision:'confirm',title:input.title,confirmation_ref:'管理员已核对差异'}
  assert.throws(()=>reviewDecision(service,decision,false,{isAdmin:true}))
  assert.equal(reviewDecision(service,decision,true,{isAdmin:true}).review_state,'confirmed')

  const {project_id}=service.management.createProject({workspace_id,name:'已授权项目',project_type:'product'})
  const project={layer:'project',workspace_id,project_id}, workspace={layer:'workspace',workspace_id}
  const entry={...alice,grants:[...alice.grants,{...project,permissions:['read_profile','read_memory','write_memory']},
    {...workspace,permissions:['read_memory','read_source','write_memory','read_profile']}]}
  const enabled=run(entry,'GET','profiles',project).items
  assert(enabled.some(item=>item.id===profile.id))
  assert(enabled.some(item=>item.layer==='workspace'))
  const childOnly={...entry,grants:[entry.grants[1]]}
  assert.equal(run(childOnly,'GET','profiles',project).items.length,0)
  assert(!run(childOnly,'GET','search',{...project,q:'visible-example'}).hits.some(hit=>hit.id===first.id))
  const changed=run(alice,'POST','profiles',{...scope,profile_id:profile.id,expected_revision:profile.revision,enabled:false})
  assert.notEqual(changed.revision,profile.revision)
  assert(!run(entry,'GET','profiles',project).items.some(item=>item.id===profile.id))
  assert.deepEqual(run(alice,'GET','detail',{id:profile.id}).item.audit.map(x=>x.action),['created','revised'])

  const candidateInput={...workspace,title:'空间来源',text:'审核后的归档原件'}
  const wc=run(entry,'POST','memories',candidateInput)
  assert.equal(wc.status,'pending')
  assert.equal(run(entry,'POST','memories',candidateInput).stored,false)
  assert(!run(entry,'GET','search',{...workspace,q:candidateInput.title}).hits.some(hit=>hit.id===wc.id))
  const wr=reviewQueue(service,{workspace_id,kind:'workspace'},true).items[0]
  reviewDecision(service,{review_id:wr.review_id,decision:'PASS',evidence_ref:'已查看原文'},true,{isAdmin:true})
  const opened=run(entry,'GET','source',{...workspace,id:wc.id})
  assert.equal(Buffer.from(opened.files[0].base64,'base64').toString(),candidateInput.text)
  assert(!Object.hasOwn(opened.files[0],'path'))

  const native=service.native.load(workspace_id)
  native.policies[project_id]={enabled:true,authorization_ref:'用户允许'}
  service.native.save(workspace_id,native)
  const submittedProject=run(entry,'POST','memories',{...project,title:'待审记录',text:'项目正文'})
  assert.equal(submittedProject.status,'pending')
  const review=reviewQueue(service,{workspace_id,project_id,kind:'project'},true).items.find(item=>item.title==='待审记录')
  reviewDecision(service,{review_id:review.review_id,decision:'confirm',title:review.title,confirmation_ref:'管理确认'},true,{isAdmin:true})
  assert.equal(run(entry,'GET','detail',{...project,id:submittedProject.id}).item.text,'项目正文')
  const visible='business:'+JSON.stringify([workspace_id,'native/'+review.id])
  const spaceNode='business:'+JSON.stringify([workspace_id,'native/'+wr.id])
  service.database.writeRecord('relations','','edges',[
    {from:visible,to:spaceNode,type:'related',reason:'仅授权两端可见'},
    {from:visible,to:'hidden-node',type:'related',reason:'hidden-edge-canary'}])
  const graph=run(entry,'GET','graph',project)
  assert(graph.edges.some(edge=>edge.from===submittedProject.id && edge.to===wc.id))
  assert(!JSON.stringify(graph).includes('hidden-edge-canary'))
  assert(!run(childOnly,'GET','graph',project).edges.some(edge=>edge.to===wc.id))
  const history=run(entry,'GET','revisions',{...project,id:submittedProject.id})
  assert(history.revisions.some(row=>row.text==='项目正文'))
  assert(!JSON.stringify(history).includes('archive_id'))
  assert.throws(()=>run(childOnly,'GET','revisions',{id:wc.id}))
  assert.equal(run(alice,'GET','revisions',{id:profile.id}).revisions.length,2)
})

test('团队画像保留使用规则和授权层级',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'team-profile-policy-'))
  MemoryDatabase.prepare(dir).close()
  const service=new ProjectMemory(dir)
  t.after(()=>{ service.database.close(); fs.rmSync(dir,{recursive:true,force:true}) })
  const input={layer:'personal'}
  const principal={id:'test-grant',actor_id:'alice',actor_name:'Alice',client:'test',
    grants:[{...input,permissions:['read_profile']}]}
  const p=service.createAuthoredProfile({...input,title:'设置',text:'周报',enabled:true})
  service.updateAuthoredProfile({profile_id:p.id,expected_revision:p.revision,usage_policy:{mode:'on_demand'}})
  const {items}=runTeamOperation({principal,service,method:'GET',route:'profiles',input})
  assert.equal(items[0].layer,'personal')
  assert.deepEqual(items[0].usage_policy,{mode:'on_demand'})
})
