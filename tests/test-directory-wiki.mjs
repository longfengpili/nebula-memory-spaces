import assert from 'node:assert/strict'
import {test} from 'node:test'
import {compileWiki, projectWiki} from '../lib/directory-wiki.mjs'

const entry=(id,context=null)=>({id,title:'留存 '+id,topic:'留存',summary:'摘要 '+id,quote:'引文 '+id,
  version:'v1',source_context_id:context})

test('各可见范围独立归纳，保留每个来源，并增量复用已有主题页',async()=>{
  const input=[entry('a'),entry('b'),entry('secret','C004')]
  const calls=[]
  const model=async job=>{
    calls.push(job)
    const ids=job.sources.map(row=>row.id)
    return {overview:{summary:'定义 '+ids.join('、'),ids},children:ids.length>1 ?
      [{title:'新增留存',summary:'统计方法',ids},{title:'窗口',summary:'观察窗口',ids:[ids[0]]}] : []}
  }
  const wiki=await compileWiki(input,null,model)
  assert.deepEqual(calls.map(call=>call.sources.map(row=>row.id)),[['a','b']])
  assert.deepEqual(wiki.groups.map(group=>group.ids),[['a','b'],['secret']])
  const branches=projectWiki(wiki,input.filter(row=>row.id!=='secret'))
  assert.equal(branches.length,1)
  assert.equal(branches[0].title,'留存')
  assert.deepEqual(branches[0].children.map(row=>row.title).sort(),['新增留存','窗口'])
  assert.doesNotMatch(JSON.stringify(branches),/secret/)
  assert.doesNotMatch(JSON.stringify(projectWiki(wiki,[input[0]])),/定义 a、b|统计方法|新增留存/)
  calls.length=0
  await compileWiki(input,wiki,model)
  assert.equal(calls.length,0)
  await compileWiki([{...input[0],summary:'已修订'},...input.slice(1)],wiki,model)
  assert.deepEqual(calls.map(call=>call.sources.map(row=>row.id)),[['a','b']])
  const moved=input.map(row=>({...row,topic:'日期'}))
  const updated=await compileWiki(moved,wiki,model)
  assert.equal(projectWiki(updated,moved)[0].title,'日期')
  assert.equal(projectWiki(updated,moved)[0].children.length,2)
})

test('模型不可引入未给出的来源，也不能漏掉原有条目',async()=>{
  const sources=[entry('a'),entry('b')]
  await assert.rejects(compileWiki(sources,null,async()=>({overview:{summary:'伪造',ids:['other']},children:[]})),/目录知识页引用/)
  const wiki=await compileWiki(sources,null,async()=>({overview:{summary:'原文说明',ids:['a']},children:[
    {title:'新增留存',summary:'定义',ids:['a']}
  ]}))
  assert.deepEqual(projectWiki(wiki,sources)[0].direct.map(row=>row.id),['b'])
})
