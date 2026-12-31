import {createHash} from 'node:crypto'

export const reasons=['requested','conflict','insufficient','cross_source','version','decision']
export function verificationRequest(input) {
  const {proposed_answer,reason='requested',source_ids=[]}=input
  if (!reasons.includes(reason) || (proposed_answer!==undefined &&
    (typeof proposed_answer!=='string' || !proposed_answer.trim() || proposed_answer.length>1200)) ||
    !Array.isArray(source_ids) || source_ids.length>3 ||
    source_ids.some(id=>typeof id!=='string'||!id.trim()||id.length>512)) throw Error('核验理由、结论或来源无效')
  const source_mode=input.source_mode??(input.initiator==='agent'||!source_ids.length?'preferred':'strict')
  if(!['strict','preferred'].includes(source_mode)||source_mode==='strict'&&!source_ids.length) throw Error('核验来源策略无效')
  return {reason,proposed_answer,source_mode,source_ids:[...new Set(source_ids)]}
}

function verificationCacheKey(identity,args,scope,pages,model,policy) {
  const parts=[
    identity,policy,scope,args.task_id,args.query,args.initiator,
    verificationRequest(args),
    model?.settings?.(),
    [...pages.values()].map(p=>[p.id,p.version])
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function copyForReuse(cached) {
  const value=structuredClone(cached)
  value.trace={...value.trace,reused:true,model_calls:0,model_steps:[],elapsed_ms:0}
  delete value.trace.model_document_numbers
  return value
}

// 仅对有任务和明确来源的成功核验短暂复用，调用方已经重新计算权限交集。
const cache=new WeakMap()
export function verificationCache(service,identity,args,scope,pages,model,policy) {
  if (!identity || !args.task_id || !args.source_ids?.length) return
  const key=verificationCacheKey(identity,args,scope,pages,model,policy)
  const items=cache.get(service) ?? new Map()
  cache.set(service,items)
  const now=Date.now()
  for (const [k,v] of items) if (v.until<=now) items.delete(k)
  return {
    get(){
      const hit=items.get(key)
      if (!hit) return
      return copyForReuse(hit.value)
    },
    save(value){
      if (value.status!=='sufficient'||value.trace.reads.some(r=>r.source_file)) return
      if (items.size>=64) items.delete(items.keys().next().value)
      items.set(key,{value:structuredClone(value),until:now+120000})
    }
  }
}

export function checkInitiator(input,client,policy={}) {
  if (input.initiator===undefined || input.initiator==='explicit') return
  if (input.initiator!=='agent' || !['data-agent','mcp'].includes(client) ||
      policy[client==='mcp'?'mcp_verify':'agent_verify']!==true ||
      !input.source_ids?.length || !input.reason || input.reason==='requested')
    throw Error('未授权自主核验，或缺少已阅读的来源与核验原因')
}
