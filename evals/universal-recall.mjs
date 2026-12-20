// 只使用合成资料和本地标注，不输出真实查询、正文和标识。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { contextualize } from '../lib/recall/query-context.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { buildLexicalIndex } from '../lib/recall/project-lexical.mjs'
import { recallProject, projectRecallIntent } from '../lib/recall/project-recall.mjs'
import { readRecallSettings } from '../lib/recall/recall-settings.mjs'

const [directory, labels, mode='baseline', rounds='1'] = process.argv.slice(2)
const copy=fs.realpathSync(directory)
for(const root of [path.join(os.homedir(),'.nebula-memory-data'), process.env.NEBULA_SPACES_DIR]){
  if(root && fs.existsSync(root)) assert.notEqual(fs.realpathSync(root).toLowerCase(),copy.toLowerCase())
}
assert.ok(fs.existsSync(path.join(copy,'.recall-evaluation')) && fs.existsSync(path.join(copy,'nebula.sqlite3')))
const service=new ProjectMemory(copy)
const input=JSON.parse(fs.readFileSync(labels,'utf8'))
const options={...readRecallSettings(service),universal:mode==='candidate'}
const read=service.configRecord.bind(service)
service.configRecord=(kind,...args)=>kind==='recall-settings'?options:read(kind,...args)
const pages=[],cases=[]
function add(id,title,definition,versions=[]){
  pages.push({title,definition,path:id,scope:'示例',concept_key:id,versions,level:'project',confirmed_at:'2026-01-01'})
}
const topics=[
  ['数据','订单转化率','支付转化率'],['数据','广告填充率','广告填充比例'],['数据','支付成功率','付款成功率'],
  ['数据','用户留存率','用户留存'],['数据','付费渗透率','付费比例'],['数据','广告收益','广告收入'],
  ['工程','缓存服务','缓存系统'],['工程','模型网关','推理网关'],['工程','向量索引','向量库'],
  ['设计','侧栏布局','侧栏排版'],['设计','报表配色','报表色彩'],['设计','弹窗排版','弹窗布局'],
  ['经营','玩家付费','玩家充值'],['经营','渠道投放','渠道推广'],
  ['生活','东京住宿','东京酒店'],['生活','法语课程','法语学习'],['生活','招聘面试','人才面试']
]
for(const [i,[group,name,alias]] of topics.entries()){
  const id='example'+i
  const data=group==='数据'
  const purpose=data?'定义':'偏好'
  add(id,name+purpose,name+' '+alias+(data?' 指标定义，按有效用户去重计算。':' 喜欢简洁，保留原有安排。'))
  add(id+'check',name+'对账检查步骤',name+' 核验，先检查来源，再对照记录。')
  const questions=data?[name+'怎么算',name+'定义',alias,name+'怎么核验',name+'如何验证']:
    [name+'偏好',name+'偏好是什么',alias,name+'怎么核验',name+'如何验证']
  questions.forEach((query,j)=>cases.push({group,query,expected:id+(j>=3?'check':'')}))
  if(i<15) cases.push({group:'追问',previous:name+'是什么',query:'怎么核验',expected:id+'check'})
}
for(let i=1;i<=10;i++){
  add('version'+i,'结算日期规则','结算日期按当地日计算。',['v'+i])
  cases.push({group:'版本',query:'v'+i+' 结算日期',expected:'version'+i})
}
for(const query of ['阿尔卑斯滑雪','公积金提取','红酒产区','小提琴调音','拉丁舞入门','沙漠露营','火星轨道','面包发酵','光学镜头','家庭保险']){
  cases.push({query,group:'无答案',expected:null})
}
assert.equal(cases.length,120)
const index=buildLexicalIndex(pages)
const search=({query,previous})=>{
  if(previous&&options.universal){
    const first=contextualize(service,{query:previous},options,'fixture')
    const next=first.finish({hits:search({query:previous})}).next_context
    query=contextualize(service,{query,query_context:next},options,'fixture').input.query
  }
  const intent=projectRecallIntent({query,recent:options.recent})
  const eligible=pages.filter(p=>!intent.version||p.versions.includes(intent.version))
  return recallProject(index,eligible,pages,intent,[],eligible,options).hits.slice(0,5).map(hit=>hit.page.path)
}
const stats={}
function count(group,expected,ids){
  const row=stats[group]??={n:0,top1:0,top5:0,empty:0}
  row.n++
  row.top1+=Number(ids[0]===expected)
  row.top5+=Number(ids.includes(expected))
  row.empty+=Number(!ids.length)
}
for(const item of cases) count(item.group,item.expected,search(item))
const timings=[],ranks=[],results=[]
try {
  const scope={...input.scope,include_personal:true,top_k:5,mode:'hybrid'}
  const resolved=service.overviewSearchInputs({...scope,query:'测试'})
  for(const item of input.cases) assert.ok(item.expected===null||resolved.pages.has(item.expected),'标注指向不可用来源')
  for(let i=0;i<=Number(rounds);i++){
    for(const item of input.cases){
      const start=performance.now()
      const {hits}=service.overviewSearch({...scope,query:item.query})
      const ids=hits.map(hit=>hit.path)
      if(i)timings.push(performance.now()-start)
      if(i===1){
        count(item.expected===null?'副本无答案':'副本',item.expected,ids)
        results.push({...item,ids,weak:hits.every(hit=>!(hit.match_quality>=3))})
        ranks.push(ids.indexOf(item.expected)+1)
      }
    }
  }
  timings.sort((a,b)=>a-b)
  if(process.argv.includes('--offline-pipe')){
    assert.ok(!process.stdout.isTTY,'只允许离线管道')
    const documents=[...resolved.pages.values()].filter(p=>!p.superseded_by).map(p=>({id:p.path,text:p.title+' '+p.definition}))
    process.stdout.write(JSON.stringify({documents,results}))
  }else console.log(JSON.stringify({mode,stats,ranks,p95ms:+timings[Math.ceil(timings.length*.95)-1].toFixed(2),
    peakMiB:Math.round(process.resourceUsage().maxRSS/1024)}))
}finally{service.database.close()}
