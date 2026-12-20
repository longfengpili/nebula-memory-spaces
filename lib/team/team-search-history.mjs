import { randomUUID } from 'node:crypto'
import { deflateRawSync,inflateRawSync } from 'node:zlib'
import { allowsTeamAccess } from './team-access.mjs'
import { canReadTeamSearchHit } from './team-catalog.mjs'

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
  const hits=result.hits.map(({id,type,layer,workspace_id,project_id,context_id})=>({id,type,layer,workspace_id,project_id,context_id}))
  const id=randomUUID()
  db.prepare('INSERT INTO team_search_history VALUES(?,?,?,?,?,?,?,?)').run(
    id,principal.id,new Date().toISOString(),query,JSON.stringify(result.scope),JSON.stringify({grants:required,hits}),
    result.hits.length,deflateRawSync(Buffer.from(JSON.stringify({...result,next_context:undefined}))))
  db.prepare('DELETE FROM team_search_history WHERE grant_id=? AND rowid NOT IN (SELECT rowid FROM team_search_history WHERE grant_id=? ORDER BY rowid DESC LIMIT 100)').run(principal.id,principal.id)
  return id
}

export function readTeamSearch(service,principal,id){
  const {database}=service,{db}=database
  setup(db)
  const unpack=row=>JSON.parse(inflateRawSync(row.result).toString('utf8'))
  const authorized=(row,detail=false)=>{
    try {
      const stored=JSON.parse(row.required_json),legacy=Array.isArray(stored)
      const grants=legacy ? stored : stored.grants
      if (!grants.every(grant=>allowsTeamAccess(principal,grant.permission,grant))) return
      const result=detail || legacy ? unpack(row) : undefined
      const hits=result ? result.hits : stored.hits
      const scope=JSON.parse(row.scope_json)
      if (hits.length===row.hit_count && hits.every(hit=>canReadTeamSearchHit(service,principal,scope,hit))) return {scope,result}
    } catch { /* 损坏或失效的记录不提供回读。 */ }
  }
  const summary=(row,scope)=>({id:row.id,query:row.query,at:row.at,scope,hit_count:row.hit_count})
  return database.transaction(()=>{
    if(id){
      const row=db.prepare('SELECT * FROM team_search_history WHERE grant_id=? AND id=?').get(principal.id,id)
      const access=row && authorized(row,true)
      if(!access) throw Object.assign(new Error('找不到检索记录'),{status:404})
      return {...summary(row,access.scope),result:access.result}
    }
    const rows=db.prepare(`SELECT id,query,at,scope_json,required_json,hit_count,
      CASE WHEN json_type(required_json)='array' THEN result END AS result
      FROM team_search_history WHERE grant_id=? ORDER BY rowid DESC LIMIT 100`).all(principal.id)
    return {items:rows.flatMap(row=>{
      const access=authorized(row)
      return access ? [summary(row,access.scope)] : []
    })}
  },{readOnly:true})
}
