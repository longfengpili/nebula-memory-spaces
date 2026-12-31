// 只读统计，不输出问题和原文
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {wikiEvidenceOutcome} from '../lib/wiki/evidence-judgment.mjs'
const db=new DatabaseSync(process.argv[2],{readOnly:true})
const groups=new Map(),counts={}
for(const {value} of db.prepare('SELECT value FROM search_history').iterate()){
  const row=JSON.parse(value),e=row.evidence
  if(!e || Date.parse(row.at)<Date.now()-90*86400000)continue
  counts[e.status]=(counts[e.status]??0)+1
  if(!e.trace?.reads?.length)continue
  const key=JSON.stringify([row.query,row.scope,row.options,row.hits,e.trace.reads])
  const group=groups.get(key)??new Set()
  group.add(e.status)
  groups.set(key,group)
  if(e.trace.decisions?.at(-1)?.verification==='rejected' && !e.claims && e.status==='insufficient')
    assert.equal(wikiEvidenceOutcome({enough:true},{supported:false},true).evidence.status,e.status)
}
console.log({counts,divergent:[...groups.values()].filter(g=>g.size>1).length})
db.close()
