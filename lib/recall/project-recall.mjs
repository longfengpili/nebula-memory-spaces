import { rankKnowledge } from './universal-ranking.mjs'
import { planRecall } from './universal-query.mjs'
import {parseKnownAt} from './known-at.mjs'
import { scopedGraphWeights } from './recall-settings.mjs'
import { sortScoredRecall } from './recall-scoring.mjs'
import { relationTypes } from '../relations/memory-relations.mjs'
import { rank, selected } from '../projects/memory-scopes.mjs'
import { understandQuery, withoutSourceRefs, weakQueryVariants, weakRetrySummary } from './retrieval-query.mjs'

const versionToken = /(?<![a-z0-9_.-])(?:v\d+(?:\.\d+)*|\d+\.\d+\.\d+(?:\.\d+)*)(?![a-z0-9_.-])/gi
const recentPhrase = /(?:最近|最新|近期)收录(?:的)?/g
const hasTerms = value => /[\p{L}\p{N}]/u.test(value)
export const personalReference = page => page.level === 'personal' || page.level === 'personal_knowledge'

export function recallTier({ page, exact, quality }, method) {
  if (personalReference(page)) return method && (exact || quality >= 3) ? -1 : rank.personal
  return rank[page.level] ?? rank.project
}

const datedIntent = /(?:(?:截至|截止到|当时|以)\s*)?(\d{4})\s*[-年]\s*(\d{1,2})\s*[-月]\s*(\d{1,2})\s*日?(?:\s*(?:当时|当天|时点|为准|生效|适用|执行))?/u

function businessDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) {
    throw new Error('业务日期须为有效的 YYYY-MM-DD')
  }
  return value
}

export function normalizeValidity(input) {
  if (input === null) return null
  const { from, to, evidence } = input ?? {}
  if (typeof evidence !== 'string' || !evidence.trim() || evidence.length > 400) {
    throw new Error('登记业务生效日期须提供依据')
  }
  const start = businessDate(from)
  const end = to ? businessDate(to) : null
  if (end && end <= start) throw new Error('业务失效日期须晚于生效日期')
  return { from:start, to:end, evidence:evidence.trim() }
}

export function effectiveValidity(page) {
  if (!page.validity) return null
  try { return normalizeValidity(page.validity) }
  catch { return null }
}

export function matchesRecallVersion(page,{version,as_of}) {
  return (!page.superseded_by || Boolean(version || as_of)) &&
    (!version || personalReference(page) || Boolean(page.versions?.includes(version)))
}

export function matchesRecallDate(page,as_of) {
  if (!as_of) return true
  const validity=effectiveValidity(page)
  return Boolean(validity && validity.from<=as_of && (!validity.to || as_of<validity.to))
}

// 文件标签和被询问的版本属于检索词，只有实际筛选条件才能裁掉其他版本。
function versionMention(text,match) {
  const before=text.slice(0,match.index).trimEnd().replace(/[「“‘"'【（(：:\x60]\s*$/u,'').trimEnd()
  const after=text.slice(match.index+match[0].length).replace(/^[+」”’"'】）)\x60\s]*/u,'')
  if (/(?:文件夹|目录|文件名|路径|标题)(?:名(?:称)?)?(?:里|中|上)?(?:写着|写的是?|写了|标注为?|标有|包含|叫作?|为|是)?$/u.test(before)) return true
  if (/(?:是否|是不是|有没有|会不会|有无)(?:只|仅|仅仅)?(?:适用|限定|限制|限|针对|过滤|支持|包含)(?:于|为|在|到)?(?:版本)?$/u.test(before)) return true
  if (/^(?:版本)?\s*(?:是否|是不是|能否|有没有)(?:也|仍然|仍)?(?:适用|被限定|被限制|被过滤|包含在内)/u.test(after) &&
      !/(?:只查|只看|查询|筛选|指定|按|限定|仅看|仅查)(?:版本)?$/u.test(before)) return true
  return /(?:适用于?|限定|限制|仅限|只限|仅针对|只针对)(?:为|在|到)?(?:版本)?$/u.test(before) &&
    /^(?:版本)?(?:吗|么|嘛|[？?])/u.test(after)
}

export function projectRecallIntent(input) {
  const known_at=parseKnownAt(input.known_at)
  let query = input.query
  const text = withoutSourceRefs(query)
  const filters = [...text.matchAll(versionToken)].filter(match=>!versionMention(text,match))
  const versions = [...new Set(filters.map(match=>match[0]))]
  const version = input.version?.trim() || (versions.length === 1 ? versions[0] : '')
  if (version && versions.length === 1 && versions[0] === version) {
    for (const match of filters.reverse()) query = query.slice(0,match.index)+' '+query.slice(match.index+match[0].length)
  }
  const recent = selected(input.recent) || /(?:最近|最新|近期)收录/.test(query)
  if (recent) query = query.replace(recentPhrase, ' ')
  const date = withoutSourceRefs(query).match(datedIntent)
  const inferred = date && /截至|截止到|当时|当天|时点|为准|生效|适用|执行/.test(date[0])
  const as_of = input.as_of != null ? businessDate(input.as_of) :
    inferred ? businessDate([date[1],date[2].padStart(2,'0'),date[3].padStart(2,'0')].join('-')) : undefined
  if (inferred) query = query.replace(date[0], ' ')
  query = query.trim()
  return { version, recent, as_of, ...(known_at ? {known_at} : {}), query: hasTerms(query) ? query : '' }
}

const edgeLabels = { source:'来源', reference:'引用', same:'同一概念', update:'更新', difference:'差异', related:'相关' }
const comparisonSuffix = /(?:的\s*)?(?:版本(?:变更|区别|差异|对比|变化)|新旧(?:口径|对比)|怎么变|如何变化|改了什么)[？?。\s]*$/u
const comparisonIntent = /版本.{0,8}(?:变更|区别|差异|对比)|(?:新旧|前后).{0,6}(?:口径|对比)|怎么变|如何变化|改了什么|版本变化/u
export const graphEdgeLabel = type => edgeLabels[type] ?? edgeLabels.related

function relationWeight(type, query, intent) {
  if (comparisonIntent.test(query) && (type === 'update' || type === 'difference')) return .58
  if (intent === 'source' && (type === 'reference' || type === 'source')) return .55
  if (intent === 'method' && type === 'same') return .4
  return scopedGraphWeights[type]
}

function relations(pages, confirmed, query, intent, historical) {
  const byReference = new Map(pages.map(page => [page.path, page]))
  const edges = new Map()
  const projectConcepts = new Map()
  const connect = (left, right, type) => {
    if (!right || right === left) return
    const weight = relationWeight(type, query, intent)
    for (const [from, to] of [[left, right], [right, left]]) {
      const neighbours = edges.get(from) ?? new Map()
      const previous = neighbours.get(to)
      if (!previous || weight > previous.weight || (weight === previous.weight && type < previous.type)) {
        neighbours.set(to, { to, type, weight })
      }
      edges.set(from, neighbours)
    }
  }
  for (const page of pages) {
    if (page.path.startsWith('native/')) byReference.set(page.path.slice('native/'.length), page)
    if (page.level === 'project' || !page.level) {
      const matches = projectConcepts.get(page.concept_key) ?? []
      matches.push(page)
      projectConcepts.set(page.concept_key, matches)
    }
  }
  for (const page of historical ? [] : pages) {
    for (const source of page.source_ids ?? []) connect(page, byReference.get(source), 'source')
    if (page.level === 'linked_scene') {
      // 只有已获准开放的场景条目参与，同概念才连接当前项目的口径。
      for (const project of projectConcepts.get(page.concept_key) ?? []) connect(page, project, 'same')
    }
  }
  for (const [from, to, type] of confirmed) {
    const page = byReference.get(from)
    if (page) connect(page, byReference.get(to), relationTypes.has(type) ? type : 'related')
  }
  return new Map([...edges].map(([page, neighbours])=>[page,[...neighbours.values()]
    .sort((a,b)=>b.weight-a.weight || a.to.path.localeCompare(b.to.path)).slice(0,16)]))
}

function expandRelations(candidates, lexicalHits, hits, confirmed, query, intent, hops,historical) {
  const seeds = lexicalHits.filter(hit=>hit.quality >= 3 || hit.exact).slice(0,5)
  if (!seeds.length) return
  const edges = relations(candidates, confirmed, query, intent,historical)
  for (const seed of seeds) {
    let frontier = [{ pages:[seed.page], types:[], score:Math.max(seed.score, seed.exact ? 1 : 0) }]
    for (let hop = 1; hop <= hops && frontier.length; hop++) {
      const next = []
      for (const route of frontier) {
        for (const { to, type, weight } of edges.get(route.pages.at(-1)) ?? []) {
          if (route.pages.includes(to)) continue
          const path = [...route.pages,to]
          const types = [...route.types,type]
          const score = route.score * weight
          next.push({ pages:path, types, score })
          const hit = hits.get(to) ?? { page:to, score:0 }
          if (!hit.relation || score > hit.relation.score) {
            hit.relation = { score, hop, from:seed.page.title, path:path.map(item=>item.path), titles:path.map(item=>item.title), types }
            hits.set(to, hit)
          }
        }
      }
      frontier = next
    }
  }
}

export function recallExcerpt(body, query) {
  if (!body) return undefined
  const start = Math.max(0, body.toLowerCase().indexOf(query.toLowerCase()) - 36)
  return (start ? '…' : '') + body.slice(start, start + 150) + (body.length > start + 150 ? '…' : '')
}

export function searchLexical(index, plan, eligible, options, retryEligible=eligible) {
  const hits = index.search(plan,eligible,options)
  if (!options?.weakRetry || hits.some(hit=>hit.exact || hit.quality>=3)) return { hits }
  const variants = weakQueryVariants(plan)
  const stages = options.retryStage === undefined ? variants : variants.slice(options.retryStage,options.retryStage+1)
  if (!stages.length) return { hits }
  const attempts = []
  let retried = []
  for (const variant of stages) {
    attempts.push(variant)
    retried = index.search({ ...plan,intent:variant.intent,variants:[variant],required:variant.required },retryEligible,options)
      .filter(hit=>hit.quality>=3)
    if (retried.length) break
  }
  const merged = new Map(hits.map(hit=>[hit.page,hit]))
  const retry_paths = [...new Set(retried.map(hit=>hit.page.path))]
  const originalPaths = new Set(hits.map(hit=>hit.page.path))
  const retry_existing_paths = retry_paths.filter(path=>originalPaths.has(path))
  for (const hit of retried) merged.set(hit.page,hit)
  return { hits:[...merged.values()],retry_paths,retry_existing_paths,
    analysis:{ weak_retry:weakRetrySummary(attempts,retry_paths.length,retry_paths.length-retry_existing_paths.length),
      ...(retried.length ? { intent:attempts.at(-1).intent } : {}) } }
}

export function recallProject(index, candidates, allPages, intent, confirmed = [], lexicalCandidates = candidates, options) {
  const { version, recent, as_of, query } = intent
  const plan = query ? options?.plan ?? planRecall(query,options) : undefined
  const lexical = plan ? searchLexical(index,plan,new Set(lexicalCandidates),options,new Set(candidates)) : { hits:[] }
  const method = (lexical.analysis?.intent ?? plan?.intent) === 'method'
  const lexicalHits = lexical.hits
  const enhanced=Boolean(plan?.understanding && options?.rerank!==false)
  if(plan?.understanding)options?.supplement?.(plan,candidates,lexicalHits)
  const hits = new Map(lexicalHits.map(hit => [hit.page, { ...hit }]))
  if (!query && (version || recent || as_of)) {
    for (const page of candidates) {
      if (version && personalReference(page)) continue
      hits.set(page, { page, score:0 })
    }
  }
  let seeds = options?.bm25f || lexical.analysis ? [...lexicalHits].sort((a,b)=>b.quality-a.quality || b.score-a.score ||
    a.page.path.localeCompare(b.page.path)) : lexicalHits
  const comparisonTopic = query?.replace(comparisonSuffix,'').trim()
  if (comparisonTopic && comparisonTopic !== query && !seeds.some(hit=>hit.quality>=3 || hit.exact)) {
    seeds = index.search(comparisonTopic,new Set(candidates))
  }
  if (options?.graph !== false) {
    expandRelations(candidates,seeds,hits,confirmed,query,lexical.analysis?.intent ?? plan?.intent,options?.graph_hops ?? 2,options?.historicalGraph)
  }
  if(plan?.understanding?.locked){
    for(const [page,hit] of hits)if(!hit.reason)hits.delete(page)
  }
  if(enhanced)for(const hit of hits.values())rankKnowledge(hit,plan,options,recent)
  const boundary=(a,b)=>Number(Boolean(b.exact))-Number(Boolean(a.exact)) ||
    (recent && options?.explicitRecent!==false?String(b.page.confirmed_timestamp??b.page.confirmed_at).localeCompare(String(a.page.confirmed_timestamp??a.page.confirmed_at)):0)
  const priority = (a,b)=>enhanced ? boundary(a,b) :
    recallTier(a, method) - recallTier(b, method) ||
    Number(Boolean(b.exact)) - Number(Boolean(a.exact)) ||
    (recent ? Number(Boolean(b.reason)) - Number(Boolean(a.reason)) ||
      (b.page.confirmed_timestamp ?? b.page.confirmed_at)
        .localeCompare(a.page.confirmed_timestamp ?? a.page.confirmed_at) : 0) ||
    (b.quality ?? 0) - (a.quality ?? 0)
  const ranked = [...hits.values()].sort((a,b)=>priority(a,b) ||
    (Number.isFinite(a.order_score) && Number.isFinite(b.order_score) ? b.order_score-a.order_score : 0) || scoreOf(b) - scoreOf(a) || a.page.path.localeCompare(b.page.path))
  const unverified = version && query && !ranked.some(hit => hit.page.versions.includes(version))
    ? index.search(query, new Set(allPages.filter(page => !personalReference(page) && !page.superseded_by && !page.versions.length)))
    : []
  return {
    ...(lexical.analysis ? { analysis:lexical.analysis, retry_paths:lexical.retry_paths, retry_existing_paths:lexical.retry_existing_paths } : {}),
    ...(options?.scoreCandidate ? { baseline:ranked.map(hit=>hit.page) } : {}),
    hits: (options?.scoreCandidate ? sortScoredRecall(ranked,enhanced?(a,b)=>boundary(a,b)||b.scoring.final-a.scoring.final:priority,hit=>options.scoreCandidate(hit.page,
      Number.isFinite(hit.order_score) ? hit.order_score : scoreOf(hit))) : ranked).map(hit => {
      const { page, reason, relation } = hit
      const matchedDate = recent ? '最近收录：' + page.confirmed_at : undefined
      const matchedVersion = version && page.versions.includes(version) ? '适用版本：' + version : undefined
      const linked = relation ? '关系关联：' + relation.from + '（' + relation.hop + ' 跳） · ' + relation.types.map(graphEdgeLabel).join(' → ') : undefined
      const validity = as_of && effectiveValidity(page)
      const effectiveDate = validity && ('业务时点：' + as_of + ' · 生效区间：' + validity.from +
        (validity.to ? ' 至 ' + validity.to + ' 前' : ' 起') + ' · 依据：' + validity.evidence)
      const time = [matchedVersion, matchedDate, effectiveDate].filter(Boolean).join(' · ')
      const signals = { lexical:reason, time, graph:linked }
      return { page, quality:hit.quality, ...(enhanced?{ranking:hit.ranking}:{}), score:enhanced?hit.order_score:scoreOf(hit), ...(hit.scoring ? {scoring:hit.scoring} : {}), reason:Object.values(signals).filter(Boolean).join(' · '), signals, graph_path:relation?.path, graph_edges:relation?.types, graph_titles:relation?.titles }
    }),
    unverified: unverified.sort((a, b) => (rank[a.page.level] ?? 0) - (rank[b.page.level] ?? 0))
  }
}

function scoreOf(hit) {
  return Math.min(1, hit.score + (hit.relation?.score ?? 0))
}
