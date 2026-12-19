import { createHash, randomUUID } from 'node:crypto'

const normalized = value => value.normalize('NFKC').replace(/\s+/gu,' ').trim()
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const keyPattern = /^[A-Za-z0-9_-]{1,120}$/
const termNames = ['fields','rules','aliases']
const scopeWithContext = ({workspace_id,project_id,context_id}) => ({workspace_id,project_id,context_id})
const fieldsIn = value => [...new Set(value.match(/\b[a-zA-Z][\w]*(?:_[a-zA-Z0-9]+)+\b/g) ?? [])]
const same = (left,right) => normalized(left)===normalized(right)
const personalTokens = value => new Set(normalized(value).toLowerCase().match(/[a-z][a-z0-9_-]{2,}|\p{Script=Han}+/gu)
  ?.flatMap(part => /^\p{Script=Han}+$/u.test(part)
    ? Array.from({length:Math.max(0,part.length-1)},(_,index)=>part.slice(index,index+2)) : [part]) ?? [])

function requiredText(value,label,max) {
  if (typeof value!=='string' || !value.trim() || value.length>max) throw new Error(label+'无效')
  return value.trim()
}

export function captureCandidate(input, scope) {
  const definition = input.definition ?? input.text
  if (scope==='personal') {
    if (['workspace_id','project_id','context_id'].some(key=>Object.hasOwn(input,key))) throw new Error('个人知识写入不接受项目范围')
    const title = requiredText(input.title,'标题',160)
    requiredText(definition,'个人知识正文',64*1024)
    if (Buffer.byteLength(definition)>64*1024) throw new Error('个人知识正文超出长度限制')
    return {scope,title,definition,applicability:'个人知识'}
  }
  if (scope!=='project' || typeof input.concept_key!=='string' || !keyPattern.test(input.concept_key)) throw new Error('入库比对范围或概念标识无效')
  return {scope,workspace_id:input.workspace_id,project_id:input.project_id,context_id:input.context_id,
    title:input.title===undefined?input.concept_key:requiredText(input.title,'标题',160),
    concept_key:input.concept_key,definition:requiredText(definition,'正文',12000),
    applicability:requiredText(input.applicability,'适用范围',12000)}
}

function exactMatches(service,scope,concept_key) {
  const hits = [], cursors=new Set()
  let cursor
  do {
    const page = service.captureCheck({...scope,concept_key,...(cursor===undefined?{}:{cursor})})
    hits.push(...page.hits)
    cursor = page.next_cursor
    if (cursor!=null && cursors.has(cursor)) throw new Error('精确比对分页已失效，请重新查询')
    cursors.add(cursor)
  } while (cursor!=null)
  return hits
}

function projectMatches(service,input,supplied) {
  const {workspace_id,project_id,context_id,concept_key,definition,applicability} = input
  const scope = {workspace_id,project_id,context_id}
  const queries = [{concept_key}]
  const matches = new Map()
  for (const hit of exactMatches(service,scope,concept_key)) matches.set(hit.id,hit)
  const clauses = definition.split(/[。；！？]/u).map(part=>part.trim()).filter(Boolean)
  const relevant = clauses.filter(part=>/分母|分子|去重|时间|取|匹配|窗口|统计/u.test(part))
  const terms = {
    fields:fieldsIn(definition).slice(0,7).join(' '),
    rules:(relevant.length?relevant:clauses).slice(0,2).join(' ').slice(0,180),
    aliases:applicability.slice(0,120),
    ...supplied
  }
  for (const query of new Set(Object.values(terms))) {
    if (!query.trim()) continue
    queries.push({query,top_k:5})
    for (const hit of service.captureCheck({...scope,query,top_k:5}).hits) matches.set(hit.id,hit)
  }
  return {matches:[...matches.values()],queries,terms}
}

function personalMatches(service,input) {
  const titleTerms = personalTokens(input.title)
  const matches = [...service.native.personalPages(),...service.personalKnowledge()]
    .filter(row=>!row.superseded_by && row.definition?.trim())
    .flatMap(row=>{
      const titleEqual = same(input.title,row.title)
      const bodyEqual = same(input.definition,row.definition)
      const overlap = [...personalTokens(row.title)].filter(term=>titleTerms.has(term)).length
      if (!titleEqual && !bodyEqual && overlap<2) return []
      const id = row.id ?? 'business:'+JSON.stringify(['personal',row.path])
      const hit = {id,title:row.title,level:'personal',concept_key:row.concept_key,definition:row.definition,
        scope:row.scope,versions:row.versions,validity:row.validity ?? null,conflict_eligible:false,
        revision:digest([row.title,row.scope,row.definition,row.updated_at ?? row.confirmed_at])}
      return [{hit,score:Number(titleEqual)*100+Number(bodyEqual)*100+overlap}]
    }).sort((a,b)=>b.score-a.score || a.hit.id.localeCompare(b.hit.id))
  // Keep every exact comparison and bound the less certain related titles.
  return {matches:matches.filter((row,index)=>row.score>=100 || index<8).map(row=>row.hit),queries:[],terms:{}}
}

function equivalent(input,hit) {
  return !hit.versions?.length && !hit.validity && same(input.definition,hit.definition) &&
    (input.scope==='personal' ? same(input.title,hit.title) : same(input.applicability,hit.scope))
}

function comparisonDecision(input,matches) {
  const project = input.scope==='project'
  const exact = matches.filter(hit=>hit.concept_key===input.concept_key)
  const conflict = project && exact.find(hit=>hit.conflict_eligible && !same(input.definition,hit.definition))
  if (conflict) return {status:'conflict',target_id:conflict.id,concept_key:conflict.concept_key,reason:'同一概念标识已有不同正文，需要核对差异'}
  const identical = (project?exact:matches).filter(hit=>equivalent(input,hit))
  const ambiguities = (project?exact:matches).filter(hit=>!equivalent(input,hit) &&
    (project || same(input.title,hit.title)))
  if (identical.length && !ambiguities.length) {
    const target = identical.find(hit=>hit.level==='project') ?? identical[0]
    return {status:'reuse',target_id:target.id,concept_key:target.concept_key,reason:'正文和适用条件一致',
      merge_suggestion:identical.length>1}
  }
  if (!matches.length) return {status:'new',reason:'本次匹配未找到已有口径'}
  return {status:'confirmation_pending', reason:'找到相似口径，需要对照正文和适用条件'}
}

function aiDecision(input,rows,reply) {
  if (reply?.skip===true) return null
  const target = rows.find(row=>row.id===reply?.target_id)
  const quoted = (quote,body) => typeof quote==='string' && quote.trim().length>=3 && quote.length<=600 && body.includes(quote)
  if (!target || !['reuse','conflict','coexist','new'].includes(reply.action) ||
      typeof reply.reason!=='string' || !reply.reason.trim() || reply.reason.length>600 ||
      !quoted(reply.candidate_quote,input.definition.slice(0,2400)) || !quoted(reply.match_quote,target.definition.slice(0,2400))) return
  const recommendation = {action:reply.action,target_id:target.id,concept_key:target.concept_key,
    reason:reply.reason,candidate_quote:reply.candidate_quote,match_quote:reply.match_quote}
  if (reply.action==='reuse' && equivalent(input,target) &&
      !rows.some(row=>row!==target && (row.concept_key===target.concept_key || row.concept_key===input.concept_key) && !equivalent(input,row))) {
    return {status:'reuse',target_id:target.id,concept_key:target.concept_key,reason:'正文和适用条件一致',recommendation}
  }
  return {status:'confirmation_pending',reason:'已生成语义比对建议，需要确认差异和适用条件',recommendation}
}

function rulesResult(input,found) {
  const decision=comparisonDecision(input,found.matches)
  const exact=input.scope==='project' ? found.matches.filter(hit=>hit.concept_key===input.concept_key) : []
  const classification={reuse:'equivalent',conflict:'conflict',new:'new',
    confirmation_pending:exact.length && exact.every(hit=>!hit.conflict_eligible && !equivalent(input,hit)) ? 'coexist_candidate' : 'compare_required'}[decision.status]
  return {...found,...decision,classification,mode:'rules',
    fingerprint:digest([input,found.matches.map(({id,revision})=>[id,revision]).sort(([a],[b])=>a.localeCompare(b))])}
}

export function comparePersonalCapture(service,input) {
  return rulesResult(input,personalMatches(service,input))
}

export async function compareCapture(service,input,model,{terms={},useAi=true}={}) {
  if (!terms || typeof terms!=='object' || Array.isArray(terms) ||
      Object.entries(terms).some(([key,value])=>!termNames.includes(key) || typeof value!=='string' || value.length>300)) {
    throw new Error('补充检索词无效')
  }
  const collect = () => input.scope==='project' ? projectMatches(service,input,terms) : personalMatches(service,input)
  const result = rulesResult(input,collect())
  if (!model || !useAi || result.status!=='confirmation_pending') return result
  // Never send part of the exact set to the model and then treat it as a complete comparison.
  const exact = input.scope==='project' ? result.matches.filter(hit=>hit.concept_key===input.concept_key) : []
  if (exact.length>8) return {...result,merge_suggestion:true,ai_status:'too_many_exact'}
  const exactIds = new Set(exact.map(hit=>hit.id))
  const matches = [...exact,...result.matches.filter(hit=>!exactIds.has(hit.id))].slice(0,8)
  const scope = input.scope==='personal' ? {} : {workspace_id:input.workspace_id,project_id:input.project_id}
  const endpoint = (value,workspace_id,project_id) => ({id:value.id,title:value.title,scope:value.scope,
    body:value.definition.slice(0,2400),workspace_id,project_id})
  const before = await model.compareCapture({id:randomUUID(),task:'capture_comparison',scope,
    candidate:endpoint({...input,id:'candidate',scope:input.applicability},scope.workspace_id,scope.project_id),
    endpoints:matches.map(hit=>endpoint(hit,scope.workspace_id,hit.level==='project'?scope.project_id:undefined))})
  if (before.status!=='ok') return {...result,ai_status:before.status}
  const current = rulesResult(input,collect())
  if (current.fingerprint!==result.fingerprint) {
    return {...current,status:'confirmation_pending',reason:'相关记忆已变化，请重新比对',ai_status:'stale'}
  }
  const decision = aiDecision(input,matches,before.reply)
  if (!decision) return {...result,ai_status:decision===null?'skipped':'invalid_response'}
  if (decision.status==='reuse' && input.scope==='project') {
    const targetVersions = exactMatches(service,scopeWithContext(input),decision.concept_key)
    if (targetVersions.some(hit=>!equivalent(input,hit)) || !targetVersions.some(hit=>hit.id===decision.target_id)) {
      return {...result,mode:'ai',ai_status:'ok',recommendation:decision.recommendation}
    }
  }
  return {...result,...decision,classification:decision.status==='reuse' ? 'equivalent' : result.classification,mode:'ai',ai_status:'ok'}
}
