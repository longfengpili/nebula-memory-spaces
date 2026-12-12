import {requireReviewAdmin} from './team-member-review.mjs'
import {typedReviewId} from '../reviews/review-resources.mjs'
import { recordTeamEvent,teamEvents } from './team-provenance.mjs'

const administrator={id:'administrator',actor_id:'administrator',actor_name:'管理员',client:'星域网页'}
function entryKey(value){
  if(typeof value!=='string' || !value.startsWith('business:')) return value
  const [workspace,path]=JSON.parse(value.slice('business:'.length))
  if(workspace==='personal' && path.startsWith('personal/')) return path.slice('personal/'.length)
  return path.startsWith('native/') ? JSON.stringify([workspace,path.slice('native/'.length)]) : value
}

export function adminMemoryHistory(service,id){
  return teamEvents(service.database,entryKey(id))
}

export function adminRevision(service,input,apply){
  return service.database.transaction(()=>{
    const result=apply()
    recordTeamEvent(service.database,administrator,entryKey(input.id),result.status==='published'?'revised':'revision_submitted')
    return result
  })
}

export function reviewOwner(team) {
  return {id:'instance-owner',actor_id:'instance-owner',actor_name:team?'所有者':'本人',client:'星域',isAdmin:true}
}

export function adminDecision(service,row,input,apply,principal=reviewOwner(true),channel='web'){
  requireReviewAdmin(principal)
  if (!service.database) return apply()
  return service.database.transaction(()=>{
    const result=apply()
    const repeatedDefer=input.decision==='defer' && row.decisions?.length===result.decisions?.length
    if(row.allowed_actions.includes(input.decision) && !repeatedDefer){
      let key=row.workspace_id ? JSON.stringify([row.workspace_id,row.id]) : row.id
      if (result.memory_id || row.memory_id) key=entryKey(result.memory_id || row.memory_id)
      if (result.published_id) key=row.target_layer==='personal' ? result.published_id : JSON.stringify([row.workspace_id,result.published_id])
      if (result.status !== 'stale') recordTeamEvent(service.database,principal,key,'reviewed',input.decision,{id:row.review_id,channel,role:'owner'})
    }
    return result
  })
}

export function workspaceApiDecision(service,input,apply,principal) {
  requireReviewAdmin(principal)
  if(!service.database) return apply()
  const stored=service.native.load(input.workspace_id).items.find(item=>item.id===input.id)
  if(!stored || stored.level!=='company') return apply()
  const row={...stored,workspace_id:input.workspace_id,allowed_actions:stored.status==='pending'?['PASS','FAIL']:[]}
  row.review_id=typedReviewId('workspace',row)
  return adminDecision(service,row,input,apply,principal,'api')
}
