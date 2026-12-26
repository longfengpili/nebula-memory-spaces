import { descriptorReader, inClassification } from './universal-ranking.mjs'
import { planRecall } from './universal-query.mjs'
import { graphEdgeLabel } from './project-recall.mjs'
import { memoryScorer, sortScoredRecall } from './recall-scoring.mjs'
import { describeRecallRun } from './recall-settings.mjs'
import { matchesUpdate } from '../project-memory.mjs'
import { recallNeighbours } from './recall-neighbours.mjs'
import { querySummary, understandQuery, weakQueryVariants, weakRetrySummary } from './retrieval-query.mjs'

export function globalRecall(service, { query, limit, preferences, intent, graphConfig, archiveLevel, updatedAfter, sourceVisible, context }) {
  const retrievalQuery = intent.query || query
  const readDocument = service.sourceArchive.documentReader()
  const classify=Boolean(preferences.domains?.length||preferences.knowledge_types?.length)
  const describe=descriptorReader(service)
  const visible=entry=>!classify||inClassification(describe({...entry,path:entry.id}),preferences)
  const readAnnotations = service.annotations.snapshot()
  const plan = planRecall(retrievalQuery,preferences)
  let query_analysis = querySummary(plan)
  const empty = { unavailable:[], batches:[] }
  const archivesOnly = archiveLevel || plan.intent === 'source'
  const reliable = hit => (hit.match_quality ?? 0) >= 3
  const collect = retryStage => {
    const weak_retry = retryStage !== undefined
    const settings = { ...preferences,recent:intent.recent,weak_retry,retryStage }
    const ordinary = archivesOnly ? empty : service.database
      ? service.personalProfileRecall(retrievalQuery, limit, updatedAfter, settings)
      : service.ordinaryDiagram.recall({ ...graphConfig,workspaces:service.workspaces() },query,limit,plan)
    const business = archivesOnly ? empty : service.globalBusinessRecall(query,limit,updatedAfter,settings,readAnnotations)
    const unavailable = [...business.unavailable,...ordinary.unavailable]
    const batches = [...business.batches,...ordinary.batches]
    try {
      batches.push(service.sourceArchive.recall(retrievalQuery,limit,archiveLevel,
        entry=>sourceVisible(entry) && visible(entry) && matchesUpdate(updatedAfter,entry.updated_at ?? entry.confirmed_at),
        { ...settings,service,weakRetry:weak_retry,retryStage },readDocument))
    } catch { unavailable.push(archiveLevel ? '个人知识' : '资料原件') }
    return { batches,unavailable }
  }
  const initial = collect()
  const variants = preferences.weak_retry && !initial.batches.some(batch=>batch.hits.some(reliable))
    ? weakQueryVariants(plan) : []
  const attempts = []
  let results = initial
  let retried = new Set()
  for (const [stage,variant] of variants.entries()) {
    attempts.push(variant)
    results = collect(stage)
    retried = new Set(results.batches.flatMap(batch=>batch.retry_ids ?? []))
    if (retried.size) break
  }
  const { batches,unavailable } = results
  if (attempts.length) {
    const existing = new Set([
      ...initial.batches.flatMap(batch=>batch.hits.map(hit=>hit.id)),
      ...batches.flatMap(batch=>batch.retry_existing_ids ?? [])
    ])
    const added = [...retried].filter(id=>!existing.has(id)).length
    query_analysis = { ...query_analysis, ...(retried.size ? { intent:attempts.at(-1).intent } : {}),
      weak_retry:weakRetrySummary(attempts,retried.size,added) }
  }
  const arms = ['lexical', 'time', 'graph', 'profile']
  const signals = Object.fromEntries(arms.map(arm => [arm, new Map(batches.flatMap(batch =>
    batch.recall[arm].map(hit => [hit.id, hit])))]))
  const typePriority = hit => {
    if (plan.intent === 'definition') return {project:4, company:3}[hit.level] ??
      (hit.source_kind === 'published_wiki' ? 2 : 0)
    if (plan.intent === 'method') return hit.source_kind === 'published_wiki' ? 3 :
      hit.source_kind === 'chat_summary' ? 2 : 0
    return 0
  }
  // BM25F scores are local to each index. Merge by rank within each index instead of mixing the raw scores.
  const indexedPosition = hit => hit.lexical_position ?? Infinity
  const confirmed = hit => hit.confirmed_at ?? hit.updated_at ?? ''
  if(plan.understanding && preferences.rerank!==false){
    for(const {hits} of batches)hits.forEach((hit,i)=>{hit.lexical_position=i})
  }
  const priority = (a,b) => plan.understanding && preferences.rerank!==false ?
    Number((b.match_quality??0)>=5)-Number((a.match_quality??0)>=5) ||
    (preferences.explicitRecent?confirmed(b).localeCompare(confirmed(a)):0) || indexedPosition(a)-indexedPosition(b) :
    Number(reliable(b)) - Number(reliable(a)) ||
    (preferences.bm25f ? Number((b.match_quality ?? 0)>=5)-Number((a.match_quality ?? 0)>=5) : 0) ||
    typePriority(b) - typePriority(a) ||
    (b.match_quality ?? 0) - (a.match_quality ?? 0) ||
    (intent.recent ? confirmed(b).localeCompare(confirmed(a)) : 0) ||
    (preferences.bm25f ? indexedPosition(a)-indexedPosition(b) : 0)
  const baseline=batches.flatMap(batch=>batch.hits).sort((a,b)=>priority(a,b) || b.score-a.score || a.id.localeCompare(b.id))
  const scorer=memoryScorer(service,preferences,hit=>hit.id)
  const ranked=scorer ? sortScoredRecall(baseline,priority,hit=>scorer(hit,hit.score)) : baseline
  const seen = new Set()
  const hits = ranked.filter(hit => {
    if (seen.has(hit.id)) return false
    seen.add(hit.id)
    return true
  }).slice(0, limit)
  const related = new Map()
  if (preferences.graph && !plan.understanding?.locked && hits.some(reliable)) {
    const inScope = item => visible(item) && (!archiveLevel || item.level === archiveLevel) &&
      matchesUpdate(updatedAfter,item.updated_at ?? item.confirmed_timestamp ?? item.confirmed_at)
    const { byId,neighbours } = service.database && plan.intent === 'definition'
      ? recallNeighbours(hits.filter(inScope),service.relationsAmong(hits,readDocument))
      : service.recallNeighbours.read(graphConfig,readDocument,inScope,!archiveLevel && !updatedAfter && !classify)
    for (const seed of hits.filter(reliable).slice(0,5)) {
      const visited = new Set([seed.id])
      let frontier = [{ ids:[seed.id], types:[] }]
      for (let hop=1; hop<=preferences.graph_hops && frontier.length; hop++) {
        const next = []
        for (const route of frontier) for (const { target,type } of (neighbours.get(route.ids.at(-1)) ?? []).slice(0,16)) {
          if (visited.has(target)) continue
          visited.add(target)
          const other = byId.get(target)
          const graph_path = [...route.ids,target]
          const graph_edges = [...route.types,type]
          next.push({ ids:graph_path, types:graph_edges })
          if (signals.graph.has(target)) continue
          const reason = '关系关联：' + seed.title + '（' + hop + ' 跳） · ' + graph_edges.map(graphEdgeLabel).join(' → ')
          const supporting = (plan.intent === 'method' && other.source_kind === 'registered_source') ||
            (plan.intent === 'source' && other.source_kind === 'published_wiki')
          const existing = hits.some(hit=>hit.id===target)
          if (supporting && related.size < limit && !existing) related.set(target,{ ...other,reason })
          else if (existing || (hits.length < limit && plan.intent === 'general' && other.level !== 'ordinary')) {
            if (!existing) hits.push({ ...other,score:(seed.score ?? 0)*(0.3**hop),reason })
            signals.graph.set(target,{ id:target,reason,graph_path,graph_edges,
              graph_titles:graph_path.map(id=>byId.get(id)?.title ?? id) })
          }
        }
        frontier = next
      }
    }
  }
  if (preferences.profiles && hits.some(hit => hit.level === 'ordinary' || hit.entry_type === 'profile')) {
    try {
      const personalIds = new Set(service.personalProfile().items.map(item => item.id))
      for (const hit of hits) {
        if (personalIds.has(hit.id)) hit.profile_kind = 'personal'
      }
    } catch { /* 画像登记暂不可读时仍返回关键词结果 */ }
  }
  for (const hit of hits) {
    if (preferences.profiles && hit.profile_kind) signals.profile.set(hit.id,{ id:hit.id,reason:'已标记用于画像' })
    if (!preferences.profiles) delete hit.profile_kind
    if (intent.recent && signals.lexical.has(hit.id) && confirmed(hit)) {
      signals.time.set(hit.id,{ id:hit.id,reason:'最近收录：' + confirmed(hit) })
    }
    if (scorer && !hit.scoring) hit.scoring=scorer(hit,hit.score)
    delete hit.lexical_position
  }
  const recall = Object.fromEntries(arms.map(arm =>
    [arm, hits.flatMap(hit => signals[arm].has(hit.id) && (arm !== 'profile' || preferences.profiles) &&
      (arm !== 'graph' || preferences.graph) ? [signals[arm].get(hit.id)] : [])]))
  const recall_run = describeRecallRun(preferences,{ kind:archiveLevel ? 'personal' : 'global' },
    { intent,updated_after:updatedAfter,analysis:query_analysis })
  if (context) context.candidate_count=seen.size+hits.filter(hit=>!seen.has(hit.id)).length
  const profile_access = service.profileAccess({},hits)
  return { hits, recall, recall_run, profile_access, unavailable, query_analysis, related_sources:[...related.values()] }
}
