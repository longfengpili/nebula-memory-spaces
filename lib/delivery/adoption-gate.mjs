import {blockedGap} from '../wiki/wiki-inspection-priority.mjs'
import {checkAdoption} from '../wiki/verification-ledger.mjs'
import {activeDisputes} from '../relations/definition-governance.mjs'

export function validateTask(service,scope,actor,{task_id,usage,used,proofs},allowed=()=>true) {
  if (!task_id || !Array.isArray(used)||!Array.isArray(proofs)) throw Error('采用明细无效')
  const key=JSON.stringify([scope.workspace_id||'',scope.project_id||'',scope.context_id||''])
  const requirements=service.database.db.prepare(
    'SELECT id,value FROM verification_requirements WHERE actor=? AND scope=? AND task=?'
  ).all(actor,key,task_id).map(row=>({id:row.id,...JSON.parse(row.value)}))
  if (requirements.length && !usage) throw Error('须提交经审核的知识使用记录，未采用须明确登记')
  if(used.some(id=>typeof id!=='string'||!id)) throw Error('采用来源无效')
  if (activeDisputes(service.database.relationMaintenance,new Set(used)).length)
    throw Error('采用的记忆存在待治理冲突')
  const pending=new Set(used.filter(id=>requirements.some(r=>r.ids.includes(id))))
  for (const item of proofs) {
    if (!used.includes(item.memory_id)) throw Error('回执来源未采用或不可见')
    if(pending.has(item.memory_id) && !requirements.some(r=>r.id===item.requirement_id &&
        (!r.ids.length||r.ids.includes(item.memory_id)))) throw Error('必须引用本任务对应的核验要求')
    if(checkAdoption(service,{...scope,task_id,items:[item]},actor,allowed)[0].status!=='verified')
      throw Error('单项回执不能替代完整任务核验')
    pending.delete(item.memory_id)
  }
  if (pending.size) throw Error('必须核验的采用项缺少有效回执')
  return {scope,validated:true}
}

export function validateDelivery(service,scope,input,verified,actor,allowed) {
  if (input.kind!=='formal') return
  const {usage,used}=verified
  const proofs=[...(usage||'').matchAll(/^核验回执[：:]\s*(\{.*\})\s*$/gm)].map(m=>JSON.parse(m[1]))
  const explicit=usage && (/无适用共享知识/.test(usage.replace(/^.*待填写.*$/gm,'')) ||
    /\|\s*(?:未采用|待核实)\s*\|/.test(usage) || used.length)
  const declared=input.task_summary?.memory_usage
  if(Array.isArray(declared) && declared.some(row=>['adopted','partial'].includes(row?.disposition) &&
      (!usage || !used.includes(row.memory_id)))) throw Error('采用明细与已审核的知识使用记录不一致')
  try { validateTask(service,scope,actor,{task_id:input.task_id,usage:Boolean(explicit),used,proofs},allowed) }
  catch(error){
    if(['必须核验的采用项缺少有效回执','单项回执不能替代完整任务核验'].includes(error.message)){
      try { blockedGap(service,scope,input.task_id,used) }
      catch { console.warn('核验缺口加急失败') }
    }
    throw error
  }
}
