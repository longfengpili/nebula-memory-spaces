import {candidateTopics} from './topics.mjs'
import {decideTopicReview,topicReviewRecords} from './topic-review-records.mjs'
import {directoryEnabled,directoryInventory,directoryKey,directoryState} from './project-directory.mjs'
import {publishDirectoryChanges} from './directory-reconciliation.mjs'

const context=row=>row.source_context_id ?? null
const string=(value,limit)=>typeof value==='string' && value.length<=limit && value.trim()
const reviewedKinds=new Set(['move','merge','split','link'])

function topicMembers(state,topics,contextId) {
  return state.entries.filter(entry=>topics.includes(entry.topic) && context(entry)===contextId)
}

function basis(rows) {
  return rows.map(({id,version,topic,quote,preferred_child})=>JSON.stringify([id,version,topic,quote,preferred_child])).sort()
}

export function topicChecks(state,input,inventory) {
  const checks=new Map()
  for (const entry of input) {
    const source=inventory.get(entry.id)
    const options=candidateTopics(source,state.entries,inventory,{excludeCurrent:entry.topic,wiki:state.wiki})
    const peers=topicMembers(state,[entry.topic],context(entry)).filter(peer=>{
      const other=inventory.get(peer.id)
      return peer.id!==entry.id && other && !other.archive && other.version===peer.version &&
        other.body.includes(peer.quote) && (other.concept_key!==source.concept_key || other.scope!==source.scope ||
          JSON.stringify(other.versions ?? [])!==JSON.stringify(source.versions ?? []))
    }).slice(0,2).map(({id,title,topic,version,summary,quote},i)=>({id,title,topic,version,summary,quote,ref:'P'+(i+1)}))
    if (options.length || peers.length) {
      const currentMatch=options.some(row=>row.strong) && candidateTopics(source,
        topicMembers(state,[entry.topic],context(entry)),inventory).some(row=>row.strong)
      checks.set(entry.id,{id:entry.id,topic:entry.topic,options,peers,currentMatch})
    }
  }
  return checks
}

export function topicCheckInput(checks) {
  const excerpt=({ref,title,summary,quote,scope,versions})=>({ref,title,summary,quote,scope,versions})
  return [...checks.values()].map(({id,topic,options,peers})=>({id,topic,peers:peers.map(excerpt),
    options:options.map(candidate=>({topic:candidate.topic,sources:candidate.sources.map(excerpt)}))}))
}

export function visibleTopicReviews(service,scope,state,records=topicReviewRecords(service,directoryKey(scope))) {
  const current=new Map(state.entries.map(entry=>[entry.id,entry]))
  return records.map(review=>{
    if (review.status!=='pending') return review
    const refs=review.kind==='classify' ? review.sources.slice(0,1) : review.sources
    const stale=refs.some(ref=>current.get(ref.id)?.version!==ref.version || current.get(ref.id)?.topic!==ref.topic) ||
      (review.basis && JSON.stringify(review.basis)!==JSON.stringify(basis(topicMembers(state,[review.from,review.to],review.context_id))))
    return stale ? {...review,status:'stale'} : review
  })
}

export function topicFindings(state,inventory,checks,rows,resolveQuote) {
  if (!Array.isArray(rows) || rows.length>checks.size*2) return []
  const findings=[]
  for (const row of rows) {
    const checked=checks.get(row?.id)
    const source=inventory.get(row?.id)
    const to=string(row?.target_topic,64)
    if (!checked || !source || !to || to===checked.topic || !reviewedKinds.has(row.action) || !string(row.reason,600)) continue
    const quote=resolveQuote(row.id,row.quote)
    const choice=checked.options.find(candidate=>candidate.topic===to)
    const witness=(row.action==='split' ? checked.peers : choice?.sources)?.find(item=>item.ref===row.target_ref)
    if (!quote || !witness || (row.action==='split' && state.entries.some(entry=>entry.topic===to))) continue
    if (row.action==='link' && state.entries.find(entry=>entry.id===row.id)?.related_topics?.includes(to)) continue
    const members=topicMembers(state,[checked.topic,to],context(source))
    const moving=topicMembers(state,[checked.topic],context(source)).filter(entry=>!inventory.get(entry.id)?.archive)
    if (row.action==='merge' && moving.length!==topicMembers(state,[checked.topic],context(source)).length) continue
    const moves=row.action==='merge' ? moving.map(entry=>({id:entry.id,title:entry.title,to})) : [{id:row.id,title:source.title,to}]
    const auto=row.action==='move' && !checked.currentMatch && choice.unique_strong && witness.strong && moving.length>1
    findings.push({kind:row.action,status:'pending',auto,from:checked.topic,to,options:[to],moves,context_id:context(source),
      basis:basis(members),sources:[{id:source.id,title:source.title,version:source.version,topic:checked.topic,quote},
        {...witness,topic:row.action==='split' ? checked.topic : to}],reason:row.reason.trim()})
  }
  return findings
}

export function applyTopicDecision(service,scope,review,decision,{target,automatic=false,smart=false}={}) {
  const key=directoryKey(scope)
  if (!['accept','reject'].includes(decision) || review.status!=='pending') throw Error('主题建议已处理或决定无效')
  const stored=topicReviewRecords(service,key).find(row=>row.id===review.id)
  if (stored?.status!=='pending') throw Error('主题建议已处理')
  if (decision==='reject') return decideTopicReview(service,key,stored,'rejected','人工驳回')
  const state=directoryState(service,scope)
  if (!directoryEnabled(service,scope)) throw Error('当前范围尚未启用 Wiki')
  if (!state.version || state.pending || state.stale) throw Error('Wiki 已变化，请重新复盘')
  const current=new Map(state.entries.map(entry=>[entry.id,entry]))
  const inventory=new Map(directoryInventory(service,scope).map(entry=>[entry.id,entry]))
  const primary=stored.sources[0]
  const to=target ?? stored.to
  const contextId=context(current.get(primary.id) ?? {})
  const sources=stored.kind==='classify' ? [primary,...stored.sources.slice(1).filter(row=>row.topic===to)] : stored.sources
  if (!stored.options.includes(to) || sources.length<2 || sources.some(row=>{
    const source=inventory.get(row.id), entry=current.get(row.id)
    return !source || source.archive || !entry || entry.version!==row.version || entry.topic!==row.topic ||
      context(entry)!==contextId || !source.body.includes(row.quote)
  }) || (stored.basis && JSON.stringify(stored.basis)!==JSON.stringify(basis(topicMembers(state,[stored.from,stored.to],contextId)))))
    throw Error('主题或来源已变化，请重新复盘')
  const moves=stored.kind==='classify' ? [{id:primary.id,to}] : stored.moves
  if (automatic) {
    const source=inventory.get(primary.id)
    const currentMatch=candidateTopics(source,topicMembers(state,[stored.from],contextId),inventory).some(row=>row.strong)
    const targetChoice=candidateTopics(source,state.entries,inventory,{excludeCurrent:stored.from}).find(row=>row.topic===to)
    if (!stored.auto || moves.length!==1 || topicMembers(state,[stored.from],contextId).length<=1 ||
        currentMatch || !targetChoice?.unique_strong || !targetChoice.sources.some(row=>row.strong && row.id===stored.sources[1].id)) {
      throw Error('主题结构调整需要人工确认')
    }
  }
  const changes=new Map(moves.map(move=>{
    const entry=current.get(move.id)
    if (!entry || context(entry)!==contextId || entry.topic!==stored.from) throw Error('主题或来源已变化，请重新复盘')
    return [entry.id,stored.kind==='link' ? {...entry,related_topics:[...new Set([...(entry.related_topics ?? []),to])]} :
      {...entry,topic:move.to,preferred_child:undefined}]
  }))
  return service.database.transaction(()=>{
    const redirects=stored.kind==='merge' && !state.entries.some(entry=>entry.topic===stored.from && !changes.has(entry.id))
      ? {[stored.from]:to} : undefined
    const version=publishDirectoryChanges(service,scope,state,changes,{redirects})
    decideTopicReview(service,key,stored,automatic?'applied':'accepted',automatic?'模型独立复核通过':smart?'智能审核采纳':'人工采纳')
    return version
  })
}
