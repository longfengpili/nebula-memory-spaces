import { understandQuery } from './retrieval-query.mjs'
import { detectDomains } from './knowledge-descriptors.mjs'

const patterns=[
  ['检查',/核验|对账|验证|检查|排查|校验|排错|排障/],
  ['比较',/区别|对比|比较|差异|不同/],
  ['偏好',/偏好|喜欢|要求|风格|规范|约束/],
  ['流程',/怎么做|步骤|流程|操作|如何使用|怎么用|指南/],
  ['计算',/怎么算|计算|统计方法|分母|公式|(?:怎么|如何|怎样)(?:统计|去重)|去重规则/],
  ['定义',/什么是|指什么|是什么|含义|定义|口径/],
  ['经历',/上次|之前|当时|为何决定|复盘|经历/],
  ['计划',/打算|接下来|计划|安排|待办/]
]
export const intentNames=['通用','来源',...patterns.map(([name])=>name)]
const protect=/[a-z0-9]+(?:[._+#/-][a-z0-9]+)+/i
const clean=text=>text.replace(/^(?:我|我们)?(?:喜欢什么样的|偏好的|偏好什么样的|请问|什么是)/,'')
  .replace(/(?:怎么|怎样|如何)(?:统计|去重|排查)(?:的)?[?？。]*$/,'')
  .replace(/(?:的)?(?:有什么|有何|是什么|指什么|怎么|怎样|如何)?(?:计算口径|计算公式|怎么算|算|计算|去重规则|分母[与和及]去重|核验|验证|对账步骤|对账|检查|校验|定义|口径|偏好|要求|是什么|步骤|流程|做|操作|计划|安排|区别|对比|指什么)(?:的)?[?？。]*$/,'')
  .replace(/[?？。]+$/,'').trim()
export function planRecall(query,options={},explicit=options.intent){
  const base=understandQuery(query)
  if(!options.universal || options.understand===false)return base
  if(explicit && !intentNames.includes(explicit))throw new Error('检索意图无效')
  const task=base.intent==='source'?'来源':explicit||patterns.find(([,rx])=>rx.test(base.text))?.[0]||'通用'
  const locked=Boolean(base.refs.length||base.preciseMetric||protect.test(base.text)||base.required.length||task==='来源')
  const cleaned=clean(base.text)
  const subject=task==='检查'?cleaned.replace(/(?:数据)?(?:对不齐|对不上|不一致)$/,'').trim():cleaned
  // 只扩展独立指标，避免把分桶、占比、限定人群等问题降为全量日活。
  const canonical=!locked && /^(?:每日|日)活(?:跃)?(?:用户)?数?$/.test(subject)?'dau':subject
  const variants=base.variants.slice(0,3)
  function add(text,related=false){
    if(text.length<2||variants.length>=3||variants.some(v=>v.text===text))return
    variants.push({text,related,rewrite:(related?'关联表达':'提取主题')+'：'+text})
  }
  if(!locked && subject.length>=2){
    if(canonical!==subject && variants.length<3)variants.push({text:canonical,substitutions:[{from:subject,to:canonical}]})
    add(subject)
    if(task==='偏好' && /界面|ui\b/.test(subject))add(subject.replace(/界面(?:设计)?/,'ui 设计')+' 偏好',true)
    else if(task==='检查')add(canonical+' 核验',true)
    else if(task==='定义'||task==='计算')add(canonical+' 口径',true)
    else if(task==='流程')add(subject+' 步骤',true)
  }
  const aliases=variants.flatMap(v=>v.substitutions??[])
  // 排序词只解析一次，不跟随候选逐篇拆词，也不进入对外查询摘要。
  const subjects=[subject,...aliases.filter(a=>a.from===subject).map(a=>a.to)]
  const names=locked?[]:[...new Set(subject.match(/[a-z][a-z0-9]+/g))]
  return {...base,aliases,variants,rankingTerms:{subjects,names},
    understanding:{task,subject,locked,domains:detectDomains(canonical===subject?query:query+' '+canonical),expressions:variants.map(v=>v.text)}}
}
