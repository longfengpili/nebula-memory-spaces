import { navigationStats } from '../recall/navigation-history.mjs'

// Only explicitly grouped presentation preferences can override one another.
export function usagePolicy(value){
  if(value===undefined||value===null)return undefined
  const {mode,key,domains,versions,task_id,from,until}=value
  const valid=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=100
  if(!['always','conditional','on_demand'].includes(mode)||
     Object.keys(value).some(k=>!['mode','key','domains','versions','task_id','context_id','from','until'].includes(k))||
     key!==undefined&&!valid(key)||
     task_id!==undefined&&(!valid(task_id)||!valid(value.context_id))||
     task_id===undefined&&value.context_id!==undefined||
     versions!==undefined&&(!Array.isArray(versions)||!versions.length||!versions.every(valid))||
     [from,until].some(x=>x!==undefined&&(!valid(x)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(x)||
        !Number.isFinite(Date.parse(x))||new Date(x).toISOString()!==x.replace('Z','.000Z')))||
     from&&until&&from>=until||
     (mode==='conditional'?(!Array.isArray(domains)||!domains.length||domains.length>30||!domains.every(valid)):domains!==undefined))
    throw Error('画像使用规则无效')
  return {...value,mode,...(key?{key}:{}),...(domains?{domains:[...new Set(domains)]}:{})}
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
  const at=context.as_of===undefined ? Date.now() : Date.parse(context.as_of)
  if(!Number.isFinite(at))throw Error('画像适用时间无效')
  const result={conflicts:groups.conflicts,decisions:[]}
  for(const layer of ['project','workspace','personal']){
    if(!groups[layer])continue
    result[layer]=groups[layer].filter(item=>{
      const p=item.usage_policy
      const reason=context.known_at?'historical_unknown':
        p?.task_id&&(context.task_id!==p.task_id||groups.scope?.context_id!==p.context_id)?'task':
        p?.versions&&!p.versions.includes(context.version)?'version':
        (p?.from&&at<Date.parse(p.from)||p?.until&&at>=Date.parse(p.until))?'outside_window':
        p?.mode==='conditional'&&!p.domains.some(d=>domains.has(d))?'domain':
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
  const sent=new Set(trace?.reused?[]:trace?.model_document_numbers??[])
  const acceptedIds=new Set(accepted??[])
  const all=row.evidence?.citations??[]
  const citations=row.replay?.compact ? (row.replay.returned?.citation_positions??[]).map(n=>all[n-1]) : all
  const reports=row.input_reports??[]
  const stats=navigationStats(row)
  const verification=row.verification_run
  const matched=items=>accepted&&items ? [...new Set(items.map(item=>item?.id).filter(id=>acceptedIds.has(id)))] : null
  return {
    returned:hits?.length??null,
    returned_citations:verification?.citation_count??(row.evidence?citations.length:null),
    source_reads:stats.source_reads,
    ...(stats.source_reads_lower_bound?{source_reads_lower_bound:true}:{}),
    client_citations:reports.length?[...new Set(reports.flatMap(r=>r.citation_positions??[]))]:null,
    client_input:row.input_reports?.length ? [...new Set(row.input_reports.flatMap(r=>r.positions))].map(n=>{
      const hit=hits?.[n-1]
      return {position:n,id:hit?.id,path:hit?.path,revision_id:hit?.revision_id??null}
    }) : null,
    wiki_reads:trace?.reused?0:trace?.reads?.length??verification?.read_count??null,
    model_documents:sent.size || (trace?.model_calls===0?0:verification?.model_document_count??null),
    task_matches:matched(hits),
    task_citation_matches:row.evidence?matched(citations):null,
    task_match_count:hits?matched([...hits,...citations])?.length??null:null,
    documents:(trace?.reads??[]).map((entry,i)=>({id:entry.id,model_input:sent.has(i+1)?true:null}))
  }
}
