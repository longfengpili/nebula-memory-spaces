import { appendNavigation } from '../recall/navigation-history.mjs'
import {appendInputReport} from '../decisions/input-report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { deflateRawSync,inflateRawSync } from 'node:zlib'
import { allowsTeamAccess } from './team-access.mjs'
import { canReadTeamSearchHit,teamRows } from './team-catalog.mjs'
import {memoryReference} from '../reviews/memory-revision-history.mjs'
import {usageTrace} from '../decisions/context.mjs'

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS team_search_history (
    id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, at TEXT NOT NULL, query TEXT NOT NULL,
    scope_json TEXT NOT NULL, required_json TEXT NOT NULL, hit_count INTEGER NOT NULL, result BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS team_search_grant ON team_search_history(grant_id,at DESC)`)
}

// 仅用于比对导航所属任务，不向历史详情暴露任务编号。
function navigationTask(taskId) {
  if (taskId===undefined) return null
  if (typeof taskId!=='string' || !taskId) return undefined
  return createHash('sha256').update(taskId).digest('hex')
}

export function storeTeamSearch(db,principal,query,result,{task_id,citations}={}) {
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
  // Keep the linkage out of the public history snapshot. Never store citation text here.
  const task=principal.client_type==='data-agent' && result.scope?.context_id &&
    typeof task_id==='string' && /^[a-zA-Z0-9_-]{1,120}$/.test(task_id)
    ? {task_id,refs:(citations??[]).map(c=>c.id).filter(Boolean)} : undefined
  const id=randomUUID()
  db.prepare('INSERT INTO team_search_history VALUES(?,?,?,?,?,?,?,?)').run(
    id,principal.id,new Date().toISOString(),query,JSON.stringify(result.scope),JSON.stringify({grants:required,hits,task,navigation_task:navigationTask(task_id)}),
    result.hits.length,deflateRawSync(Buffer.from(JSON.stringify({...snapshot,next_context:undefined}))))
  db.prepare('DELETE FROM team_search_history WHERE grant_id=? AND rowid NOT IN (SELECT rowid FROM team_search_history WHERE grant_id=? ORDER BY rowid DESC LIMIT 100)').run(principal.id,principal.id)
  return id
}

function ownsContext(service,principal,scope){
  const binding=service.native.metadata(scope.workspace_id).team_contexts?.[scope.context_id]
  return binding && binding.grant_id===(principal.owner_binding_id??principal.id) && binding.project_id===scope.project_id
}

function teamTrace(service,principal,scope,result,task){
  const trace=usageTrace(result)
  if(!task || principal.client_type!=='data-agent')return trace
  const {workspace_id,project_id,context_id}=scope
  if(!ownsContext(service,principal,scope))return trace
  const key='recall-accepted-receipt:'+JSON.stringify([workspace_id,project_id,context_id,task.task_id])
  const accepted=service.database.readRecord('settings','',key)?.ids
  if(!accepted)return trace
  const hits=new Set(result.hits.map(h=>h.id))
  const cited=new Set(task.refs)
  const matches=new Set()
  for(const row of teamRows(service,principal,scope,['memory'],true)){
    const ref=row.record_id?memoryReference(row):row.id
    if((hits.has(row.id)||cited.has(ref))&&accepted.includes(ref))matches.add(ref)
  }
  // Report only the intersection, never other sources from the delivery.
  return {...trace,task_match_count:matches.size}
}

export function readTeamSearch(service,principal,id,{trace=false}={}){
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
      if(trace)access.result.usage_trace=teamTrace(service,principal,access.scope,access.result,JSON.parse(row.required_json).task)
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

export function recordTeamNavigation(service,principal,id,action,count,{scope,task_id}={}) {
  if (!id || !scope) return false
  const {database}=service
  return database.transaction(()=>{
    const db=database.db
    // 与历史列表、淘汰顺序一致。同一授权签发新编号后，旧编号仅供回看。
    const latest=db.prepare(`SELECT id,required_json FROM team_search_history
      WHERE grant_id=? ORDER BY rowid DESC LIMIT 1`).get(principal.id)
    if (latest?.id!==id) return false
    const task=JSON.parse(latest.required_json).navigation_task
    if (task===undefined || task!==navigationTask(task_id)) return false
    const {scope:stored,result}=readTeamSearch(service,principal,id)
    if (['layer','workspace_id','project_id','context_id'].some(key=>stored[key]!==scope[key])) return false
    if (stored.context_id && principal.client_type==='data-agent' && !ownsContext(service,principal,stored)) return false
    appendNavigation(result,action,count)
    db.prepare('UPDATE team_search_history SET result=? WHERE id=? AND grant_id=?')
      .run(deflateRawSync(Buffer.from(JSON.stringify(result))),id,principal.id)
    return true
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
    if(scope.context_id && principal.client_type==='data-agent' && !ownsContext(service,principal,scope))
      throw Object.assign(new Error('目录绑定已变化'),{status:403})
    const receipt=appendInputReport(result,{navigation_ref:id,...fields})
    const saved=service.database.db.prepare('UPDATE team_search_history SET result=? WHERE id=? AND grant_id=?')
      .run(deflateRawSync(Buffer.from(JSON.stringify(result))),id,principal.id)
    if(saved.changes!==1)throw Error('检索记录不可用')
    return {...receipt,scope}
  })
}
