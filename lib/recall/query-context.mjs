import { randomUUID } from 'node:crypto'
import { planRecall, intentNames } from './universal-query.mjs'
import { projectRecallIntent } from './project-recall.mjs'

const sessions=new WeakMap()
export const originalQuestion=Symbol('original-question')
const follow=/^(?:那|这个|它|该项|这个指标|接着)?\s*(?:怎么|如何|怎样|有什么|什么是)?(?:核验|对账|验证|检查|计算|算|做|用|操作|定义|口径|步骤|流程|要求|原件|来源|怎么做|怎么算|是什么)(?:呢|的)?[?？。]*$/
const multi=/[、，,;；]|对比|分别|以及|和.+|与.+/
function filters(args,settings,service){
  const changes={}
  for(const key of ['domains','knowledge_types']){
    if(!args[key]?.length)continue
    const values=Array.isArray(args[key])?args[key]:String(args[key]).split(',')
    const vocab=new Map(service.descriptors?.vocabulary().filter(row=>row.kind===key).map(row=>[row.term,row.canonical]))
    if(values.length>20||values.some(v=>!vocab.has(v)))throw new Error('无效的知识分类')
    changes[key]=[...new Set(values.map(v=>vocab.get(v)))].sort()
  }
  if(args.intent){
    if(!intentNames.includes(args.intent))throw new Error('检索意图无效')
    changes.intent=args.intent
  }
  if(!settings.universal&&Object.keys(changes).length)throw new Error('请先启用通用召回')
  return changes
}
export function contextualize(service,args,settings,identity,now=Date.now()){
  const changes=filters(args,settings,service)
  const input={...args,...changes}
  const original=typeof args.query==='string'?args.query.trim():undefined
  if(!original||!settings.universal||args.mode==='lexical'||args.purpose==='capture-check')
    return {input,finish:result=>result}
  function finishRanking(result){
    if(args.explain==='false'||args.explain===false)for(const hit of result.hits??[])delete hit.ranking
    return result
  }
  if(settings.inherit===false)return {input,finish:finishRanking}
  const cache=sessions.get(service)??new Map()
  sessions.set(service,cache)
  const key=JSON.stringify([identity,args.scope,args.workspace_id,args.project_id,args.context_id,
    args.task_id,args.session_id,args.layered,args.include_personal,args.known_at,args.as_of,args.version])
  for(const [token,record] of cache)if(now>=record.expires)cache.delete(token)
  if(follow.test(original) || /^(?:还?需(?:要)?考虑|注意)[，,：: ]*(?:并非|并不是|不是所有|并不都)/.test(original)){
    const previous=cache.get(args.query_context)
    if(!previous||previous.key!==key)throw new Error('请补充要查询的主题，或在原范围内重新检索')
    input.query=previous.subject+' '+original
    input[originalQuestion]=original
  }
  const plan=planRecall(projectRecallIntent(input).query,settings,input.intent)
  const subject=plan.understanding?.subject
  return {input,finish(result){
    if(input[originalQuestion] && result.query_analysis)result.query_analysis.original_query=original
    if(subject && subject.length<=160 && !multi.test(subject) && result.hits?.length){
      const token=randomUUID()
      if(cache.size>=512)cache.delete(cache.keys().next().value)
      cache.set(token,{key,subject,expires:now+1800000})
      result.next_context=token
    }
    return finishRanking(result)
  }}
}

export const queryOptions=args=>Object.fromEntries(['domains','knowledge_types','intent'].filter(k=>args[k]?.length).map(k=>[k,args[k]]))
