// 只在标记过的 SQLite 副本运行。标注和原文始终留在本机。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {readRecallSettings} from '../lib/recall/recall-settings.mjs'
import {sourceKey} from '../lib/recall/universal-ranking.mjs'
import {policyDefaults} from '../lib/inspection/ai-policy.mjs'
import {enhanceNext} from '../lib/recall/description-queue.mjs'

const [directory,...files]=process.argv.slice(2)
const copy=fs.realpathSync(directory)
assert.ok(files.length&&fs.existsSync(path.join(copy,'.recall-evaluation')))
const file=fs.realpathSync(path.join(copy,'nebula.sqlite3'))
assert.equal(path.dirname(file),copy)
for(const root of [path.join(os.homedir(),'.nebula-memory-data'),process.env.NEBULA_SPACES_DIR,process.env.NEBULA_DATA_DIR]){
  if(!root||!fs.existsSync(root))continue
  assert.notEqual(fs.realpathSync(root).toLowerCase(),copy.toLowerCase())
  const live=path.join(root,'nebula.sqlite3')
  if(fs.existsSync(live))assert.notEqual(fs.statSync(live,{bigint:true}).ino,fs.statSync(file,{bigint:true}).ino)
}
globalThis.fetch=()=>{throw Error('禁止外发')}
const service=new ProjectMemory(copy)
const db=service.database.db
const saved=service.configRecord.bind(service)
const options={...readRecallSettings(service),universal:true}
service.configRecord=(kind,...args)=>kind==='recall-settings'?options:saved(kind,...args)
const groups=files.map(file=>JSON.parse(fs.readFileSync(file,'utf8')))
const cases=groups.flatMap(({scope,cases})=>cases.map(item=>({...item,scope})))
const search=({query,scope})=>service.overviewSearch({...scope,include_personal:true,top_k:5,mode:'hybrid',query}).hits
function digest(){
  const hash=createHash('sha256')
  for(const table of ['memory_entries','profiles','memory_revisions','source_archives','source_files','memory_relations']){
    for(const row of db.prepare('SELECT * FROM '+table).iterate())hash.update(JSON.stringify(row))
  }
  return hash.digest('hex')
}
let calls=0
const config={model_configured:true,model:'offline-extract',scopes:{all:true},
  policy:{...policyDefaults,enhance:true,enhance_backlog:true,enhance_feedback:false,enhance_limit:0}}
service.inspectionModel={settings:()=>config,status:()=>({usage:{}}),recallEvidence:async({input})=>{
  calls++
  // 固定摘取，不读问题或预期答案，不评估真实模型语义质量。
  const phrases=input.body.match(/[\p{Script=Han}]{4,16}/gu)??[]
  return {status:'ok',reply:{expressions:[...new Set(phrases.slice(0,4))],entities:[]}}
}}
function measure(){
  const startCalls=calls
  const timings=[],positions=[]
  for(let round=0;round<=3;round++)for(const item of cases){
    const start=performance.now()
    const hits=search(item)
    if(round)timings.push(performance.now()-start)
    if(round===1)positions.push(item.expected===null?(hits.length?-1:null):hits.findIndex(h=>h.path===item.expected)+1)
  }
  timings.sort((a,b)=>a-b)
  assert.equal(calls,startCalls)
  return {positive:cases.filter(i=>i.expected!==null).length,first:positions.filter(v=>v===1).length,
    top5:positions.filter(v=>v>0).length,negative:cases.filter(i=>i.expected===null).length,
    falseHits:positions.filter(v=>v===-1).length,p95ms:+timings[Math.ceil(.95*timings.length)-1].toFixed(2)}
}
async function drain(){
  const before=calls
  for(let i=0;i<=service.descriptors.progress().total;i++){
    const status=await enhanceNext(service)
    if(status==='idle')return calls-before
    assert.ok(status==='done'||status==='empty',status)
  }
  throw Error('队列未收敛')
}
const report={}
db.exec('BEGIN IMMEDIATE')
try{
  const original=digest()
  while(service.descriptors.batch())continue
  for(const {scope,cases} of groups){
    const {pages}=service.overviewSearchInputs({...scope,query:'验证',mode:'hybrid',include_personal:true})
    assert.ok(cases.every(c=>c.expected===null||pages.has(c.expected)),'存在失效标注')
  }
  options.universal=false
  report.original=measure()
  options.universal=true
  report.local=measure()
  const sql=['da.ads_ad_detail','money.ads_ad_detail'].map(query=>({query,scope:groups[0].scope}))
  const exact=()=>sql.map(item=>search(item).map(h=>h.path))
  const baseline=exact()
  assert.ok(baseline.every(ids=>ids.length>0))
  report.memoryCalls=await drain()
  config.policy.enhance_profiles=true
  report.profileCalls=await drain()
  config.policy.enhance_archives=true
  report.archiveCalls=await drain()
  report.steadyState=await drain()
  assert.equal(report.steadyState,0)
  report.simulated=measure()
  report.states=db.prepare('SELECT state,count(*) n FROM description_jobs GROUP BY state').all()
  report.archivesWithoutSummary=db.prepare("SELECT count(*) n FROM source_archives WHERE coalesce(trim(chat_summary),'')=''").get().n
  // 另造难命中问法，单独评估候选通路，绝不混入自然题。
  const targets=[...new Map(cases.filter(c=>c.expected?.startsWith('native/')).map(c=>[c.expected,c])).values()].slice(0,8)
  const probes=targets.map((item,i)=>({...item,query:'鹭岛模拟样例'+String.fromCharCode(0x4e40+i)+'专用表达'}))
  function count(){
    const positions=probes.map(item=>search(item).findIndex(h=>h.path===item.expected))
    return {n:positions.length,first:positions.filter(v=>v===0).length,top5:positions.filter(v=>v>=0).length}
  }
  report.bridgeBefore=count()
  for(const item of probes){
    const row=service.descriptors.get(sourceKey({path:item.expected},item.scope.workspace_id))
    service.descriptors.edit({...row,payload:{...row.payload,synonyms:[item.query,...sql.map(s=>s.query)]}})
  }
  report.bridgeAfter=count()
  assert.equal(report.bridgeAfter.top5,probes.length)
  assert.deepEqual(exact(),baseline)
  report.exactQueries=baseline.length
  assert.equal(original,digest())
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok')
  report.modelCalls=calls
  report.peakMiB=Math.round(process.resourceUsage().maxRSS/1024)
  console.log(JSON.stringify(report))
}finally{
  db.exec('ROLLBACK')
  service.database.close()
}
