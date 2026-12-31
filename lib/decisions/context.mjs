// Only explicitly grouped presentation preferences can override one another.
export function usagePolicy(value){
  if(value===undefined||value===null)return undefined
  const {mode,key,domains}=value
  const valid=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=100
  if(!['always','conditional','on_demand'].includes(mode)||
     Object.keys(value).some(k=>!['mode','key','domains'].includes(k))||
     key!==undefined&&!valid(key)||
     (mode==='conditional'?(!Array.isArray(domains)||!domains.length||domains.length>30||!domains.every(valid)):domains!==undefined))
    throw Error('画像使用规则无效')
  return {mode,...(key?{key}:{}),...(domains?{domains:[...new Set(domains)]}:{})}
}

export function selectContext(groups,context){
  if(typeof context==='string')context=JSON.parse(context)
  if(!context||Array.isArray(context)||typeof context!=='object')throw Error('任务上下文无效')
  const set=name=>{
    const values=context[name]??[]
    if(!Array.isArray(values)||!values.every(v=>typeof v==='string'))throw Error('任务上下文无效')
    return new Set(values)
  }
  const requested=set('requested'),domains=set('domains'),keys=set('overrides')
  const result={conflicts:groups.conflicts,decisions:[]}
  for(const layer of ['project','workspace','personal']){
    if(!groups[layer])continue
    result[layer]=groups[layer].filter(item=>{
      const p=item.usage_policy
      const reason=p?.mode==='conditional'&&!p.domains.some(d=>domains.has(d))?'domain':
        p?.mode==='on_demand'&&!requested.has(item.id)?'on_demand':
        p?.key&&keys.has(p.key)?'overridden':'selected'
      result.decisions.push({id:item.id,layer,reason})
      return reason==='selected'
    })
    for(const item of result[layer])if(item.usage_policy?.key)keys.add(item.usage_policy.key)
  }
  return result
}

export function usageTrace(row,accepted){
  const trace=row.evidence?.trace
  const hits=row.replay?.returned?.hits ?? (row.replay?.compact?null:row.hits)
  const sent=new Set((trace?.model_steps??[]).filter(step=>step.sent).flatMap(step=>step.document_numbers??[]))
  const acceptedIds=new Set(accepted??[])
  return {
    returned:hits?.length??null,
    wiki_reads:trace?.reads?.length??null,
    model_documents:sent.size || (trace?.model_calls===0?0:null),
    task_matches:accepted&&hits ? [...new Set(hits.map(h=>h.id).filter(id=>acceptedIds.has(id)))] : null,
    documents:(trace?.reads??[]).map((entry,i)=>({id:entry.id,model_input:sent.has(i+1)?true:null}))
  }
}
