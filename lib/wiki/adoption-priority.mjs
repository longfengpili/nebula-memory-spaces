import {directorySourceEntry} from './project-directory.mjs'

const key='wiki-recent-adoptions'
const windowMs=14*86400000

// Called inside the idempotent formal delivery transaction, after access checks.
export function rememberAdoption(service,scope,ids,pages,at=Date.now()){
  if(!ids.length||!pages||!scope.context_id||!scope.workspace_id||!scope.project_id)return
  const sources=[]
  const wanted=new Set(ids)
  for(const page of pages){
    if(page.archive||page.superseded_by||!page.path)continue
    const layer=sourceLayer(page,scope)
    if(!layer)continue
    const owner=layer==='personal'?'personal':scope.workspace_id
    const ref=page.path.startsWith('source-archive:')?page.path:'business:'+JSON.stringify([owner,page.path])
    if(!wanted.has(ref))continue
    const {id,version}=directorySourceEntry(page,scope)
    sources.push({id,version,layer})
  }
  if(!sources.length)return
  const {workspace_id,project_id,context_id}=scope
  const previous=service.configRecord('settings',key)??[]
  const rows=previous.filter(r=>r.at>at-windowMs)
  rows.push({workspace_id,project_id,context_id,at,sources:sources.slice(0,100)})
  service.saveConfigRecord('settings',key,rows.slice(-500),{replace:true})
}

function sourceLayer(page,scope){
  if(page.level==='personal'&&page.path.startsWith('personal/'))return 'personal'
  if(page.level==='personal_knowledge'&&page.path.startsWith('source-archive:'))return 'personal'
  if(!page.path.startsWith('native/')||(page.workspace_id&&page.workspace_id!==scope.workspace_id))return
  if(page.level==='company')return 'workspace'
  if(page.level==='project'&&page.origin_project_id===scope.project_id)return 'project'
}

export function adoptionTieBreak(priority,events,at){
  const {scope,entries,rows}=priority
  const layer=scope.project_id?'project':scope.workspace_id?'workspace':'personal'
  const versions=new Map(entries.map(e=>[e.id,e.version]))
  const allowed=new Set(rows.flatMap(r=>{
    const ctx=r.request_context
    return ctx?.workspace_id===scope.workspace_id&&ctx.project_id===scope.project_id&&ctx.context_id?[ctx.context_id]:[]
  }))
  let count=0
  for(const event of events){
    if(event.at<=at-windowMs||event.at>at||!event.workspace_id||!event.project_id||!event.context_id)continue
    if(layer!=='personal'&&event.workspace_id!==scope.workspace_id)continue
    if(layer==='project'&&(event.project_id!==scope.project_id||!allowed.has(event.context_id)))continue
    // Earlier receipts only carried project sources. One task contributes at most once per topic.
    if(event.sources.some(s=>(s.layer??'project')===layer&&s.version&&versions.get(s.id)===s.version)&&++count===3)break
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
