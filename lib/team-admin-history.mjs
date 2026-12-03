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

export function adminDecision(service,row,input,apply){
  return service.database.transaction(()=>{
    const result=apply()
    if(row.allowed_actions.includes(input.decision)){
      const key=row.memory_id ? entryKey(row.memory_id) : row.workspace_id ? JSON.stringify([row.workspace_id,row.id]) : row.id
      recordTeamEvent(service.database,administrator,key,'reviewed',input.decision)
    }
    return result
  })
}
