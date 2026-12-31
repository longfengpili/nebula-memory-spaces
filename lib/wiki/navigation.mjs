import {registerRequirement,issueProof,issueClaimProofs} from './verification-ledger.mjs'
import {governDefinitions} from '../relations/definition-governance.mjs'
import {verificationAdvice} from './verification.mjs'
import {evaluateFallback} from './fallback.mjs'
import {createHash} from 'node:crypto'
import {directoryEnabled,directorySettings,directoryState,directoryScopeOf} from './project-directory.mjs'
import {projectWiki} from './directory-wiki.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const enabled = value => value===true || value==='true'
const short = value => Array.from(value ?? '').slice(0,60).join('')
function offsetOf(input) {
  if (!/^\d{1,8}$/.test(input.offset ?? 0)) throw Error('目录分页无效')
  return Number(input.offset ?? 0)
}

// 从已经授权的当前来源重建分组，整组证据不齐时不展示聚合摘要。
export function navigationPage(states,visible,input,policy={}) {
  const size=policy.page_size ?? 20
  const offset=offsetOf(input)
  const branches=[]
  for (const state of states) {
    const scope=directoryScopeOf(state.scope)
    const entries=state.entries.filter(row=>visible.has(row.id) &&
      (!input.context_id || !row.source_context_id || row.source_context_id===input.context_id))
    for (const branch of projectWiki(state.wiki,entries,state.topic_redirects)) {
      const {title,children,entries:rows}=branch
      const topic_id=digest([scope.workspace_id,scope.project_id,title])
      const summary=short(branch.overview[0]?.summary || rows[0]?.summary)
      const item={topic_id,scope,title,summary,subtopic_count:children.length,source_count:rows.length}
      const sources=rows.map(({id,title,summary,version})=>({id,title,summary:short(summary),version,
        memory_id:id.startsWith('source-archive:') ? id : 'business:'+JSON.stringify([scope.workspace_id ?? 'personal',id])}))
      const groups=children.map(child=>({title:child.title,ids:child.entries.map(row=>row.id)}))
      branches.push({item,sources,groups})
    }
  }
  const revision=digest([input.context_id,size,policy.budget ?? 3000,branches])
  if (input.view==='tree') {
    const entries=new Map()
    const wiki=branches.map(({item,sources,groups})=>{
      const covered=new Set(groups.flatMap(g=>g.ids))
      for (const row of sources) entries.set(row.memory_id,{...row,id:row.memory_id,scope:item.scope})
      const ids=list=>list.map(row=>row.memory_id)
      return {...item,children:groups.map(g=>({title:g.title,sources:ids(sources.filter(r=>g.ids.includes(r.id)))})),
        direct:ids(sources.filter(r=>!covered.has(r.id)))}
    })
    return {revision,wiki,entries:[...entries.values()]}
  }
  if (input.topic_id) {
    if (input.wiki_revision && input.wiki_revision!==revision) throw Error('目录已变化，请刷新')
    const branch=branches.find(b=>b.item.topic_id===input.topic_id)
    if (!branch) throw Error('找不到可见主题')
    const sources=branch.sources.slice(offset,offset+size)
    const children=branch.groups.map(({title,ids})=>({title,sources:sources.filter(x=>ids.includes(x.id)).map(x=>x.id)}))
      .filter(child=>child.sources.length)
    return {revision,...branch.item,children,sources,next_offset:offset+size<branch.sources.length ? offset+size : null}
  }
  if (!offset && input.wiki_revision===revision) return {revision,unchanged:true}
  const topics=[]
  let bytes=0
  for (const {item} of branches.slice(offset)) {
    const cost=Buffer.byteLength(JSON.stringify(item))
    if (topics.length && bytes+cost>(policy.budget ?? 3000)*2) break
    topics.push(item)
    bytes+=cost
  }
  const next=offset+topics.length
  return {revision,topics,total:branches.length,next_offset:next<branches.length ? next : null}
}

export function wikiNavigation(service,input,authorized) {
  if (input.known_at || input.as_of || input.version || enabled(input.recent) || input.updated_after)
    return {topics:[],unavailable:'historical_or_filtered'}
  const policy=directorySettings(service).navigation ?? {}
  if ((input.view==='tree' && !authorized && input.web_view===true ? policy.web : policy.agent)===false)
    return {topics:[],unavailable:'disabled'}
  const {workspace_id,project_id,context_id}=input
  if ((project_id && !workspace_id) || (context_id && !project_id)) throw Error('目录范围无效')
  const scopes=[directoryScopeOf(input)]
  if (enabled(input.layered)) {
    if (project_id) scopes.push({workspace_id})
    if (workspace_id && enabled(input.include_personal)) scopes.push({})
  }
  if (input.view==='tree' && !authorized && !workspace_id && input.range==='global') {
    for (const item of directorySettings(service).scopes) if (item.workspace_id) scopes.push(directoryScopeOf(item))
  }
  const active=scopes.filter(scope=>directoryEnabled(service,scope))
  if (!active.length) return {topics:[],unavailable:'disabled'}
  let visible=authorized
  if (!visible && context_id) {
    const context=service.resolve(input,{projectWide:true})
    visible=new Set(service.layered(input,context).pages.map(p=>p.path))
  } else if (!visible && project_id) {
    visible=new Set(service.overviewSearchInputs(input).pages.keys())
  }
  const states=active.map(scope=>directoryState(service,scope))
  return navigationPage(states,visible ?? new Set(states.flatMap(s=>s.entries.map(e=>e.id))),input,policy)
}

export function withVerificationAdvice(service,input,result,actor='owner') {
  if (!(input.query || input.q) || !service.configRecord) return result
  let governance
  try { governance=governDefinitions(service,input,result) }
  catch { governance={status:'unavailable'} }
  const verification=verificationAdvice(input,{...result,governance})
  if (service.database?.db && verification.level==='required' && !input.known_at && !input.as_of && !input.version) {
    const target={...result.scope,...input}
    verification.scope={workspace_id:target.workspace_id,project_id:target.project_id,context_id:target.context_id}
    try {
      if (verification.adoption_allowed) {
        const method=result.evidence.trace?.route==='archived_sql'?'sql_rule':'wiki_ai'
        Object.assign(verification,issueProof(service,target,result,actor,method),{status:'verified'})
      } else {
        verification.requirement_id=service.database.transaction(()=>registerRequirement(service,target,result,actor))
        verification.status='pending'
        if(result.evidence?.status==='partial' && governance?.status!=='unavailable'){
          verification.claim_receipts=issueClaimProofs(service,{...target,requirement_id:verification.requirement_id},result,actor)
        }
      }
    } catch {
      Object.assign(verification,{status:'unavailable',adoption_allowed:false})
    }
  }
  if (['disputed','required'].includes(verification.level) || governance?.status==='unavailable' ||
      input.evidence_mode!=='off' && directorySettings(service).navigation?.advice!==false)
    result={...result,verification}
  return result
}

export function withWikiIndex(service,input,result,authorized,actor) {
  result=withVerificationAdvice(service,input,result,actor)
  if (input.evidence_mode==='auto') {
    try {
      const policy=directorySettings(service).navigation ?? {}
      if (policy.weak || policy.zero) {
        const wiki_shadow=evaluateFallback(input,result,()=>wikiNavigation(service,
          {...input,view:'tree',topic_id:undefined,web_view:input.client_source==='web'},authorized?.()),policy)
        result={...result,wiki_shadow}
      }
    } catch {result={...result,wiki_shadow:{mode:'shadow',reason:'unavailable',model_calls:0,candidate:false}}}
  }
  if (!enabled(input.include_wiki_index)) return result
  try {
    const wiki_index=wikiNavigation(service,{...input,view:undefined,topic_id:undefined,offset:0},authorized?.())
    return {...result,wiki_index}
  } catch {
    return {...result,wiki_index:{topics:[],unavailable:'unavailable'}}
  }
}
