import {appendInputReport} from '../decisions/input-report.mjs'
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
  const {wiki_index,...snapshot}=result
  if (wiki_index && !wiki_index.unavailable) snapshot.navigation=[{action:wiki_index.unchanged?'reuse':'index',
    count:wiki_index.topics?.length ?? 0,at:new Date().toISOString()}]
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
    result.hits.length,deflateRawSync(Buffer.from(JSON.stringify({...snapshot,next_context:undefined}))))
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

export function recordTeamNavigation(service,principal,id,action,count) {
  if (!id) return
  const {database}=service
  database.transaction(()=>{
    const db=database.db
    const row=db.prepare('SELECT result FROM team_search_history WHERE id=? AND grant_id=?').get(id,principal.id)
    if (!row) return
    const result=JSON.parse(inflateRawSync(row.result).toString('utf8'))
    result.navigation=[...(result.navigation ?? []).slice(-49),{action,count,at:new Date().toISOString()}]
    db.prepare('UPDATE team_search_history SET result=? WHERE id=? AND grant_id=?')
      .run(deflateRawSync(Buffer.from(JSON.stringify(result))),id,principal.id)
  })
}

export function reportTeamInput(service,principal,input){
  return service.database.transaction(()=>{
    const {navigation_ref:id,layer,workspace_id,project_id,context_id,...fields}=input
    if(typeof id!=='string'||!id)throw Error('缺少团队检索编号')
    const {scope,result}=readTeamSearch(service,principal,id)
    for(const [key,value] of Object.entries({layer,workspace_id,project_id,context_id})){
      if(value!==undefined && scope[key]!==value)throw Error('检索范围不一致')
    }
    const receipt=appendInputReport(result,{navigation_ref:id,...fields})
    const saved=service.database.db.prepare('UPDATE team_search_history SET result=? WHERE id=? AND grant_id=?')
      .run(deflateRawSync(Buffer.from(JSON.stringify(result))),id,principal.id)
    if(saved.changes!==1)throw Error('检索记录不可用')
    return receipt
  })
}
