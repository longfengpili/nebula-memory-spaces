import { understandQuery } from './retrieval-query.mjs'
import { detectDomains } from './knowledge-descriptors.mjs'

const patterns=[
  ['检查',/核验|对账|验证|检查|排查|校验|排错|排障/],
  ['比较',/区别|对比|比较|差异|不同/],
  ['偏好',/偏好|喜欢|要求|风格|规范|约束/],
  ['流程',/怎么做|步骤|流程|操作|如何使用|怎么用|指南/],
  ['计算',/怎么算|计算|统计方法|分母|公式/],
  ['定义',/什么是|指什么|是什么|含义|定义|口径/],
  ['经历',/上次|之前|当时|为何决定|复盘|经历/],
  ['计划',/打算|接下来|计划|安排|待办/]
]
export const intentNames=['通用','来源',...patterns.map(([name])=>name)]
const protect=/[a-z0-9]+(?:[._+#/-][a-z0-9]+)+/i
const clean=text=>text.replace(/^(?:我|我们)?(?:喜欢什么样的|偏好的|偏好什么样的|请问|什么是)/,'')
  .replace(/(?:有什么|有何|是什么|指什么|怎么|怎样|如何|的)?(?:计算口径|怎么算|算|计算|核验|验证|对账步骤|对账|检查|校验|定义|口径|偏好|要求|是什么|步骤|流程|做|操作|计划|安排|区别|对比|指什么)(?:的)?[?？。]*$/,'')
  .replace(/[?？。]+$/,'').trim()
export function planRecall(query,options={},explicit=options.intent){
  const base=understandQuery(query)
  if(!options.universal || options.understand===false)return base
  if(explicit && !intentNames.includes(explicit))throw new Error('检索意图无效')
  const task=base.intent==='source'?'来源':explicit||patterns.find(([,rx])=>rx.test(base.text))?.[0]||'通用'
  const subject=clean(base.text)
  const locked=Boolean(base.refs.length||base.preciseMetric||protect.test(base.text)||base.required.length||task==='来源')
  const variants=base.variants.slice(0,3)
  function add(text,related=false){
    if(text.length<2||variants.length>=3||variants.some(v=>v.text===text))return
    variants.push({text,related,rewrite:(related?'关联表达':'提取主题')+'：'+text})
  }
  if(!locked && subject.length>=2){
    add(subject)
    if(task==='偏好' && /界面|ui\b/.test(subject))add(subject.replace(/界面(?:设计)?/,'ui 设计')+' 偏好',true)
    else if(task==='检查')add(subject+' 核验',true)
    else if(task==='定义'||task==='计算')add(subject+' 口径',true)
    else if(task==='流程')add(subject+' 步骤',true)
  }
  return {...base,variants,understanding:{task,subject,locked,domains:detectDomains(query),expressions:variants.map(v=>v.text)}}
}
