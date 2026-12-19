import {isDeepStrictEqual} from 'node:util'

export const relationHistorySchema = `
  CREATE TABLE IF NOT EXISTS memory_relation_events (
    sequence INTEGER PRIMARY KEY,
    pair TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('confirm','change','revoke')),
    recorded_at TEXT NOT NULL,
    edge TEXT NOT NULL CHECK(json_valid(edge))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memory_relation_events_pair ON memory_relation_events(pair,recorded_at DESC,sequence DESC);
`

const keyOf=edge=>JSON.stringify([edge.from,edge.to].sort())
const trusted=edge=>edge && !edge.automatic && typeof edge.from==='string' && typeof edge.to==='string' &&
  edge.from!==edge.to && typeof edge.type==='string'

export function recordRelationChanges(db,before,after,at=new Date().toISOString()) {
  const map=edges=>new Map(edges.filter(trusted).map(edge=>[keyOf(edge),edge]))
  const prior=map(before), next=map(after)
  const write=db.prepare('INSERT INTO memory_relation_events(pair,from_id,to_id,action,recorded_at,edge) VALUES (?,?,?,?,?,?)')
  for (const [key,old] of prior) {
    const changed=next.get(key)
    if (!changed) write.run(key,old.from,old.to,'revoke',at,JSON.stringify(old))
    else if (!isDeepStrictEqual(old,changed)) write.run(key,changed.from,changed.to,'change',at,JSON.stringify(changed))
  }
  for (const [key,edge] of next) {
    if (!prior.has(key)) write.run(key,edge.from,edge.to,'confirm',at,JSON.stringify(edge))
  }
}

export function historicalRelationEdges(database,visible,knownAt) {
  if (!visible.size) return []
  const ids=JSON.stringify([...visible])
  return database.db.prepare(`WITH visible AS (SELECT value AS id FROM json_each(?)),
    editions AS (
      SELECT from_id,to_id,action,edge,row_number() OVER(PARTITION BY pair ORDER BY julianday(recorded_at) DESC,sequence DESC) AS rank
      FROM memory_relation_events WHERE julianday(recorded_at)<=julianday(?)
      AND from_id IN (SELECT id FROM visible) AND to_id IN (SELECT id FROM visible))
    SELECT from_id,to_id,json_extract(edge,'$.type') AS type FROM editions WHERE rank=1 AND action<>'revoke'`).all(ids,knownAt)
    .map(row=>[row.from_id,row.to_id,row.type])
}
