import {rememberAdoption} from '../wiki/adoption-priority.mjs'
import {activeDisputes} from '../relations/definition-governance.mjs'
import { randomUUID } from 'node:crypto'

const day = 86_400_000
const round = value=>Math.round(value*1e6)/1e6 || 0
export const defaultScoring = Object.freeze({
  feedback_enabled:false, decay_enabled:false, feedback_max:.06, feedback_half:3, decay_max:.04, decay_days:90
})
const limits = {feedback_max:[0,.1],feedback_half:[1,100],decay_max:[0,.1],decay_days:[1,730]}
const scoringKey = id=>'recall-weight:'+id

export function scoringSettings(value = {}) {
  if (!value || typeof value!=='object' || Array.isArray(value) ||
      Object.keys(value).some(key=>!Object.hasOwn(defaultScoring,key))) throw new Error('召回评分设置无效')
  const settings={...defaultScoring,...value}
  for (const [key, item] of Object.entries(settings)) {
    if (typeof defaultScoring[key]==='boolean') {
      if (typeof item!=='boolean') throw new Error('召回评分开关无效')
    } else {
      const [min,max]=limits[key]
      if (!Number.isFinite(item) || item<min || item>max ||
          (key==='feedback_half' || key==='decay_days') && !Number.isInteger(item)) throw new Error('召回评分参数超出范围')
    }
  }
  return settings
}

export function scoreRecall(base,{uses=0,manual=0,verifiedAt}={},settings=defaultScoring,now=Date.now()) {
  const age=Date.parse(verifiedAt)
  const elapsed=Number.isFinite(age) ? Math.max(0,(now-age)/day) : 0
  const usage=settings.feedback_enabled ? settings.feedback_max*uses/(uses+settings.feedback_half) : 0
  const time=settings.decay_enabled ? -settings.decay_max*(1-2**(-elapsed/settings.decay_days)) : 0
  const adjustment=Math.max(-.1,Math.min(.1,usage+time+manual))
  return {base:round(base),usage:round(usage),time:round(time),manual:round(manual),
    adjustment:round(adjustment),final:round(base*(1+adjustment))}
}

export function sortScoredRecall(rows,priority,score) {
  return rows.map(row=>({...row,scoring:score(row)})).sort((a,b)=>priority(a,b) ||
    (a.scoring.adjustment || b.scoring.adjustment ? b.scoring.final-a.scoring.final : 0))
}

export function scoreMemoryId(scope, hit) {
  if (hit.id) return hit.id
  if (hit.path?.startsWith('source-archive:')) return hit.path
  const personal=['personal','personal_knowledge'].includes(hit.level)
  return hit.path ? 'business:'+JSON.stringify([personal?'personal':scope.workspace_id,hit.path]) : undefined
}

export function weightFor(service,id) {
  return service.database?.readRecord('settings','',scoringKey(id)) ?? {manual:0,uses:0}
}

export function recordAcceptedMemoryUsage(service,scope,receipt,memoryIds,used=memoryIds,pages) {
  if (receipt.kind!=='formal' || receipt.task_summary?.review_status!=='independent_reviewed') return
  const db=service.database
  const key='recall-accepted-receipt:'+JSON.stringify([scope.workspace_id,scope.project_id,scope.context_id,receipt.task_id])
  db.transaction(()=>{
    if (db.readRecord('settings','',key)) return
    const ids=[...new Set(memoryIds)]
    if (activeDisputes(db.relationMaintenance,new Set(used)).length)
      throw Error('采用的记忆存在待治理冲突，请先在记忆审核中裁定并修正口径')
    for (const id of ids) {
      const previous=weightFor(service,id)
      const accepted_uses=(previous.accepted_uses ?? 0)+1
      const helpful=previous.helpful ?? Boolean(previous.uses && !previous.accepted_uses)
      db.writeRecord('settings','',scoringKey(id),{...previous,helpful,accepted_uses,uses:accepted_uses+Number(helpful)})
    }
    rememberAdoption(service,scope,ids,pages)
    db.writeRecord('settings','',key,{receipt_id:receipt.receipt_id,ids},false)
  })
}

export function memoryScorer(service,settings,identify) {
  if (!service?.database) return undefined
  const read = service.database.db.prepare(`SELECT value FROM app_settings WHERE kind='settings' AND key=?`)
  const now=Date.now()
  return (entry,base)=>{
    const id=identify(entry)
    const record=id ? read.get(scoringKey(id)) : undefined
    const state=record ? JSON.parse(record.value) : {}
    return scoreRecall(base,{...state,verifiedAt:entry.confirmed_timestamp ?? entry.confirmed_at},settings?.scoring,now)
  }
}

export function setMemoryWeight(service,id,input,actor) {
  const {manual,helpful,reason=''}=input
  if (Object.keys(input).some(key=>!['id','manual','helpful','reason'].includes(key)) ||
      (manual!==undefined) === (helpful!==undefined) || helpful!==undefined && typeof helpful!=='boolean' ||
      manual!==undefined && (!Number.isFinite(manual) || Math.abs(manual)>.05) ||
      typeof reason!=='string' || reason.length>500) throw new Error('排序权重或使用反馈无效')
  return service.database.transaction(()=>{
    const previous=weightFor(service,id)
    const next={...previous,manual:manual===undefined?previous.manual:round(manual),
      uses:helpful===undefined?previous.uses:(previous.accepted_uses ?? 0)+Number(helpful),
      helpful:helpful ?? previous.helpful ?? false}
    if (next.manual===previous.manual && next.uses===previous.uses) return next
    service.database.writeRecord('settings','',scoringKey(id),next)
    service.database.writeRecord('settings','','recall-weight-audit:'+randomUUID(),{
      id,before:previous,after:next,actor,reason:reason.trim(),at:new Date().toISOString()
    },false)
    return next
  })
}
