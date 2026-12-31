import {createHash} from 'node:crypto'
import {directoryScopeOf} from './project-directory.mjs'

const day=86_400_000
const window=14*day
const cooldown=7*day
const key='wiki-inspection-feedback'
const points={supplement:1,missing:3,first_wrong:5,unlocated:0}
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const context=row=>row.source_context_id ?? null
const normalized=value=>typeof value==='string' ? value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'') : ''
const nonSourceTopic=topic=>!topic || topic==='资料原件' || topic.includes('（待归类）')

// Only count explicit, mutually exclusive qualifiers. Reading another useful source is normal.
const exclusiveQualifiers=[
  [/首日新增|D0新增/i,/全体活跃|全部活跃|全量活跃/],
  [/自然日|日历日/,/滚动\s*24\s*小时|滚动\s*24h/i],
  [/以用户(?:数)?为分母|按用户去重/,/以(?:事件|展示|次数)(?:数)?为分母/]
]
function explicitMismatch(query,first,correct) {
  const label=row=>[row.scope,row.title].filter(Boolean).join(' ')
  return exclusiveQualifiers.some(pair=>pair.some((wanted,i)=>{
    const other=pair[1-i]
    return wanted.test(query) && !other.test(query) && wanted.test(label(correct)) && !other.test(label(correct)) &&
      other.test(label(first)) && !wanted.test(label(first))
  }))
}

function locateTopic(pages,summaries,query,reads) {
  const text=normalized(query)
  const candidates=pages.filter(page=>summaries.has(page.id) &&
    [page.title,page.concept_key,...(page.aliases ?? [])].map(normalized)
      .some(label=>label.length>=4 && text.includes(label)))
  if (candidates.length) {
    const identities=new Set(candidates.map(page=>JSON.stringify([
      page.workspace_id,page.project_id,context(page),summaries.get(page.id).topic
    ])))
    return identities.size===1 ? candidates[0] : null
  }
  const read=reads[0]
  const page=pages.find(item=>item.id===read?.path && item.version===read.version)
  const topic=normalized(summaries.get(page?.id)?.topic)
  return page && topic.length>=4 && text.includes(topic) ? page : null
}

export function readWikiFeedback(service,at,{includeNewer=false}={}) {
  const saved=service.configRecord('settings',key)
  const active=row=>row.at>at-(row.gap?90*day:window) && (includeNewer || row.at<=at)
  return {events:(saved?.events ?? []).filter(active),
    reviewed:(saved?.reviewed ?? []).filter(active),
    priority_streak:saved?.priority_streak ?? 0}
}

const save=(service,state)=>service.saveConfigRecord('settings',key,state,{replace:true})

export function recordWikiFeedback(service,input,at=Date.now()){
  const claims=input.evidence?.claims??[]
  if(claims.some(c=>c.status==='conflict'))return
  const gaps=claims.filter(c=>c.status==='missing' && c.required)
  if(!gaps.length)return recordEvent(service,input,at)
  for(const gap of gaps)recordEvent(service,input,at,gap)
}

function recordEvent(service,{scope,query,task,evidence,pages,summaries},at,claimGap) {
  if (!service.database || typeof query!=='string' || !query.trim() ||
      !['sufficient','partial','insufficient'].includes(evidence.status) || !contextAllowed(service,scope)) return
  const allowed=pages.filter(row=>!row.archive && (!row.workspace_id || row.workspace_id===scope.workspace_id) &&
    (!row.project_id || row.project_id===scope.project_id) &&
    (!scope.context_id || !context(row) || context(row)===scope.context_id))
  const byId=new Map(allowed.map(page=>[page.id,page]))
  const {reads=[],decisions=[],queries=[],conditions}=evidence.trace ?? {}
  if(claimGap && (service.configRecord('settings','ai-directory-settings')?.navigation?.gap_tracking===false ||
      evidence.claims.some(c=>c.status==='conflict'))) return
  let anchor, kind, proof, compared
  if (evidence.status==='sufficient' && decisions.at(-1)?.verification==='supported') {
    const first=byId.get(reads[0]?.path)
    for (const cite of evidence.citations ?? []) {
      const target=byId.get(cite.path)
      if (!target || reads.find(row=>row.path===target.id)?.version!==target.version ||
          !cite.quote || !target.body.includes(cite.quote)) continue
      if (first && first.version===reads[0].version && first.id!==target.id && decisions[0]?.enough===false &&
          first.workspace_id===target.workspace_id && first.project_id===target.project_id && context(first)===context(target) &&
          !(evidence.citations ?? []).some(item=>item.path===first.id) && explicitMismatch(query,first,target)) {
        anchor=target
        kind='first_wrong'
        proof=digest([first.id,first.version,target.id,target.version,cite.quote])
        compared={id:first.id,version:first.version}
        break
      }
      if (!anchor && new Set(queries.map(normalized).filter(Boolean)).size>1) {
        anchor=target
        kind='supplement'
      }
    }
  } else if (evidence.status==='insufficient' || evidence.status==='partial') {
    anchor=locateTopic(allowed,summaries,query,reads)
    if(claimGap){
      const cited=new Set(evidence.citations?.map(c=>c.path))
      const matched=reads.filter(r=>byId.get(r.path)?.version===r.version && summaries.has(r.path))
      if(!anchor && cited.size===1)anchor=byId.get([...cited][0])
      if(!anchor && matched.length===1)anchor=byId.get(matched[0].path)
      if(!matched.some(r=>r.path===anchor?.id))anchor=null
    }
    kind='missing'
  }
  if (!kind) return

  const topic=summaries.get(anchor?.id)?.topic
  const located=anchor && !nonSourceTopic(topic)
  if (!located) kind='unlocated'
  const owner=located ? directoryScopeOf(anchor) : directoryScopeOf(scope)
  if (located && !contextAllowed(service,{...owner,context_id:context(anchor)})) return
  const history=conditions?.version || conditions?.as_of || conditions?.known_at
    ? {version:conditions.version,as_of:conditions.as_of,...(conditions.known_at?{known_at:conditions.known_at}:{})} : undefined
  const gap=claimGap ? gapSignal(claimGap,anchor,scope,query,task,reads) : undefined
  if(gap && history)gap.key=digest([gap.key,history])
  const group=gap?.key ?? digest([owner.workspace_id,owner.project_id,scope.context_id,located && context(anchor),
    located ? topic : digest(normalized(query)),history])
  const calendarDay=new Date(at).toLocaleDateString('sv-SE')
  const id=digest([group,task ? ['task',task] : ['day',calendarDay]])
  const event={id,group,kind,at,scope:owner,...(gap?{gap}:{}),...(history ? {conditions:history} : {}),
    ...(scope.context_id ? {request_context:{...directoryScopeOf(scope),context_id:scope.context_id}} : {}),
    ...(located ? {topic,context_id:context(anchor),source_id:anchor.id,version:anchor.version} : {}),
    ...(proof && located ? {proof,compared} : {})}
  service.database.transaction(()=>{
    const state=readWikiFeedback(service,at,{includeNewer:true})
    const previous=state.events.find(row=>row.id===id)
    if (previous && points[previous.kind]>=points[kind] && (!gap||previous.at>at-7*day)) return
    state.events=[...state.events.filter(row=>row.id!==id),event].slice(-2000)
    save(service,state)
  })
}

// 仅保留分类和指纹，不把用户问句或模型生成的缺口文本送入后台。
function gapSignal(claim,anchor,scope,query,task,reads){
  const text=claim.gap||claim.text
  const field=text.match(/\b[a-z]\w*(?:[._]\w+)+\b/i)?.[0]?.toLowerCase()
  const category=field?'字段':text.match(/分子|分母|时间窗|人群|事件|版本|过滤条件/)?.[0]??'定义'
  const key=digest([scope.workspace_id,scope.project_id,scope.context_id,anchor?.id,anchor?.version,
    category,field??normalized(text),anchor?null:normalized(query)])
  return {key,category,task:!!task,request:digest([task||'',normalized(query)]),archive:!!anchor && reads.some(r=>r.path===anchor.id && r.source_file)}
}

export function prioritizeGap(service,{task_id,query,evidence,scope},at=Date.now()){
  const reads=evidence?.trace?.reads??[]
  const request=digest([task_id||'',normalized(query)])
  const gaps=evidence?.claims?.filter(c=>c.status==='missing'&&c.required)??[]
  return markSignals(service,at,row=>row.gap.request===request &&
    gaps.some(c=>gapSignal(c,{id:row.source_id,version:row.version},scope,query,task_id,reads).key===row.group) &&
    row.scope.workspace_id===scope?.workspace_id && row.scope.project_id===scope?.project_id &&
    reads.some(r=>r.path===row.source_id && r.version===row.version))
}

export function blockedGap(service,scope,task,used,at=Date.now()){
  if(!task||!service.configRecord||!service.database?.transaction)return
  return markSignals(service,at,row=>row.scope.workspace_id===scope.workspace_id &&
    row.scope.project_id===scope.project_id && row.request_context?.context_id===(scope.context_id||undefined) &&
    row.id===digest([row.group,['task',task]]) &&
    used.includes('business:'+JSON.stringify([scope.workspace_id||'personal',row.source_id])))
}

function markSignals(service,at,match){
  return service.database.transaction(()=>{
    const state=readWikiFeedback(service,at,{includeNewer:true})
    let count=0
    for(const row of state.events){
      if(!row.gap||row.conditions||!row.source_id||!match(row))continue
      row.gap.urgent=true
      row.at=at
      count++
    }
    if(count)save(service,state)
    return count
  })
}

function rank(events) {
  if(events[0]?.gap)return {eligible:events.some(e=>e.gap.archive||e.gap.urgent) ||
    events.filter(e=>e.gap.task).length>=2,score:events.length*3,at:Math.min(...events.map(e=>e.at))}

  const repeated=events.filter(row=>row.kind==='supplement').length>=2
  const counted=repeated ? events : events.filter(row=>row.kind!=='supplement')
  const score=counted.reduce((sum,row)=>sum+points[row.kind],0)
  return {score,at:Math.min(...counted.map(row=>row.at)),
    eligible:counted.some(row=>row.kind==='first_wrong') || (counted.length>=2 && score>=3)}
}

export function wikiPriorityCandidates(service,at) {
  const {events,reviewed}=readWikiFeedback(service,at)
  const policy=service.configRecord('settings','ai-directory-settings')?.navigation
  const groups=new Map()
  const completed=new Map(reviewed.map(row=>[row.group,row]))
  for (const row of events) {
    // Historical feedback stays visible as a separate group. Current Wiki cannot stand in for an archived source.
    if (row.kind==='unlocated' || row.conditions) continue
    if(row.gap && (row.at<=at-7*day || policy?.gap_tracking===false || policy?.gap_inspection===false))continue
    if (!groups.has(row.group)) groups.set(row.group,[])
    groups.get(row.group).push(row)
  }
  return [...groups].flatMap(([group,rows])=>{
    const {eligible,...order}=rank(rows)
    const done=completed.get(group)
    if (!eligible) return []
    const [{scope,context_id,topic}]=rows
    return [{group,scope,context_id,topic,rows,done,...order}]
  }).sort((a,b)=>b.score-a.score || a.at-b.at || a.group.localeCompare(b.group))
}

export function wikiPriorityWork(candidate,state,at) {
  if (!candidate) return
  const {topic,context_id,rows,done}=candidate
  if(rows[0]?.gap && done?.revision_id)return
  const members=state.entries.filter(row=>row.topic===topic && context(row)===context_id)
  const byId=new Map(members.map(row=>[row.id,row]))
  const visibleById=new Map(state.entries.filter(row=>context(row)===context_id).map(row=>[row.id,row]))
  const fingerprint=digest(members.map(row=>[row.id,row.version]).sort())
  const matching=rows.filter(row=>byId.get(row.source_id)?.version===row.version &&
    (row.kind!=='first_wrong' || (row.compared && visibleById.get(row.compared.id)?.version===row.compared.version)))
  const applicable=done?.fingerprint===fingerprint
    ? matching.filter(row=>row.at>done.at && (at>=done.at+cooldown ||
        (row.kind==='first_wrong' && !done.proofs.includes(row.proof))))
    : matching
  if (!applicable.length) return
  const {score,eligible,at:oldest}=rank(applicable)
  if (!eligible) return
  const anchors=new Set([...applicable].sort((a,b)=>points[b.kind]-points[a.kind] || a.at-b.at).map(row=>row.source_id))
  const entries=[...anchors].map(id=>byId.get(id)).concat(members.filter(row=>!anchors.has(row.id)))
  const gap=applicable[0].gap
  return {...candidate,entries,fingerprint,score,at:oldest,...(gap?{gap}:{}),proofs:[...new Set(matching.flatMap(row=>row.proof ? [row.proof] : []))]}
}

function contextAllowed(service,scope) {
  if (!scope?.context_id) return true
  if (!service.bindings || !service.verifyBinding) return false
  try {
    const workspace=service.workspace(scope.workspace_id)
    const row=service.bindings(scope.workspace_id).find(item=>item.project_id===scope.project_id && item.context_id===scope.context_id)
    return !!row && !!service.verifyBinding(workspace,row)
  } catch { return false }
}

export function wikiFeedbackContextAllowed(service,scope,contextId,rows) {
  if (!contextAllowed(service,{...scope,context_id:contextId})) return []
  const decisions=new Map()
  return rows.filter(row=>{
    const key=JSON.stringify(row.request_context)
    if (!decisions.has(key)) decisions.set(key,contextAllowed(service,row.request_context))
    return decisions.get(key)
  })
}

export function finishWikiPriority(service,work,at) {
  const state=readWikiFeedback(service,at,{includeNewer:true})
  state.reviewed=[...state.reviewed.filter(row=>row.group!==work.group),
    {group:work.group,fingerprint:work.fingerprint,proofs:work.proofs,at,
      ...(work.gap?{gap:true,revision_id:work.revision_id}: {})}].slice(-500)
  save(service,state)
}

export function countWikiPriorityBatch(service,priority,at) {
  const state=readWikiFeedback(service,at,{includeNewer:true})
  const count=priority ? Math.min(3,state.priority_streak+1) : 0
  if (count!==state.priority_streak) save(service,{...state,priority_streak:count})
}
