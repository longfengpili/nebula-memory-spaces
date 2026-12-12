import {randomUUID} from 'node:crypto'

const historyPrefix=key=>key+'/history/'

function entryValue(row) {
  return JSON.stringify([row.version,row.title,row.topic,row.summary,row.quote,
    row.source_context_id ?? null,row.evidence_quotes ?? [],row.preferred_child ?? null,row.related_topics ?? []])
}

export function directoryChanges(before,after) {
  const old=new Map(before.map(row=>[row.id,row]))
  const next=new Set(after.map(row=>row.id))
  return {
    added:after.filter(row=>!old.has(row.id)),
    updated:after.filter(row=>old.has(row.id) && entryValue(old.get(row.id))!==entryValue(row)),
    removed:before.filter(row=>!next.has(row.id))
  }
}

const brief=rows=>rows.map(({id,title})=>({id,title}))

export function recordDirectoryRun(service,key,scope,{operation,batch_id,error,changes,baseline=[]},at=Date.now()) {
  const item={scope,operation,batch_id:batch_id ?? null,at,result:error ? 'failed' : 'saved',
    added:[],updated:[],removed:[],new_count:0}
  if (error) item.error=error.slice(0,600)
  if (changes) {
    const before=service.configRecord('settings',key+'/seen')
    const seen=new Set(before ?? baseline.map(row=>row.id))
    item.new_count=changes.added.filter(row=>!seen.has(row.id)).length
    for (const row of changes.added) seen.add(row.id)
    if (!before || item.new_count) service.saveConfigRecord('settings',key+'/seen',[...seen],{replace:true})
    for (const field of ['added','updated','removed']) item[field]=brief(changes[field])
  }
  service.saveConfigRecord('settings',historyPrefix(key)+at+'/'+randomUUID(),item,{replace:true})
}

export function directoryRuns(service,catalog,offset,at=Date.now()) {
  const midnight=new Date(at)
  midnight.setHours(0,0,0,0)
  const keys=new Map(catalog.map(row=>[row.key,row]))
  const groups=new Map()
  let today_added=0
  for (const key of service.database.recordKeys('settings','')) {
    const split=key.indexOf('/history/', 'ai-directory/'.length)
    const directory=split<0 ? null : keys.get(key.slice(0,split))
    if (!directory) continue
    const event=service.configRecord('settings',key)
    if (event.at>=midnight.getTime() && event.at<=at) today_added+=event.new_count
    const id=event.batch_id ?? key
    if (!groups.has(id)) groups.set(id,{id,batch:Boolean(event.batch_id),at:event.at,runs:[]})
    const group=groups.get(id)
    group.at=Math.max(group.at,event.at)
    group.runs.push({...event,label:directory.workspace && directory.kind==='project'
      ? directory.workspace+' / '+directory.name : directory.name})
  }
  const ordered=[...groups.values()].sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id))
  const limit=30
  const records=ordered.slice(offset,offset+limit).map(group=>({
    ...group,runs:group.runs.sort((a,b)=>a.at-b.at)
  }))
  return {today_added,records,next_offset:offset+limit<ordered.length ? offset+limit : null}
}
