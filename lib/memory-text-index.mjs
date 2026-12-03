import tokens from '../memory/tokenize.cjs'

export function indexMemoryText(db,rowid,title,body,record) {
  const words = value=>tokens.tokenize(value).join(' ')
  db.prepare('INSERT OR REPLACE INTO memory_terms (rowid,title,aliases,body) VALUES (?,?,?,?)')
    .run(rowid,words(title),words([record?.concept_key,record?.scope].filter(Boolean).join(' ')),words(body))
}

export function textCandidates(db,queries, workspace) {
  const words = new Set(queries.flatMap(query=>tokens.tokenize(query)))
  if (!words.size) return new Set()
  const expression = [...words].slice(0,256).map(word=>'"'+word.replaceAll('"','""')+'"').join(' OR ')
  if (words.size > 256) return null
  const request = workspace ? ' AND (m.workspace_id = ? OR m.workspace_id IS NULL)' : ''
  return new Set(db.prepare('SELECT m.entry_id AS id FROM memory_terms JOIN memory_entries m ON m.rowid=memory_terms.rowid WHERE memory_terms MATCH ?'+request)
    .all(...(workspace ? [expression,workspace] : [expression])).map(row=>row.id))
}
