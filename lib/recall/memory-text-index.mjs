import tokens from '../../memory/tokenize.cjs'

export function indexMemoryText(db,rowid,title,body,record) {
  const words = value=>tokens.tokenize(value).join(' ')
  db.prepare('INSERT OR REPLACE INTO memory_terms (rowid,title,aliases,body) VALUES (?,?,?,?)')
    .run(rowid,words(title),words([record?.concept_key,record?.scope].filter(Boolean).join(' ')),words(body))
}

export function textCandidates(db,queries, workspace, { visible, publishedOnly = false } = {}) {
  if (visible?.size === 0) return new Set()
  const words = new Set(queries.flatMap(query=>tokens.tokenize(query)))
  if (!words.size) return new Set()
  const expression = [...words].slice(0,256).map(word=>'"'+word.replaceAll('"','""')+'"').join(' OR ')
  if (words.size > 256) return null
  const filters = ['memory_terms MATCH ?']
  const parameters = [expression]
  if (workspace) {
    filters.push('(m.workspace_id = ? OR m.workspace_id IS NULL)')
    parameters.push(workspace)
  }
  if (visible) {
    filters.push('m.entry_id IN (SELECT value FROM json_each(?))')
    parameters.push(JSON.stringify([...visible]))
  }
  if (publishedOnly) filters.push("m.status = 'published'")
  return new Set(db.prepare('SELECT m.entry_id AS id FROM memory_terms JOIN memory_entries m ON m.rowid=memory_terms.rowid WHERE '+filters.join(' AND '))
    .all(...parameters).map(row=>row.id))
}
