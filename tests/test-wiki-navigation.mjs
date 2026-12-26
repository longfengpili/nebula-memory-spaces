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

import {teamToolOperation} from '../lib/team/team-mcp.mjs'
import {mcpTools} from '../lib/team/team-mcp-tools.mjs'
test('本机和远程工具均登记，主题标识不可构造路径',()=>{
  for (const team of [true,false]) for (const name of ['get_wiki_index','get_wiki_topic','verify_wiki_evidence','get_memory','get_memory_source'])
    assert.ok(mcpTools(team).some(tool=>tool.name===name))
  assert.throws(()=>teamToolOperation('get_wiki_topic',{topic_id:'../stats'}))
  assert.equal(teamToolOperation('get_wiki_topic',{topic_id:'a'.repeat(64)}).route,'wiki/topics/'+'a'.repeat(64))
})

test('两种 MCP 的独立核验均接受分层、原因和待证结论',()=>{
  for (const team of [true,false]) {
    const schema=mcpTools(team).find(t=>t.name==='verify_wiki_evidence').inputSchema
    assert.deepEqual(schema.required,['query'])
    assert.equal(schema.properties.source_ids.maxItems,3)
    assert.ok(schema.properties.layer.enum.includes('personal'))
    assert.ok(schema.properties.reason.enum.includes('conflict'))
  }
})
