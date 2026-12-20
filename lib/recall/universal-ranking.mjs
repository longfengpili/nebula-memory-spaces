import {describeKnowledge} from './knowledge-descriptors.mjs'

const weights={
  通用:[45,20,10,10,10,5],定义:[45,25,10,10,10,0],流程:[40,30,10,10,10,0],
  偏好:[35,35,10,15,5,0],经历:[35,15,10,10,10,20]
}
const dimensions=['内容','意图','领域','范围','关系','时间']
const tasks={定义:['定义','事实'],计算:['定义'],检查:['流程','方法'],流程:['流程','方法'],
  来源:['资料'],偏好:['偏好','规则'],比较:['决策','经验','事实'],经历:['经验','决策','事件'],计划:['计划']}
export function catalogKey(id){
  if(id?.startsWith('source-archive:'))return id
  if(!id?.startsWith('business:'))return
  const [workspace,path]=JSON.parse(id.slice(9))
  return sourceKey({path},workspace)
}
export function sourceKey(page,workspace){
  if(page.entry_type==='profile'&&page.id)return 'profile:'+page.id
  if(page.path?.startsWith('source-archive:'))return page.path
  if(page.path?.startsWith('native/'))return 'business:'+JSON.stringify([workspace,page.path.slice(7)])
  if(page.row?.record_id && page.row.type==='memory')return 'business:'+JSON.stringify([page.row.workspace_id,page.row.record_id])
}
export function descriptorReader(service,workspace,historical){
  const cache=new Map()
  let mapping
  return page=>{
    if(!cache.has(page)){
      const id=!historical && sourceKey(page,workspace)
      const stored=id && service.descriptors?.get(id,mapping??=service.descriptors.aliases())
      cache.set(page,stored?.payload??describeKnowledge(page.title??'',page.definition??''))
    }
    return cache.get(page)
  }
}
export const inClassification=(d,opts)=>['domains','knowledge_types'].every(key=>
  !opts[key]?.length||opts[key].some(value=>d[key].includes(value)))

function relevance(task,subjects,page,meta){
  if(!tasks[task])return null
  const title=page.title??''
  if(task==='计算'||task==='定义'){
    if(/步骤|流程|手册|核验/.test(title))return .1
    const body=(page.definition??'').toLowerCase()
    for(const subject of subjects){
      const pos=subject ? body.indexOf(subject) : -1
      if(pos<0)continue
      const local=body.slice(pos+subject.length,pos+subject.length+64)
      if(/^\s*[：:=]|^.{0,10}(统计|去重|等于|分母|计算为|定义为|除以)/.test(local))return 1
    }
    if(/定义|计算口径|公式/.test(title))return .95
    if(/粒度与计算口径|指标定义/.test(body))return .8
  }
  if(['检查','流程'].includes(task)&&/步骤|核验|对账|流程|手册|检查/.test(title))return 1
  if(task==='偏好' && /偏好|喜欢/.test(title))return 1
  return tasks[task].some(type=>meta.knowledge_types.includes(type))?.55:0
}

export function rankKnowledge(hit,plan,options,recent){
  const {task,domains}=plan.understanding
  const {subjects,names}=plan.rankingTerms
  const {page}=hit
  const meta=options.describe?.(page)??describeKnowledge(page.title??'',page.definition??'')
  const has=value=>{
    if(!value)return false
    const text=value.toLowerCase()
    return subjects.some(term=>term && text.includes(term))
  }
  const intent=relevance(task,subjects,page,meta)
  // 正文中直接给出指标定义，与标题命中同权。多段英文名称只按完整单词匹配。
  const defined=(task==='计算'||task==='定义') && intent===1
  const titleWords=names.length>=2 ? (page.title??'').toLowerCase().match(/[a-z0-9_]+/g)??[] : []
  const named=names.length>=2 && names.every(word=>titleWords.includes(word))
  const field=defined || named || has(page.title) || (plan.understanding.locked && has(page.definition?.slice(0,320)))?4:[page.concept_key,...(page.aliases??[])].some(has)?3.5:
    !plan.understanding.locked&&meta.entities.some(has)?2.5:!plan.understanding.locked&&meta.expressions.some(has)?2:
    !plan.understanding.locked&&meta.synonyms?.some(has)?1.8:!plan.understanding.locked&&meta.questions?.some(has)?1.6:page.file_names?.some(has)?1.5:has(page.scope)?1.2:1
  const time=Date.parse(page.confirmed_timestamp??page.confirmed_at)
  const parts=[.68*hit.score+.32*field/4,intent,
    domains.length?Number(domains.some(v=>meta.domains.includes(v))):null,
    page.level==='project'?1:page.level==='company'?.8:.65,
    options.graph===false?null:hit.relation?.score??0,
    ((recent && options.explicitRecent!==false)||task==='经历') && Number.isFinite(time)?1/(1+Math.max(0,Date.now()-time)/31536000000):null]
  const group=task==='计算'?'定义':task==='检查'?'流程':task
  const row=weights[group]??weights.通用
  const sum=row.reduce((n,w,i)=>n+(parts[i]===null?0:w),0)
  const points=parts.map((v,i)=>Number((v*row[i]/sum).toFixed(5)))
  hit.order_score=points.reduce((n,v)=>n+v,0)
  hit.ranking=Object.fromEntries(dimensions.map((k,i)=>[k,points[i]]))
}

export function addDescriptorHits(service,scope,plan,candidates,hits){
  if(!service.descriptors||!plan.understanding||plan.understanding.locked)return
  const allowed=new Map(candidates.map(page=>[sourceKey(page,scope.workspace_id),page]))
  const seen=new Set(hits.map(hit=>hit.page))
  for(const {text} of plan.variants){
    if(!text)continue
    const ids=service.descriptors.matches(text,allowed)
    for(const id of ids){
      const page=allowed.get(id)
      if(!page||seen.has(page))continue
      const record=service.descriptors.get(id)
      if(!record)continue
      // 只将完整表达作为词法入口，限制条件不能单独产生候选。
      const fields={entities:['实体',.5],expressions:['检索表达',.5],synonyms:['同义表达',.44],questions:['常见问法',.4]}
      const key=Object.keys(fields).find(k=>record.payload[k]?.some(v=>v.toLowerCase()===text))
      if(!key)continue
      const [name,score]=fields[key]
      hits.push({page,quality:3,score,reason:'知识描述匹配：'+text+' · '+name})
      seen.add(page)
    }
  }
}
