import assert from 'node:assert/strict'
import test from 'node:test'
import {inspectDirectory,directoryInspectionState,reviewDirectoryFinding} from '../lib/wiki/directory-inspection.mjs'
import {directoryState,refreshDirectory} from '../lib/wiki/project-directory.mjs'
import * as topics from '../lib/wiki/project-directory.mjs'
import {readReviewResource,reviewQueue,reviewDetail,reviewSource,reviewDecision} from '../lib/reviews/review-resources.mjs'
import {compileWiki,projectWiki} from '../lib/wiki/directory-wiki.mjs'

const scope={workspace_id:'synthetic-wiki',project_id:'P000001'}
const page=(id,title,concept_key,context_id=null)=>({path:'native/'+id,title,concept_key,source_context_id:context_id,
  scope:'UTC 首日新增用户',definition:'只统计 UTC 首日新增用户。以开始事件口径核验。'})

function fixture(pages) {
  const records=new Map(), jobs=[]
  let classify=false
  const service={workspace:()=>({storage:'native'}),resolveProfile:()=>({pages}),database:{transaction:fn=>fn()},
    configRecord:(_,key)=>structuredClone(records.get(key)),
    saveConfigRecord:(_,key,value)=>records.set(key,structuredClone(value)),
    inspectionModel:{directoryBatch:async job=>{
      jobs.push(job)
      if(job.task==='directory_wiki') return {status:'ok',reply:{overview:{summary:'定义',ids:job.input.sources.map(row=>row.id)},children:[]}}
      return {status:'ok',reply:{entries:job.sources.map(row=>{
        const candidate=classify && job.topic_candidates?.[row.id]?.[0]
        return {id:row.id,topic:candidate?.topic ?? row.title,summary:'UTC 首日新增用户口径',quote:'【S1】',
          ...(candidate ? {placement:'existing',target_ref:candidate.sources[0].ref} : {placement:'new'})}
      })}}
    }}}
  topics.configureDirectory(service,{enabled:true,inspection:true,scopes:[scope]})
  return {service,jobs,records,enableClassification:()=>{classify=true}}
}

test('增量生成用同范围证据找前五主题，唯一强匹配自动归入已有主题',async()=>{
  const pages=[...Array.from({length:7},(_,n)=>page('other-'+n,'广告展示 '+n,'other-'+n,'C001')),
    page('correct','D0 人均广告展示','first-day-ads','C001'),page('hidden','首日新增人均广告','first-day-ads','C002')]
  const {service,jobs,enableClassification}=fixture(pages)
  await refreshDirectory(service,scope,{hierarchy:true})
  enableClassification()
  pages.push(page('new','首日新增队列广告展示','first-day-ads','C001'))
  const next=await refreshDirectory(service,scope,{hierarchy:true})
  const candidates=jobs.find(job=>job.sources?.some(row=>row.id==='native/new')).topic_candidates['native/new']
  assert.equal(candidates.length,5)
  assert.equal(candidates[0].topic,'D0 人均广告展示')
  assert(candidates.flatMap(row=>row.sources).every(row=>row.id!=='native/hidden'))
  assert.equal(topics.directoryEntries(next).find(row=>row.id==='native/new').topic,'D0 人均广告展示')
})

test('两个强匹配或无效的目标引文保留原文并记录归类待审',async()=>{
  const pages=[page('a','首日广告 A','ad-first'),page('b','首日广告 B','ad-first')]
  const {service,records,enableClassification}=fixture(pages)
  await refreshDirectory(service,scope,{hierarchy:true})
  enableClassification()
  pages.push(page('new','补登首日人均广告','ad-first'))
  await refreshDirectory(service,scope,{hierarchy:true})
  const entry=directoryState(service,scope).entries.find(row=>row.id==='native/new')
  assert.match(entry.topic,/待归类/)
  const review=[...records.values()].flatMap(row=>Array.isArray(row)?row:[]).find(row=>row.status==='pending' && row.kind==='classify')
  assert.equal(review.options.length,2)
  assert.equal(review.sources[0].id,'native/new')
  assert.equal(review.sources[0].quote,'只统计 UTC 首日新增用户。')
  service.workspaces=()=>[{workspace_id:scope.workspace_id,storage:'native'}]
  service.management={projects:()=>({items:[{project_id:scope.project_id}]})}
  const filter={...scope,kind:'wiki'}
  assert.throws(()=>reviewQueue(service,filter,false),{httpStatus:403})
  assert.equal(reviewQueue(service,{...filter,project_id:'P000002'},true).items.length,0)
  const [pending]=reviewQueue(service,filter,true).items
  const api=readReviewResource(service,'reviews',filter)
  assert.deepEqual(api.items.map(r=>r.review_id),[pending.review_id])
  assert.equal(api.items[0].permissions.decide,false)
  assert.equal(readReviewResource(service,'review-source',{review_id:pending.review_id}).sources.length,3)
  assert.equal(pending.id,review.id)
  assert.equal(reviewSource(service,{review_id:pending.review_id},true).sources.length,3)
  assert.throws(()=>reviewDetail(service,{review_id:pending.review_id,context_id:'wrong'},true),/范围不一致/)
  assert.throws(()=>reviewDecision(service,{review_id:pending.review_id,decision:'accept',target_topic:'不存在'},true,{isAdmin:true}),/来源已变化/)
  reviewDecision(service,{review_id:pending.review_id,decision:'accept',target_topic:pending.options[1]},true,{isAdmin:true})
  assert.throws(()=>reviewDecision(service,{review_id:pending.review_id,decision:'reject'},true,{isAdmin:true}),/已处理/)
  assert.equal(reviewQueue(service,filter,true).items.length,0)
  assert.equal(reviewQueue(service,{...filter,status:'confirmed'},true).items[0].id,review.id)
  assert.equal(directoryState(service,scope).entries.find(row=>row.id==='native/new').topic,pending.options[1])
})

test('关联来源可从目标主题找到，沿用原主题并随已归并的目标名称走，同业务目录才可见',()=>{
  const source={id:'source',topic:'关卡漏斗',source_context_id:'C001',related_topics:['旧广告名','广告展示','留存']}
  const target={id:'ads',topic:'广告展示',source_context_id:'C001'}
  const hidden={id:'retention',topic:'留存',source_context_id:'C002'}
  const branches=projectWiki(null,[source,target,hidden],{'旧广告名':'广告展示'})
  assert.deepEqual(branches.find(row=>row.title==='广告展示').direct.map(row=>row.id),['ads','source'])
  assert.deepEqual(branches.find(row=>row.title==='留存').direct.map(row=>row.id),['retention'])
  assert.equal(branches.find(row=>row.title==='关卡漏斗').direct[0],source)
  const preview=topics.directoryPreview({entries:[source,target,hidden],topic_redirects:{'旧广告名':'广告展示'}})
  assert.deepEqual(preview.wiki.find(row=>row.title==='广告展示').direct,['ads','source'])
})

test('存量复盘发现错合并和漏合并，被驳回的同一建议跨巡检周期去重',async()=>{
  const pages=[page('a','首日广告 A','ad-first'),page('b','首日广告 B','ad-first'),
    page('c','次日用户充值','paid-next'),page('d','首日广告与错误口径','ad-wrong')]
  const {service}=fixture(pages)
  const original=service.inspectionModel.directoryBatch
  service.inspectionModel.directoryBatch=async job=>{
    const result=await original(job)
    for (const row of result.reply.entries ?? []) {
      if (row.id==='native/d') row.topic='次日用户充值'
    }
    return result
  }
  await refreshDirectory(service,scope,{hierarchy:true})
  service.inspectionModel.recallEvidence=async job=>{
    assert.equal(job.task,'directory_inspect')
    const checks=job.input.topic_checks
    const a=checks.find(row=>row.id==='native/a')
    const c=checks.find(row=>row.id==='native/c')
    return {status:'ok',reply:{findings:[],topic_reviews:[
      {id:a.id,action:'merge',target_topic:'首日广告 B',target_ref:a.options[0].sources[0].ref,quote:'【S1.1】',reason:'同一首日广告口径'},
      {id:c.id,action:'split',target_topic:'次日充值范围',target_ref:c.peers[0].ref,quote:'【S3.1】',reason:'原主题中混入另一个概念'}]}}
  }
  await inspectDirectory(service,scope,1000)
  const initial=directoryInspectionState(service,scope).topic_reviews
  assert.deepEqual(initial.map(row=>[row.kind,row.status]),[['merge','pending'],['split','pending']])
  reviewDirectoryFinding(service,scope,{review_id:initial[0].id,decision:'reject'})
  await inspectDirectory(service,scope,1000+7*24*60*60*1000)
  assert.deepEqual(directoryInspectionState(service,scope).topic_reviews.map(row=>row.status),['rejected','pending'])
  assert.equal(directoryState(service,scope).entries.find(row=>row.id==='native/a').topic,'首日广告 A')
})

import {DatabaseSync} from 'node:sqlite'
import {manageSmartReviews} from '../lib/reviews/smart-review.mjs'
test('单条强匹配经复核自动移动，整组合并人工确认并保留旧主题入口',async()=>{
  const pages=[page('a','首日广告','ads'),page('b','首日广告补登','ads'),
    page('c','漏斗口径','funnel'),page('d','漏斗补登','funnel'),page('e','关卡转化旧入口','funnel')]
  const {service,records}=fixture(pages)
  service.database.db=new DatabaseSync(':memory:')
  service.saveConfigRecord('settings','smart-review',{wiki:'smart'})
  const entries=topics.directoryInventory(service,scope).map(({id,title,version,source_context_id,body})=>({id,title,
    version,source_context_id,topic:['native/b','native/c','native/d'].includes(id)?'漏斗口径':title,summary:title,quote:body}))
  const wiki=await compileWiki(entries,null,({sources})=>({overview:{summary:'分组',ids:sources.map(row=>row.id)},children:[]}))
  topics.publishDirectory(service,scope,topics.directorySnapshot(scope,entries,wiki),null)
  service.inspectionModel.recallEvidence=async job=>{
    if (job.task==='directory_review') return {status:'ok',reply:{decisions:job.input.map(({id})=>({id,supported:true,reason:'两处引文一致'}))}}
    const [b,e]=['native/b','native/e'].map(id=>job.input.topic_checks.find(row=>row.id===id))
    return {status:'ok',reply:{findings:[],topic_reviews:[
      ...(b?.topic==='漏斗口径' ? [{id:b.id,action:'move',target_topic:'首日广告',target_ref:b.options[0].sources[0].ref,quote:'【S2.1】',reason:'归到同一广告主题'}] : []),
      {id:e.id,action:'merge',target_topic:'漏斗口径',target_ref:e.options[0].sources[0].ref,quote:'【S5.1】',reason:'同一漏斗概念'}]}}
  }
  await inspectDirectory(service,scope)
  assert.equal(directoryState(service,scope).entries.find(row=>row.id==='native/b').topic,'首日广告')
  const [move,merge]=directoryInspectionState(service,scope).topic_reviews
  assert.equal(move.status,'applied')
  assert.equal(service.database.db.prepare('SELECT count(*) AS n FROM smart_reviews').get().n,1)
  const saved=new Map(records)
  manageSmartReviews(service,{undo:1},{isAdmin:true,actor_name:'本人'})
  assert.equal(directoryState(service,scope).entries.find(row=>row.id==='native/b').topic,'漏斗口径')
  assert.equal(directoryInspectionState(service,scope).topic_reviews[0].status,'pending')
  for(const [key,value] of saved)records.set(key,value)
  service.database.db.close()
  assert.equal(merge.status,'stale')
  // Regeneration of affected knowledge pages preserves source membership and evidence fingerprints.
  await refreshDirectory(service,scope,{hierarchy:true})
  assert.throws(()=>reviewDirectoryFinding(service,scope,{review_id:merge.id,decision:'accept'}),/已变化/)
  await inspectDirectory(service,scope,Date.now()+7*24*60*60*1000)
  const current=directoryInspectionState(service,scope).topic_reviews.at(-1)
  assert.notEqual(current.id,merge.id)
  reviewDirectoryFinding(service,scope,{review_id:current.id,decision:'accept'})
  await refreshDirectory(service,scope,{hierarchy:true})
  assert.deepEqual(topics.directoryPreview(directoryState(service,scope)).wiki.find(row=>row.title==='漏斗口径').aliases,
    ['关卡转化旧入口'])
  assert.equal(directoryState(service,scope).entries.find(row=>row.id==='native/e').topic,'漏斗口径')
})
