import test from 'node:test'
import assert from 'node:assert/strict'
import {navigationPage,wikiNavigation,withWikiIndex} from '../lib/wiki/navigation.mjs'
const entries=Array.from({length:25},(_,i)=>({id:String(i),topic:'主题',title:'条目'+i,summary:'内容',version:'1'}))
const states=[{scope:{workspace_id:'w'},entries:[...entries,{id:'x',topic:'秘密',title:'隐藏'}]}]
const visible=new Set(entries.map(e=>e.id))
test('可见性、分页、撤权和版本',()=>{
  const page=navigationPage(states,visible,{})
  const {topic_id,source_count}=page.topics[0]
  assert.equal(source_count,25)
  assert.equal(page.total,1)
  assert.equal(navigationPage(states,visible,{topic_id}).next_offset,20)
  assert.equal(navigationPage(states,visible,{topic_id,offset:20}).sources.length,5)
  assert.ok(navigationPage(states,visible,{wiki_revision:page.revision}).unchanged)
  assert.throws(()=>navigationPage(states,new Set(),{topic_id,wiki_revision:page.revision}))
  assert.throws(()=>navigationPage(states,new Set(),{topic_id}))
  assert.throws(()=>navigationPage(states,visible,{offset:-1}))
})
test('时间检索不附带现行目录，失败保留原召回',()=>{
  for (const key of ['version','as_of','known_at']) assert.deepEqual(wikiNavigation({}, {[key]:'old'}).topics,[])
  const result={hits:[1]}
  assert.equal(withWikiIndex({}, {},result),result)
  assert.equal(withWikiIndex({}, {include_wiki_index:true},result).hits,result.hits)
})
