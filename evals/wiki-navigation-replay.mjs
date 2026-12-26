// 只接收临时 SQLite 副本与独立基线工作树，不输出查询正文。
import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {realpathSync} from 'node:fs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {readRecallSettings} from '../lib/recall/recall-settings.mjs'
import {wikiSkipReason,recallWikiEvidence} from '../lib/recall/wiki-evidence.mjs'
import {sqlLineageTarget} from '../lib/wiki/sql-lineage.mjs'
import {wikiNavigation} from '../lib/wiki/navigation.mjs'
import {evaluateFallback} from '../lib/wiki/fallback.mjs'

const [root,baseline,deviceFile]=process.argv.slice(2)
assert.ok(root && baseline && realpathSync(root).startsWith(join(realpathSync(tmpdir()),'wiki-copy-')))
globalThis.fetch=()=>{throw Error('离线回放禁止联网')}
process.env.HOME=process.env.USERPROFILE=root
const {ProjectMemory:Original}=await import(pathToFileURL(resolve(baseline,'lib/project-memory.mjs')))
const original=new Original(root,{deviceFile}),current=new ProjectMemory(root,{deviceFile})
const settings=readRecallSettings(current)
const rows=current.searchHistory.rows().filter(r=>r.scope?.project_id &&
  !wikiSkipReason(current,{...r.options,query:r.query},r.scope) && !sqlLineageTarget(r.query))
assert.ok(rows.length)
const sessions=new Map(),trees=new Map(),stats={},times=[[],[]],navigation=[]
const options=r=>({workspace_id:r.scope.workspace_id,project_id:r.scope.project_id,context_id:r.scope.context_id,
  layered:true,include_personal:true})
function search(service,r,slot) {
  const input=options(r),key=slot+JSON.stringify(input)
  if(!sessions.has(key)) {
    if(input.context_id) {
      const context=service.resolve(input,{projectWide:true})
      sessions.set(key,[context,service.layered(input,context)])
    } else {
      const v=service.overviewSearchInputs(input)
      sessions.set(key,[{scope:v.scope,native:v.native,pages:[...v.local.values()]},
        {pages:[...v.pages.values()],review:[...v.review.values()]}])
    }
  }
  const start=performance.now()
  const result=service.searchPages({...input,...r.options,query:r.query,recallSettings:settings},...sessions.get(key))
  times[slot].push(performance.now()-start)
  return result
}
let partial=0,retained=0,insufficient=0,flagged=0,novel=0
for (const [i,r] of rows.entries()) {
  const pair=[]
  for(const slot of (i%2?[0,1]:[1,0])) pair[slot]=search(slot?current:original,r,slot)
  const [a,b]=pair
  const signature=x=>x.hits.map(h=>[h.path,h.score,h.reason,h.match_quality])
  assert.deepEqual(signature(a),signature(b))
  assert.deepEqual(a.recall,b.recall)
  const input={...options(r),...r.options,query:r.query}
  const decision=evaluateFallback(input,b,()=>{
    const key=JSON.stringify(options(r))
    if(!trees.has(key)){
      const started=performance.now()
      trees.set(key,wikiNavigation(current,{...options(r),view:'tree'}))
      navigation.push(performance.now()-started)
    }
    return trees.get(key)
  },{zero:true,weak:true})
  stats[decision.reason]=(stats[decision.reason]??0)+1
  if(decision.candidate && !r.evidence)novel++
  if(r.evidence?.status==='partial'){partial++;if(decision.candidate)retained++}
  if(r.evidence?.status==='insufficient'){insufficient++;if(decision.candidate)flagged++}
}
const p95=xs=>+xs.sort((a,b)=>a-b)[Math.ceil(xs.length*.95)-1].toFixed(3)
console.log(JSON.stringify({rows:rows.length,stats,novel,partial,retained,insufficient,flagged,
  core_p95_ms:times.map(p95),tree_build_ms:navigation.map(n=>Math.round(n))}))
// 有意使用原文片段作模拟回答，只检验来源定位与逐段校验，不能证明模型理解正确。
const example=rows.find(r=>r.scope.context_id && !r.options?.known_at)
if (example) {
  const input={...options(example),layered:'true',include_personal:'true'}
  const tree=wikiNavigation(current,{...input,view:'tree'})
  const source=tree.entries.find(row=>row.scope.project_id===input.project_id)
  assert.ok(source)
  const id=JSON.parse(source.id.slice('business:'.length))[1]
  const args={...input,query:source.title,source_ids:[id]}
  const calls=[]
  current.inspectionModel={recallEvidence:async ({task,input})=>{
    calls.push(task)
    if (task==='recall_verify') return {status:'ok',reply:{supported:true,gap:''}}
    const line=input.documents[0].paragraphs[0]
    return {status:'ok',reply:{enough:true,answer:line.line,gap:'',cites:[line.ref]}}
  }}
  const check=await recallWikiEvidence(current,args,{scope:example.scope,hits:[]},{
    visiblePages:()=>current.layered(args,current.resolve(args,{projectWide:true})).pages,
    readSource:row=>current.source({...args,path:row.id})
  })
  assert.equal(check.evidence.status,'sufficient',check.evidence.reason)
  assert.equal(check.evidence.citations[0].path,id)
  console.log(JSON.stringify({calls,verified:check.evidence.citations.length,external:0}))
} else console.log('无绑定目录样本，跳过模拟核验')
current.database.close()
original.database.close()
