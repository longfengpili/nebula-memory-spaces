import tokens from '../memory/tokenize.cjs'

const { normalizeText, termFreq, cosine } = tokens

export function buildLexicalIndex(pages) {
  const postings = new Map()
  const records = pages.map(page => {
    const keys = [page.concept_key, ...page.aliases].map(normalizeText)
    const terms = termFreq([page.title, ...keys, page.scope, page.definition].join(' '))
    const record = { page, keys, terms }
    for (const token of terms.keys()) {
      if (!postings.has(token)) postings.set(token, [])
      postings.get(token).push(record)
    }
    return record
  })
  const weight = (token, count) => {
    const df = postings.get(token)?.length ?? 0
    return (1 + Math.log(count)) * Math.log1p((records.length - df + 0.5) / (df + 0.5))
  }
  const vector = terms => new Map([...terms].map(([token, count]) => [token, weight(token, count)]))
  for (const entry of records) entry.vector = vector(entry.terms)

  return { search(query, eligible) {
    const q = normalizeText(query)
    const terms = termFreq(q)
    const queryVector = vector(terms)
    const queryTokens = new Set(q.match(/[a-z0-9]+(?:[._+#\-/][a-z0-9]+)*/g) ?? [])
    const matches = new Set([...terms.keys()].flatMap(token => postings.get(token) ?? []))
    return [...matches].filter(entry => eligible.has(entry.page)).map(entry => {
      const exact = entry.keys.find(key => key && (q === key ||
        (/^[a-z0-9_.-]+$/i.test(key) ? queryTokens.has(key) : q.includes(key))))
      return {
        page: entry.page,
        exact: Boolean(exact),
        score: cosine(entry.vector, queryVector),
        reason: exact ? '字段或别名：' + exact : '正文词法匹配'
      }
    }).filter(hit => hit.exact || hit.score > 0)
      .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score ||
        a.page.path.localeCompare(b.page.path))
  } }
}
