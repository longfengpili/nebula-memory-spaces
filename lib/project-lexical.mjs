import tokens from '../memory/tokenize.cjs'
import { understandQuery } from './retrieval-query.mjs'

const { normalizeText, termFreq, cosine } = tokens
const fieldWeights = { title:4, keys:3, scope:1.2, body:1, files:1.5 }
const identifiers = /[a-z0-9]+(?:[._+#/-][a-z0-9]+)+/g
const common = new Set(['的','是','计算','怎么','统计','用户','数据','内容','结果','说明','使用','相关','方法','原始','下载'])
const compact = text => text.replace(/[\s的]/g, '')
const meaningful = token => token.length >= 2 && !common.has(token) && !/^\d+$/.test(token)
const phrase = (text, search) => {
  if (search.length < 2) return false
  if (/^[a-z0-9._+#/-]+$/i.test(search)) {
    const words = text.match(/[a-z0-9]+(?:[._+#/-][a-z0-9]+)*/g) ?? []
    return words.includes(search)
  }
  return compact(text).includes(compact(search))
}
const levelOfMatch = (title, keys, fields, text) => {
  if (compact(text) && compact(text) === compact(title)) return [6, '标题精确匹配']
  const key = keys.find(key => key && phrase(text, key))
  if (key) return [5, '概念标识或条目别名：' + key]
  if (phrase(title, text)) return [4, '标题词组匹配']
  if (phrase(fields.scope, text)) return [3, '适用范围词组匹配']
  if (phrase(fields.body, text)) return [3, '正文词组匹配']
  return [0, '']
}

function prepareDocument(page) {
  const { path, title, concept_key, scope, definition } = page
  const aliases = [...(page.aliases ?? [])], file_names = [...(page.file_names ?? [])]
  const keys = [concept_key, ...aliases].map(normalizeText).filter(Boolean)
  const fields = {
    title:normalizeText(title), keys:keys.join(' '), scope:normalizeText(scope),
    body:normalizeText(definition), files:normalizeText(file_names.join(' '))
  }
  const frequencies = Object.fromEntries(Object.entries(fields).map(([field,value])=>[field,termFreq(value)]))
  const lengths = Object.fromEntries(Object.entries(frequencies).map(([field,freq])=>[field,
    [...freq.values()].reduce((sum,count)=>sum+count,0)]))
  return { path,title,concept_key,scope,definition,aliases,file_names,keys,fields,frequencies,lengths,
    all:Object.values(fields).join(' ') }
}

const sameList = (a,b) => a.length === (b?.length ?? 0) && a.every((value,i)=>value === b[i])

function sameDocument(document, page) {
  return document.path === page.path && document.title === page.title && document.concept_key === page.concept_key &&
    document.scope === page.scope && document.definition === page.definition &&
    sameList(document.aliases,page.aliases) && sameList(document.file_names,page.file_names)
}

export function buildLexicalIndex(pages) {
  return bindCorpus(buildCorpus(pages.map(prepareDocument)),pages)
}

function bindCorpus(search, pages) {
  const ordered = pages.slice()
  return { search:(query,eligible,options)=>search(ordered,query,eligible,options) }
}

export class LexicalIndexCache {
  #corpora = new Map()
  #documents = new Map()
  #documentBytes = 0

  #prepare(page, rebuild) {
    const previous = this.#documents.get(page.path)
    if (previous) {
      this.#documents.delete(page.path)
      if (!rebuild && sameDocument(previous.document,page)) {
        this.#documents.set(page.path,previous)
        return previous.document
      }
      this.#documentBytes -= previous.bytes
    }
    const document = prepareDocument(page)
    // Limit retained inputs between corpus rebuilds, including an allowance for token maps.
    const bytes = 1024 + document.all.length * 6 + Object.values(document.frequencies)
      .reduce((total,terms)=>total + terms.size * 128,0)
    const budget = 8 * 1024 * 1024
    if (bytes > budget) return document
    while (this.#documentBytes + bytes > budget) {
      const oldest = this.#documents.keys().next().value
      this.#documentBytes -= this.#documents.get(oldest).bytes
      this.#documents.delete(oldest)
    }
    this.#documents.set(page.path,{document,bytes})
    this.#documentBytes += bytes
    return document
  }

  index(key, pages, rebuild = false) {
    let corpus = this.#corpora.get(key)
    if (rebuild || !corpus || corpus.documents.length !== pages.length ||
        !corpus.documents.every((document,i)=>sameDocument(document,pages[i]))) {
      const previous = !rebuild && corpus ? new Map(corpus.documents.map(document=>[document.path,document])) : undefined
      const documents = pages.map(page=>{
        const document = previous?.get(page.path)
        return document && sameDocument(document,page) ? document : this.#prepare(page,rebuild)
      })
      corpus = { documents, search:buildCorpus(documents) }
      if (this.#corpora.size >= 32 && !this.#corpora.has(key)) this.#corpora.delete(this.#corpora.keys().next().value)
      this.#corpora.set(key,corpus)
    }
    // Positional postings are reused, while results always refer to the current request's pages.
    return bindCorpus(corpus.search,pages)
  }
}

function buildCorpus(documents) {
  const postings = new Map()
  const records = documents.map((document,position) => {
    const { frequencies } = document
    const record = { position, document, vectors:undefined }
    const vocabulary = new Set(Object.values(frequencies).flatMap(freq => [...freq.keys()]))
    for (const token of vocabulary) {
      if (!postings.has(token)) postings.set(token, [])
      postings.get(token).push(record)
    }
    return record
  })
  const idf = token => Math.log1p((records.length - (postings.get(token)?.length ?? 0) + .5) /
    ((postings.get(token)?.length ?? 0) + .5))
  const vector = terms => new Map([...terms].map(([token, count]) => [token, (1 + Math.log(count)) * idf(token)]))
  let fieldAverages
  const bm25Score = (document, terms, files) => {
    fieldAverages ??= Object.fromEntries(Object.keys(fieldWeights).map(field=>[field,
      documents.reduce((sum,row)=>sum+row.lengths[field],0) / Math.max(1,records.length) || 1]))
    return terms.reduce((total,term)=>{
      const combined = Object.entries(fieldWeights).reduce((sum,[field,weight])=>{
        if (field === 'files' && !files) return sum
        const frequency = document.frequencies[field].get(term) ?? 0
        return sum + weight * frequency / (.4 + .6 * document.lengths[field] / fieldAverages[field])
      },0)
      return total + idf(term) * combined / (1.2 + combined)
    },0)
  }

  return (pages, query, eligible, { bm25f=false } = {}) => {
    const plan = understandQuery(query)
    if (plan.refs.length) {
      return pages.filter(page => eligible.has(page) && plan.refs.some(ref =>
        ref.id === page.source_id && (!ref.version || ref.version === page.version)))
        .sort((a, b) => Number(b.version?.slice(1)) - Number(a.version?.slice(1)) || a.path.localeCompare(b.path))
        .map(page => ({ page, exact:true, quality:7, score:1, reason:'来源精确匹配：' + page.source_id + '/' + page.version }))
    }
    const hits = new Map()
    for (const variant of plan.variants) {
      const text = variant.text
      if (!text) continue
      const terms = termFreq(text)
      const qv = vector(terms)
      const exactIdentifiers = text.match(identifiers) ?? []
      const identifierParts = new Set(exactIdentifiers.flatMap(id => id.split(/[._+#/-]/)))
      const useful = [...terms.keys()].filter(token => meaningful(token) && !identifierParts.has(token))
      if (!useful.length) continue
      const candidates = new Set()
      for (const token of terms.keys()) {
        for (const record of postings.get(token) ?? []) {
          if (eligible.has(pages[record.position])) candidates.add(record)
        }
      }
      for (const record of candidates) {
        const page = pages[record.position]
        const { fields, frequencies, all, keys } = record.document
        if ((exactIdentifiers.length && !exactIdentifiers.every(id =>
          Object.entries(frequencies).some(([field, freq]) => (field !== 'files' || plan.intent === 'source') && freq.has(id)))) ||
          !plan.required.every(group => group.some(word => all.includes(word))) ||
          (plan.preciseMetric && !plan.variants.some(option => phrase(all, option.text)))) continue
        const files = plan.intent === 'source'
        const matched = useful.filter(term => Object.entries(frequencies)
          .some(([field, freq]) => (field !== 'files' || files) && freq.has(term)))
        const coverage = matched.length / useful.length
        let [quality, reason] = levelOfMatch(fields.title, keys, fields, text)
        if (files && fields.files && matched.length && matched.every(term => frequencies.files.has(term))) {
          if (quality < 4) { quality = 4; reason = '原件文件名匹配：' + matched.slice(0, 4).join('、') }
        }
        if (!quality) {
          if (plan.preciseMetric) continue
          const minimum = useful.length >= 7 ? 3 : 2
          if (matched.length < minimum || coverage < .48) continue
          quality = 2
          const inTitle = matched.filter(term => frequencies.title.has(term))
          reason = (inTitle.length >= 2 ? '标题' : '正文或范围') + '多词匹配：' + matched.slice(0, 5).join('、')
        }
        const vectors = record.vectors ??= Object.fromEntries(Object.entries(frequencies).map(([field,freq])=>[field,vector(freq)]))
        const strength = .42 * cosine(vectors.title, qv) + .25 * cosine(vectors.keys, qv) +
          .07 * cosine(vectors.scope, qv) + .17 * cosine(vectors.body, qv) +
          (files ? .09 * cosine(vectors.files, qv) : 0)
        const score = Math.min(1, quality / 8 + .18 * coverage + .14 * strength - (variant.rewrite ? .03 : 0))
        const note = variant.substitutions?.map(({ from, to }) => from + ' → ' + to).join('、') || variant.rewrite
        const order_score = bm25f ? bm25Score(record.document,useful,files) : undefined
        const previous = hits.get(page)
        if (!previous || quality > previous.quality || (quality === previous.quality &&
          (order_score ?? score) > (previous.order_score ?? previous.score))) {
          hits.set(page, { page, quality, exact:quality >= 5, score, order_score,
            reason:reason + (note ? ' · ' + note : '') + (bm25f ? ' · BM25F' : '') })
        }
      }
    }
    const ranked = [...hits.values()].sort((a, b) => b.quality - a.quality || (b.order_score ?? b.score) - (a.order_score ?? a.score) || b.score - a.score ||
      a.page.path.localeCompare(b.page.path))
    return ranked.some(hit => hit.quality >= 5) ? ranked.filter(hit => hit.quality >= 3) : ranked
  }
}
