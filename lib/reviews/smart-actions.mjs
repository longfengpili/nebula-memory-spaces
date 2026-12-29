import {isDeepStrictEqual as equal} from 'node:util'
import {directoryScopeOf,directoryState,directoryKey,directoryEnabled} from '../wiki/project-directory.mjs'
import {publishDirectoryChanges} from '../wiki/directory-reconciliation.mjs'
import {topicReviewRecords,decideTopicReview} from '../wiki/topic-review-records.mjs'
import {applyTopicDecision,visibleTopicReviews} from '../wiki/directory-topic-review.mjs'
import {typedReviewId} from './review-id.mjs'
import {record} from './smart-ledger.mjs'

function check(ok){
  if(!ok)throw Error('来源、审核状态或生效内容已变化，无法安全操作')
}
const hold=reason=>({status:'held',reason})
function pair(maintenance,r){
  return maintenance.relations.stored().filter(e=>e.from===r.from&&e.to===r.to||e.from===r.to&&e.to===r.from)
}
function sameSource(r){
  return ['from','to'].every(k=>r.endpoints?.some(e=>e.id===r[k]&&e.revision===r.revisions[k]))
}

export function relationAction(service,r){
  const m=service.database.relationMaintenance
  const ai=r.ai,keep=ai?.action==='keep'
  if(r.status!=='pending'||r.cross||r.cross_project||!sameSource(r))return hold('跨项目或来源发生变化')
  if(!ai||!['keep','add'].includes(ai.action)||!['related','reference','same','difference'].includes(r.type)||
     !['scope','version','equivalent'].includes(ai.finding)||!ai.reason)return hold('需要双侧证据，冲突、替换或撤销交由人工')
  if(!['from','to'].every(k=>ai.quotes?.[k]?.trim().length>=8&&r.endpoints.find(e=>e.id===r[k]).body.includes(ai.quotes[k])))
    return hold('缺少可核验的双侧连续原文')
  if(r.type==='same'&&(ai.finding!=='equivalent'||r.endpoints[0].body.trim()!==r.endpoints[1].body.trim())||
    r.type==='difference'&&!['scope','version'].includes(ai.finding))return hold('等价或差异证据不足')
  const before=pair(m,r)
  if(keep?before.length!==1||before[0].type!==r.type:before.length||r.existing)return hold('已有关系需要人工判断')
  const names={related:'相关',same:'相同',difference:'差异',reference:'引用'}
  const reason=keep?'双侧引文已核对，保留现有关系':'双侧引文已核对，新增'+names[r.type]+'关系'
  const result=m.review({workspace_id:r.workspace_id,project_id:r.project_id,id:r.id,decision:'confirm',reviewer:'智能审核',reason})
  check(result.status==='confirmed')
  const edges=pair(m,r)
  check(edges.length===1&&edges[0].type===r.type)
  return {reason,evidence:{...ai,revisions:r.revisions},snapshot:{keep,edges,decisions:result.decisions}}
}

export function undoRelation(service,item,snapshot,actor){
  const m=service.database.relationMaintenance,r=m.detail(item)
  check(r.status==='confirmed'&&sameSource(r)&&equal(snapshot.decisions,r.decisions)&&equal(pair(m,r),snapshot.edges))
  if(!snapshot.keep)m.relations.write(m.relations.stored().filter(e=>!equal(e,snapshot.edges[0])))
  const decisions=[...r.decisions,{decision:'undo',status:'pending',reviewer:actor.actor_name,at:new Date().toISOString()}]
  check(service.database.db.prepare("UPDATE candidates SET status='pending',decisions=? WHERE dataset=? AND id=? AND status='confirmed'")
    .run(JSON.stringify(decisions),m.log.dataset,r.id).changes===1)
}

export function wikiAction(service,r,verification){
  const scope=directoryScopeOf(r), move=r.kind==='move'&&verification?.supported&&verification.change_needed!==false
  if(!move&&r.kind!=='link')return hold('归类需独立复核，拆分和合并需人工确认')
  if(r.moves?.length!==1||r.sources?.length!==2||r.sources[0].id===r.sources[1].id||
      !r.sources.every(s=>s.quote?.trim()&&s.version)||!r.basis||!r.reason)return hold('缺少来源或主题快照')
  const id=r.sources[0].id,before=directoryState(service,scope).entries.find(e=>e.id===id)
  check(before&&r.moves[0].id===id&&r.moves[0].to===r.to&&!before.related_topics?.includes(r.to))
  const publication=applyTopicDecision(service,scope,r,'accept',{automatic:Boolean(move),smart:true})
  const after=directoryState(service,scope).entries.find(e=>e.id===id)
  check(move?after?.topic===r.to:after?.related_topics?.includes(r.to))
  return {reason:move?'唯一强匹配通过独立复核':'同范围双侧引文已复验，仅增加主题链接',
    evidence:{from:r.from,to:r.to,sources:r.sources,reason:r.reason,verification,publication},
    snapshot:{id,topic:after.topic,previous:before.topic,preferred_child:before.preferred_child,move:Boolean(move)}}
}

export function recordMove(service,scope,review,verification){
  const row={...review,...scope,review_type:'wiki',title:review.sources[0].title}
  row.review_id=typedReviewId('wiki',row)
  const result=wikiAction(service,row,verification)
  check(!result.status)
  record(service,row,result)
  return result.evidence.publication
}

export function undoWiki(service,item,snapshot,evidence){
  const scope=directoryScopeOf(item),key=directoryKey(scope),state=directoryState(service,scope)
  const r=topicReviewRecords(service,key).find(row=>row.id===item.id)
  check(directoryEnabled(service,scope)&&r?.status===(snapshot.move?'applied':'accepted')&&!state.stale&&!state.pending)
  const entry=state.entries.find(e=>e.id===snapshot.id)
  check(entry?.topic===snapshot.topic&&evidence.sources.every(s=>state.entries.some(e=>e.id===s.id&&e.version===s.version&&
    e.topic===(s.id===snapshot.id?snapshot.topic:s.topic))))
  if(!snapshot.move){
    const pending={...r,status:'pending'}
    // Compare the exact two topic memberships; unrelated publications do not invalidate an undo.
    check(visibleTopicReviews(service,scope,state,[pending])[0]?.status==='pending')
  }
  if(snapshot.move)check(state.version===evidence.publication)
  else check(entry.related_topics?.includes(evidence.to))
  const next=snapshot.move?{...entry,topic:snapshot.previous,preferred_child:snapshot.preferred_child}:
    {...entry,related_topics:entry.related_topics.filter(t=>t!==evidence.to)}
  publishDirectoryChanges(service,scope,state,new Map([[entry.id,next]]))
  decideTopicReview(service,key,r,'pending','管理员撤销智能审核')
}
