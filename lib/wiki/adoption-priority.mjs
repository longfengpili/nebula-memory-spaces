import {directorySourceEntry} from './project-directory.mjs'

const key='wiki-recent-adoptions'
const windowMs=14*86400000

// Called inside the idempotent formal delivery transaction, after access checks.
export function rememberAdoption(service,scope,ids,pages,at=Date.now()){
  if(!ids.length||!pages||!scope.context_id)return
  const sources=[]
  const wanted=new Set(ids)
  for(const page of pages){
    if(!page.path?.startsWith('native/')||page.superseded_by||
      page.origin_project_id!==scope.project_id||
      !wanted.has('business:'+JSON.stringify([scope.workspace_id,page.path])))continue
    const {id,version}=directorySourceEntry(page,scope)
    sources.push({id,version})
  }
  if(!sources.length)return
  const {workspace_id,project_id,context_id}=scope
  const previous=service.configRecord('settings',key)??[]
  const rows=previous.filter(r=>r.at>at-windowMs)
  rows.push({workspace_id,project_id,context_id,at,sources:sources.slice(0,100)})
  service.saveConfigRecord('settings',key,rows.slice(-500),{replace:true})
}

export function adoptionTieBreak(priority,events,at){
  const {scope,entries,rows}=priority
  const versions=new Map(entries.map(e=>[e.id,e.version]))
  const allowed=new Set(rows.flatMap(r=>{
    const ctx=r.request_context
    return ctx?.workspace_id===scope.workspace_id&&ctx.project_id===scope.project_id&&ctx.context_id?[ctx.context_id]:[]
  }))
  let count=0
  for(const event of events){
    if(event.at<=at-windowMs||event.at>at||event.workspace_id!==scope.workspace_id||
       event.project_id!==scope.project_id||!allowed.has(event.context_id))continue
    if(event.sources.some(s=>s.version&&versions.get(s.id)===s.version)&&++count===3)break
  }
  return count
}

export function choosePriority(service,candidates,at){
  if(candidates.length<2)return candidates[0]
  const top=Math.max(...candidates.map(item=>item.priority.score))
  const tied=candidates.filter(item=>item.priority.score===top)
  if(tied.length===1)return tied[0]
  const events=service.configRecord('settings',key)??[]
  return tied.map(item=>({item,uses:adoptionTieBreak(item.priority,events,at)}))
    .sort((a,b)=>b.uses-a.uses||a.item.priority.at-b.item.priority.at)[0].item
}
