// 用法见 docs/wiki-verification-plan.md。只接受临时副本，禁止发送真实模型请求。
import assert from 'node:assert/strict'
import {readFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {globalRecall} from '../lib/recall/global-recall.mjs'
import {projectRecallIntent} from '../lib/recall/project-recall.mjs'
import {readRecallSettings} from '../lib/recall/recall-settings.mjs'
import {recallWikiEvidence} from '../lib/recall/wiki-evidence.mjs'
import {withWikiIndex} from '../lib/wiki/navigation.mjs'
import {directoryInventory} from '../lib/wiki/project-directory.mjs'

const [root,deviceFile,excludeFile]=process.argv.slice(2)
assert.ok(realpathSync(root).startsWith(join(realpathSync(tmpdir()),'wiki-copy-')))
globalThis.fetch=()=>{throw Error('禁止联网')}
process.env.HOME=process.env.USERPROFILE=root
const service=new ProjectMemory(root,{deviceFile})
const preferences=readRecallSettings(service)
const seen=new Set(excludeFile ? JSON.parse(readFileSync(excludeFile,'utf8').replace(/^\uFEFF/,'')).map(r=>r[1]):[])
const counts={},actions={},elapsed=[]
const scopes=new Map()
for(const row of service.searchHistory.rows()){
  const {kind,workspace_id,project_id}=row.scope??{}
  if(!['personal','workspace','project'].includes(kind)||!row.query||seen.has(row.query)||
      row.query_truncated||row.options?.known_at||row.options?.version||row.options?.as_of||row.options?.updated_after)continue
  const key=JSON.stringify([kind,workspace_id,project_id])
  if((counts[key]??0)>=6 || row.query.length>80)continue
  const input={workspace_id,project_id,query:row.query,include_personal:'false',top_k:5,evidence_mode:'auto'}
  const result=kind==='personal'?globalRecall(service,{query:row.query,limit:5,preferences,
    intent:projectRecallIntent(input),graphConfig:{},archiveLevel:'personal_knowledge',sourceVisible:service.sourceVisibility()})
    :service.overviewSearch(input,'web')
  const before=JSON.stringify([result.hits,result.recall])
  const start=performance.now()
  const after=withWikiIndex(service,input,result)
  elapsed.push(performance.now()-start)
  assert.equal(JSON.stringify([after.hits,after.recall]),before)
  assert.equal(after.verification.model_calls,0)
  assert.equal(after.evidence,undefined)
  const action=after.verification.next_action
  actions[action]=(actions[action]??0)+1
  counts[key]=(counts[key]??0)+1
  seen.add(row.query)
  scopes.set(key,{layer:kind,workspace_id,project_id})
}
assert.ok(elapsed.length)
console.log({questions:elapsed.length,scopes:scopes.size,actions,
  advice_p95_ms:+elapsed.sort((a,b)=>a-b)[Math.ceil(elapsed.length*.95)-1].toFixed(3)})
let calls=0,checked=0
service.inspectionModel={recallEvidence:async job=>{
  calls++
  if(job.task==='recall_verify')return {status:'ok',reply:{supported:true,gap:''}}
  assert.equal(job.task,'recall_judge')
  assert.equal(job.input.documents.length,2)
  const lines=job.input.documents.map(doc=>doc.paragraphs[0])
  return {status:'ok',reply:{enough:true,answer:lines.map(x=>x.line).join(' '),gap:'',cites:lines.map(x=>x.ref)}}
}}
for(const scope of scopes.values()){
  const pages=()=>directoryInventory(service,scope).filter(p=>!p.archive&&p.body.trim())
  const docs=pages().slice(0,2)
  if(docs.length<2)continue
  const verify=source_ids=>recallWikiEvidence(service,{query:'核对原文',reason:'cross_source',task_id:'test',
    proposed_answer:'待证结论',source_ids},{scope,hits:[]},{identity:'isolated',
      visiblePages:()=>pages().map(p=>({path:p.id})),readSource:p=>({text:p.body})})
  const ids=docs.map(d=>d.id)
  const first=await verify(ids)
  assert.equal(first.evidence.status,'sufficient')
  assert.equal(first.evidence.citations.length,2)
  assert.equal((await verify(ids)).evidence.trace.reused,true)
  const denied=await verify([ids[0],'invisible'])
  assert.equal(denied.evidence.trace.model_calls,0)
  assert.equal(denied.evidence.citations.length,0)
  checked++
}
assert.ok(checked)
assert.equal(calls,2*checked)
console.log({checked,simulated_calls:calls,external:0})
service.database.close()
