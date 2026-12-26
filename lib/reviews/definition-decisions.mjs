import {createHash} from 'node:crypto'
import {normalizeValidity} from '../recall/project-recall.mjs'
import {visibleEntry} from './memory-revision-history.mjs'
import {memorySnapshot} from './memory-revisions.mjs'
import {queueMemoryMerge,decideMemoryMerge,mergeDependency,pendingRevisions} from './manual-memory-revisions.mjs'

export const remedies=['use_left','use_right','different_scope','replace_version','edit','merge_definitions','false_positive','postpone','recheck']
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const clean=(value,limit=600)=>{
  if(typeof value!=='string'||!value.trim()||value.length>limit) throw Error('请填写有效的内容和裁定依据')
  return value.trim()
}

export function resolutionPin(row){
  return hash([row.id,row.decisions,row.endpoints.map(e=>[e.id,e.revision,e.status,e.body,e.scope,e.versions])])
}

export function resolveDefinition(service,input){
  const database=service.database,m=database.relationMaintenance
  return database.transaction(()=>{
    const row=m.detail(input)
    const action=input.decision,reason=clean(input.reason),at=new Date().toISOString()
    if(row.ai?.finding!=='conflict'||!remedies.includes(action)||row.resolution?.closed||
        row.status==='rejected'||row.endpoints?.length!==2||input.expected!==resolutionPin(row))
      throw Error('争议或来源已变化，请刷新后重新预览')
    const pair=[row.from,row.to]
    const rows=pair.map(id=>visibleEntry(service,id))
    if(rows.some(r=>!r)||pendingRevisions(database,...rows).length) throw Error('来源不可修改或已有修订待处理')
    const before=rows.map(memorySnapshot)
    const save=(i,patch,meta={})=>{
      const {record_id,...entry}=rows[i]
      const record={id:entry.record_id,...entry.record,...meta,manual_revision:{reason,evidence:reason,changed_at:at,review_required:false}}
      database.putMemory({...entry,...patch,updated_at:at,record})
    }
    const same=rows[0].owner_level===rows[1].owner_level && rows[0].project_id===rows[1].project_id &&
      rows[0].workspace_id===rows[1].workspace_id
    if(!same && !['different_scope','postpone','false_positive','recheck'].includes(action))
      throw Error('不同范围的记忆须分别维护适用条件')
    if(action==='use_left'||action==='use_right'){
      const keep=action==='use_left'?0:1
      if(before[keep].body===before[1-keep].body) throw Error('正文一致，请核对适用条件')
      save(1-keep,{body:before[keep].body})
    }
    if(action==='edit'||action==='different_scope'){
      const key=action==='edit'?'body':'scope'
      const values=[0,1].map(i=>clean(input.changes?.[i]?.[key],key==='body'?12000:2000))
      if(values.every((v,i)=>v===before[i][key]) || key==='scope'&&values[0]===values[1])
        throw Error('请给出有实质变化的修订或不同适用条件')
      values.forEach((v,i)=>{
        if(v!==before[i][key]) save(i,key==='body'?{body:v}:{},key==='scope'?{scope:v}:{})
      })
    }
    if(action==='replace_version'){
      const old=input.old_index
      if(![0,1].includes(old)) throw Error('请指定旧版本')
      const next=1-old
      const validity=normalizeValidity({from:input.old_from,to:input.new_from,evidence:reason})
      if(!validity.to||validity.to>at.slice(0,10)) throw Error('请提供已经生效的新版本日期')
      const guard=mergeDependency(service,rows[next],rows[old])
      if(guard) throw Error(guard)
      const versions=before.map((s,i)=>s.versions.length?s.versions:[clean(input.changes?.[i]?.version,100)])
      if(versions[old].some(v=>versions[next].includes(v))) throw Error('请先登记互不重叠的版本号')
      save(old,{status:'superseded'},{versions:versions[old],validity,superseded_by:rows[next].record_id,superseded_at:at})
      save(next,{},{versions:versions[next],validity:normalizeValidity({from:validity.to,evidence:reason})})
    }
    if(action==='merge_definitions'){
      const body=clean(input.merged_body,12000)
      for(const i of [0,1]) if(body!==before[i].body) save(i,{body})
      const merge=queueMemoryMerge(service,{id:row.from,source_id:row.to})
      decideMemoryMerge(service,{id:merge.id,decision:'merge',confirmation_ref:reason})
    }
    const after=rows.map(r=>database.memory(r.id))
    const snapshots=after.map(memorySnapshot)
    const equal=snapshots[0].body===snapshots[1].body
    const separate=Boolean(snapshots[0].scope && snapshots[1].scope && snapshots[0].scope!==snapshots[1].scope)
    const replaced=after.some(r=>r.status==='superseded')
    if(action==='recheck' && (!input.confirmed || row.resolution?.action!=='edit' && row.endpoints.every((e,i)=>e.revision===row.revisions[i?'to':'from'])))
      throw Error('须先修订来源并确认已复核两侧原文')
    const closed=action==='false_positive'||action==='recheck'||replaced||
      (['use_left','use_right','edit'].includes(action)&&equal) || action==='different_scope'&&separate
    const status=action==='false_positive'?'rejected':closed?'confirmed':'deferred'
    const event={decision:action,status,reviewer:clean(input.reviewer,160),reason,at,
      before:before.map(hash),after:snapshots.map(hash),closed}
    const resolution={closed,action,at,reason}
    const change=database.db.prepare(`UPDATE candidates SET status=?,decisions=?,payload=json_set(payload,'$.resolution',json(?))
      WHERE dataset=? AND id=?`).run(status,JSON.stringify([...row.decisions,event]),JSON.stringify(resolution),m.log.dataset,row.id)
    if(change.changes!==1) throw Error('裁定记录更新失败')
    return {id:row.id,status,resolution,decisions:[...row.decisions,event]}
  })
}
