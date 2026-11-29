import { rank, selected } from './memory-scopes.mjs'
import { understandQuery, withoutSourceRefs, weakQueryVariant } from './retrieval-query.mjs'

const versionToken = /(?<![a-z0-9_.-])(?:v\d+(?:\.\d+)*|\d+\.\d+\.\d+(?:\.\d+)*)(?![a-z0-9_.-])/gi
const recentPhrase = /(?:最近|最新|近期)收录(?:的)?/g
const hasTerms = value => /[\p{L}\p{N}]/u.test(value)
export const personalReference = page => page.level === 'personal' || page.level === 'personal_knowledge'

export function recallTier({ page, exact, quality }, method) {
  if (personalReference(page)) return method && (exact || quality >= 3) ? -1 : rank.personal
  return rank[page.level] ?? rank.project
}

export function projectRecallIntent(input) {
  let query = input.query
  const versions = [...new Set(withoutSourceRefs(query).match(versionToken) ?? [])]
  const version = input.version?.trim() || (versions.length === 1 ? versions[0] : '')
  if (version && versions.length === 1 && versions[0] === version) query = query.replace(versionToken, ' ')
  const recent = selected(input.recent) || /(?:最近|最新|近期)收录/.test(query)
  if (recent) query = query.replace(recentPhrase, ' ')
  query = query.trim()
  return { version, recent, query: hasTerms(query) ? query : '' }
}

function relations(pages, confirmed) {
  const byReference = new Map(pages.map(page => [page.path, page]))
  const edges = new Map()
  const projectConcepts = new Map()
  const connect = (left, right) => {
    if (!right || right === left) return
    for (const [from, to] of [[left, right], [right, left]]) {
      const neighbours = edges.get(from) ?? new Set()
      neighbours.add(to)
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
  for (const page of pages) {
    for (const source of page.source_ids ?? []) connect(page, byReference.get(source))
    if (page.level === 'linked_scene') {
      // 只有已获准开放的场景条目参与，同概念才连接当前项目的口径。
      for (const project of projectConcepts.get(page.concept_key) ?? []) connect(page, project)
    }
  }
  for (const [from, to] of confirmed) {
    const page = byReference.get(from)
    if (page) connect(page, byReference.get(to))
  }
  return edges
}

function expandRelations(candidates, lexicalHits, hits, confirmed) {
  if (!lexicalHits.length) return
  const edges = relations(candidates, confirmed)
  // 仅从相关性靠前的词法命中出发。扩散结果不再成为新的召回种子。
  for (const seed of lexicalHits.filter(hit => hit.quality >= 3 || hit.exact).slice(0, 5)) {
    let frontier = [[seed.page]]
    const visited = new Set([seed.page])
    for (let hop = 1; hop <= 2 && frontier.length; hop++) {
      const next = []
      for (const path of frontier) {
        const page = path.at(-1)
        for (const neighbour of edges.get(page) ?? []) {
          if (visited.has(neighbour)) continue
          visited.add(neighbour)
          const nextPath = [...path, neighbour]
          next.push(nextPath)
          const hit = hits.get(neighbour) ?? { page:neighbour, score:0 }
          const related = Math.max(seed.score, seed.exact ? 1 : 0) * (0.3 ** hop)
          if (!hit.relation || related > hit.relation.score) {
            hit.relation = { score:related, hop, from:seed.page.title, path:nextPath.map(item => item.path) }
            hits.set(neighbour, hit)
          }
        }
      }
      frontier = next
    }
  }
}

export function searchLexical(index, plan, eligible, options, retryEligible=eligible) {
  const hits = index.search(plan,eligible,options)
  const variant = options?.weakRetry && !hits.some(hit=>hit.exact || hit.quality>=3) ? weakQueryVariant(plan) : undefined
  if (!variant) return { hits }
  const retried = index.search({ ...plan,intent:variant.intent,variants:[variant],required:variant.required },retryEligible,options)
    .filter(hit=>hit.quality>=3)
  const merged = new Map(hits.map(hit=>[hit.page,hit]))
  for (const hit of retried) merged.set(hit.page,hit)
  return { hits:[...merged.values()], analysis:{ weak_retry:{ query:variant.text, reason:variant.rewrite,
    returned:retried.length }, ...(retried.length ? { intent:variant.intent } : {}) } }
}

export function recallProject(index, candidates, allPages, intent, confirmed = [], lexicalCandidates = candidates, options) {
  const { version, recent, query } = intent
  const plan = query ? understandQuery(query) : undefined
  const lexical = plan ? searchLexical(index,plan,new Set(lexicalCandidates),options,new Set(candidates)) : { hits:[] }
  const method = (lexical.analysis?.intent ?? plan?.intent) === 'method'
  const lexicalHits = lexical.hits
  const hits = new Map(lexicalHits.map(hit => [hit.page, { ...hit }]))
  if (!query && (version || recent)) {
    for (const page of candidates) {
      if (version && personalReference(page)) continue
      hits.set(page, { page, score:0 })
    }
  }
  const seeds = options?.bm25f || lexical.analysis ? [...lexicalHits].sort((a,b)=>b.quality-a.quality || b.score-a.score ||
    a.page.path.localeCompare(b.page.path)) : lexicalHits
  expandRelations(candidates, seeds, hits, confirmed)
  const ranked = [...hits.values()].sort((a, b) =>
    recallTier(a, method) - recallTier(b, method) ||
    Number(Boolean(b.exact)) - Number(Boolean(a.exact)) ||
    (recent ? Number(Boolean(b.reason)) - Number(Boolean(a.reason)) ||
      (b.page.confirmed_timestamp ?? b.page.confirmed_at)
        .localeCompare(a.page.confirmed_timestamp ?? a.page.confirmed_at) : 0) ||
    (b.quality ?? 0) - (a.quality ?? 0) ||
    (Number.isFinite(a.order_score) && Number.isFinite(b.order_score) ? b.order_score-a.order_score : 0) || scoreOf(b) - scoreOf(a) || a.page.path.localeCompare(b.page.path))
  const unverified = version && query && !ranked.some(hit => hit.page.versions.includes(version))
    ? index.search(query, new Set(allPages.filter(page => !personalReference(page) && !page.superseded_by && !page.versions.length)))
    : []
  return {
    ...(lexical.analysis ? { analysis:lexical.analysis } : {}),
    hits: ranked.map(hit => {
      const { page, reason, relation } = hit
      const matchedDate = recent ? '最近收录：' + page.confirmed_at : undefined
      const matchedVersion = version && page.versions.includes(version) ? '适用版本：' + version : undefined
      const linked = relation ? '关系关联：' + relation.from + '（' + relation.hop + ' 跳）' : undefined
      const time = [matchedVersion, matchedDate].filter(Boolean).join(' · ')
      const signals = { lexical:reason, time, graph:linked }
      return { page, quality:hit.quality, score:scoreOf(hit), reason:Object.values(signals).filter(Boolean).join(' · '), signals, graph_path:relation?.path }
    }),
    unverified: unverified.sort((a, b) => (rank[a.page.level] ?? 0) - (rank[b.page.level] ?? 0))
  }
}

function scoreOf(hit) {
  return Math.min(1, hit.score + (hit.relation?.score ?? 0))
}
