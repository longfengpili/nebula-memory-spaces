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
  const active=row=>row.at>at-window && (includeNewer || row.at<=at)
  return {events:(saved?.events ?? []).filter(active),
    reviewed:(saved?.reviewed ?? []).filter(active),
    priority_streak:saved?.priority_streak ?? 0}
}

const save=(service,state)=>service.saveConfigRecord('settings',key,state,{replace:true})

export function recordWikiFeedback(service,{scope,query,task,evidence,pages,summaries},at=Date.now()) {
  if (!service.database || typeof query!=='string' || !query.trim() ||
      !['sufficient','partial','insufficient'].includes(evidence.status) || !contextAllowed(service,scope)) return
  const allowed=pages.filter(row=>!row.archive && (!row.workspace_id || row.workspace_id===scope.workspace_id) &&
    (!row.project_id || row.project_id===scope.project_id) &&
    (!scope.context_id || !context(row) || context(row)===scope.context_id))
  const byId=new Map(allowed.map(page=>[page.id,page]))
  const {reads=[],decisions=[],queries=[],conditions}=evidence.trace ?? {}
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
    kind='missing'
  }
  if (!kind) return

  const topic=summaries.get(anchor?.id)?.topic
  const located=anchor && !nonSourceTopic(topic)
  if (!located) kind='unlocated'
  const owner=located ? directoryScopeOf(anchor) : directoryScopeOf(scope)
  if (located && !contextAllowed(service,{...owner,context_id:context(anchor)})) return
  const history=conditions?.version || conditions?.as_of
    ? {version:conditions.version,as_of:conditions.as_of} : undefined
  const group=digest([owner.workspace_id,owner.project_id,scope.context_id,located && context(anchor),
    located ? topic : digest(normalized(query)),history])
  const calendarDay=new Date(at).toLocaleDateString('sv-SE')
  const id=digest([group,task ? ['task',task] : ['day',calendarDay]])
  const event={id,group,kind,at,scope:owner,...(history ? {conditions:history} : {}),
    ...(scope.context_id ? {request_context:{...directoryScopeOf(scope),context_id:scope.context_id}} : {}),
    ...(located ? {topic,context_id:context(anchor),source_id:anchor.id,version:anchor.version} : {}),
    ...(proof && located ? {proof,compared} : {})}
  service.database.transaction(()=>{
    const state=readWikiFeedback(service,at,{includeNewer:true})
    const previous=state.events.find(row=>row.id===id)
    if (previous && points[previous.kind]>=points[kind]) return
    state.events=[...state.events.filter(row=>row.id!==id),event].slice(-2000)
    save(service,state)
  })
}

function rank(events) {
  const repeated=events.filter(row=>row.kind==='supplement').length>=2
  const counted=repeated ? events : events.filter(row=>row.kind!=='supplement')
  const score=counted.reduce((sum,row)=>sum+points[row.kind],0)
  return {score,at:Math.min(...counted.map(row=>row.at)),
    eligible:counted.some(row=>row.kind==='first_wrong') || (counted.length>=2 && score>=3)}
}

export function wikiPriorityCandidates(service,at) {
  const {events,reviewed}=readWikiFeedback(service,at)
  const groups=new Map()
  const completed=new Map(reviewed.map(row=>[row.group,row]))
  for (const row of events) {
    // Historical feedback stays visible as a separate group. Current Wiki cannot stand in for an archived source.
    if (row.kind==='unlocated' || row.conditions) continue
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
  return {...candidate,entries,fingerprint,score,at:oldest,proofs:[...new Set(matching.flatMap(row=>row.proof ? [row.proof] : []))]}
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
    {group:work.group,fingerprint:work.fingerprint,proofs:work.proofs,at}].slice(-500)
  save(service,state)
}

export function countWikiPriorityBatch(service,priority,at) {
  const state=readWikiFeedback(service,at,{includeNewer:true})
  const count=priority ? Math.min(3,state.priority_streak+1) : 0
  if (count!==state.priority_streak) save(service,{...state,priority_streak:count})
}
