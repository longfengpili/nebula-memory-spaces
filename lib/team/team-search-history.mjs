import { randomUUID } from 'node:crypto'
import { deflateRawSync,inflateRawSync } from 'node:zlib'
import { allowsTeamAccess } from './team-access.mjs'

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS team_search_history (
    id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, at TEXT NOT NULL, query TEXT NOT NULL,
    scope_json TEXT NOT NULL, required_json TEXT NOT NULL, hit_count INTEGER NOT NULL, result BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS team_search_grant ON team_search_history(grant_id,at DESC)`)
}

export function storeTeamSearch(db,principal,query,result) {
  setup(db)
  const required=[]
  for(const grant of principal.grants){
    const {layer,workspace_id,project_id}=grant
    for(const permission of grant.permissions) {
      if(['read_memory','read_profile'].includes(permission)) required.push({layer,workspace_id,project_id,permission})
    }
  }
  const id=randomUUID()
  db.prepare('INSERT INTO team_search_history VALUES(?,?,?,?,?,?,?,?)').run(
    id,principal.id,new Date().toISOString(),query,JSON.stringify(result.scope),JSON.stringify(required),
    result.hits.length,deflateRawSync(Buffer.from(JSON.stringify(result))))
  db.prepare('DELETE FROM team_search_history WHERE grant_id=? AND rowid NOT IN (SELECT rowid FROM team_search_history WHERE grant_id=? ORDER BY rowid DESC LIMIT 100)').run(principal.id,principal.id)
  return id
}

export function readTeamSearch(db,principal,id){
  setup(db)
  const visible=row=>JSON.parse(row.required_json).every(r=>allowsTeamAccess(principal,r.permission,r))
  const summary=row=>({id:row.id,query:row.query,at:row.at,scope:JSON.parse(row.scope_json),hit_count:row.hit_count})
  if(id){
    const row=db.prepare('SELECT * FROM team_search_history WHERE grant_id=? AND id=?').get(principal.id,id)
    if(!row || !visible(row)) throw Object.assign(new Error('找不到检索记录'),{status:404})
    return {...summary(row),result:JSON.parse(inflateRawSync(row.result).toString('utf8'))}
  }
  const rows=db.prepare('SELECT id,query,at,scope_json,required_json,hit_count FROM team_search_history WHERE grant_id=? ORDER BY rowid DESC LIMIT 100').all(principal.id)
  return {items:rows.filter(visible).map(summary)}
}
