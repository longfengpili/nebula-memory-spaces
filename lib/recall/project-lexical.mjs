import tokens from '../../memory/tokenize.cjs'
import { understandQuery } from './retrieval-query.mjs'

const { normalizeText, termFreq } = tokens
const documentBudget = 8 * 1024 * 1024
const defaultCorpusBudget = 384 * 1024 * 1024
const fieldWeights = { title:4, keys:3, scope:1.2, body:1, files:1.5 }
const weightedFields = Object.entries(fieldWeights)
// 同一文档可能匹配多个改写，按固定字段查词，避免为每个词分配字段数组。
const hasTerm = (freq,term,files) => freq.title.has(term) || freq.keys.has(term) ||
  freq.scope.has(term) || freq.body.has(term) || (files && freq.files.has(term))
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
  const lengths = {}
  let terms = 0
  for (const [field,frequency] of Object.entries(frequencies)) {
    let length = 0
    for (const count of frequency.values()) length += count
    lengths[field] = length
    terms += frequency.size
  }
  const all = Object.values(fields).join(' ')
  const originalChars = (title?.length ?? 0) + (concept_key?.length ?? 0) + (scope?.length ?? 0) +
    (definition?.length ?? 0) + [...aliases,...file_names].reduce((total,value)=>total + (value?.length ?? 0),0)
  // Conservative accounting for original and normalized strings, term maps and index postings.
  const bytes = 1024 + originalChars * 2 + all.length * 4 + terms * 128
  return { path,title,concept_key,scope,definition,aliases,file_names,keys,fields,frequencies,lengths,
    all, bytes, indexBytes:256 + terms * 32 }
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
  #corpusBytes = 0
  #corpusBudget

  constructor({ corpusBytes = defaultCorpusBudget } = {}) {
    this.#corpusBudget = corpusBytes
  }

  usage() {
    return { corpora:this.#corpora.size, corpusBytes:this.#corpusBytes, documentBytes:this.#documentBytes }
  }

  #dropCorpus(key) {
    const corpus = this.#corpora.get(key)
    if (!corpus) return
    this.#corpora.delete(key)
    this.#corpusBytes -= corpus.bytes
  }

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
    const { bytes } = document
    if (bytes > documentBudget) return document
    while (this.#documentBytes + bytes > documentBudget) {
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
    if (!rebuild && corpus && corpus.documents.length === pages.length &&
        corpus.documents.every((document,i)=>sameDocument(document,pages[i]))) {
      this.#corpora.delete(key)
      this.#corpora.set(key,corpus)
      // Positional postings are reused, while results always refer to the current request's pages.
      return bindCorpus(corpus.search,pages)
    }
    const previous = !rebuild && corpus ? new Map(corpus.documents.map(document=>[document.path,document])) : undefined
    this.#dropCorpus(key)
    corpus = undefined
    const documents = pages.map(page=>{
      const document = previous?.get(page.path)
      return document && sameDocument(document,page) ? document : this.#prepare(page,rebuild)
    })
    const bytes = documents.reduce((total,document)=>total + document.bytes + document.indexBytes,0)
    if (bytes <= this.#corpusBudget) {
      while (this.#corpora.size >= 32 || this.#corpusBytes + bytes > this.#corpusBudget) {
        this.#dropCorpus(this.#corpora.keys().next().value)
      }
      corpus = { documents, bytes, search:buildCorpus(documents) }
      this.#corpora.set(key,corpus)
      this.#corpusBytes += bytes
      return bindCorpus(corpus.search,pages)
    }
    return bindCorpus(buildCorpus(documents),pages)
  }
}

function buildCorpus(documents) {
  const postings = new Map()
  const records = documents.map((document,position) => {
    const { frequencies } = document
    const record = { position, document, vectors:undefined }
    for (const frequency of Object.values(frequencies)) {
      for (const token of frequency.keys()) {
        const matches = postings.get(token)
        if (!matches) postings.set(token,[record])
        else if (matches[matches.length-1] !== record) matches.push(record)
      }
    }
    return record
  })
  const idf = token => Math.log1p((records.length - (postings.get(token)?.length ?? 0) + .5) /
    ((postings.get(token)?.length ?? 0) + .5))
  const weight = (token,count)=>(1 + Math.log(count)) * idf(token)
  const queryVector = terms => {
    let squared = 0
    const weights = new Map()
    for (const [token,count] of terms) {
      const value = weight(token,count)
      weights.set(token,value)
      squared += value * value
    }
    return { weights, norm:Math.sqrt(squared) }
  }
  const documentVector = terms => {
    let squared = 0, index = 0
    const weights = new Float64Array(terms.size)
    for (const [token,count] of terms) {
      const value = weight(token,count)
      weights[index++] = value
      squared += value * value
    }
    return { weights, norm:Math.sqrt(squared) }
  }
  const similarity = (record,field,query) => {
    const terms = record.document.frequencies[field]
    if (!terms.size || !query.norm) return 0
    record.vectors ??= {}
    const { weights, norm } = record.vectors[field] ??= documentVector(terms)
    let dot = 0, index = 0
    for (const token of terms.keys()) {
      const queryWeight = query.weights.get(token)
      if (queryWeight) dot += weights[index] * queryWeight
      index++
    }
    return dot / (norm * query.norm + 1e-12)
  }
  let fieldAverages
  const bm25Score = (document, terms, files) => {
    fieldAverages ??= Object.fromEntries(Object.keys(fieldWeights).map(field=>[field,
      documents.reduce((sum,row)=>sum+row.lengths[field],0) / Math.max(1,records.length) || 1]))
    return terms.reduce((total,term)=>{
      const combined = weightedFields.reduce((sum,[field,weight])=>{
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
      const qv = queryVector(terms)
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
        const files = plan.intent === 'source'
        if ((exactIdentifiers.length && !exactIdentifiers.every(id => hasTerm(frequencies,id,files))) ||
          !plan.required.every(group => group.some(word => all.includes(word))) ||
          (plan.preciseMetric && !plan.variants.some(option => phrase(all, option.text)))) continue
        const matched = useful.filter(term => hasTerm(frequencies,term,files))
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
        const strength = .42 * similarity(record,'title',qv) + .25 * similarity(record,'keys',qv) +
          .07 * similarity(record,'scope',qv) + .17 * similarity(record,'body',qv) +
          (files ? .09 * similarity(record,'files',qv) : 0)
        const score = Math.min(1, quality / 8 + .18 * coverage + .14 * strength - (variant.related ? .07 : variant.rewrite ? .03 : 0))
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
