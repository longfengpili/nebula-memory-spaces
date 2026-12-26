// 只说明下一步，不申请授权、不读正文、不调模型。
export function verificationAdvice(input,result) {
  const query=String(result.query_analysis?.effective_query ?? input.query ?? input.q ?? '').trim()
  const hits=result.hits ?? []
  const required=input.evidence_mode==='verify' || input.reason==='insufficient' && !!input.proposed_answer ||
    /核对原文|核实原文|查证原文|独立核验|原文是否支持/.test(query)
  const verified=result.evidence?.status==='sufficient' && result.evidence.citations?.length>0
  const advise=(next_action,reason)=>{
    const level=required?'required':['conflict','weak','empty','unknown','checking','cross_source','insufficient'].includes(reason)?'recommended':'none'
    return {next_action,reason,level,recommended:next_action==='verify',model_calls:0,
      adoption_allowed:required || result.evidence ? Boolean(verified) : !!hits.length && next_action!=='clarify'}
  }
  if (result.governance?.status==='disputed' || hits.some(hit=>hit.conflict===true)) {
    return {...advise('review','conflict'),level:'disputed',adoption_allowed:false,
      governance:result.governance, message:'待治理冲突，争议口径不得作为确定结论。请在记忆审核中裁定。'}
  }
  if (result.governance?.status==='unavailable') return {...advise('read_sources','unavailable'),adoption_allowed:false}
  if (result.evidence) return advise('read_sources',verified?'checked':'insufficient')
  if (!query || /^(这个|那个|它|上面|这些)(呢|怎么算|怎么做)?[？?]?$/.test(query))
    return advise('clarify','missing_subject')
  if (input.known_at || input.version || input.as_of || input.recent===true || input.recent==='true' || input.updated_after)
    return advise('read_sources','historical')
  if (/[a-z_]\w*\.[a-z_]\w*/i.test(query) || result.query_analysis?.locked)
    return advise('read_sources','identifier')
  if (/^(确认|继续|提交|推送|部署|删除|重启)/.test(query)) return advise('use_results','operation')
  if (!hits.length) return advise('browse_wiki','empty')
  if (required) return advise('verify','requested')
  if (result.governance?.status==='checking') return advise('read_sources','checking')
  if (hits.length>1 && /综合|汇总多份|交叉验证|结合.+和/.test(query)) return advise('verify','cross_source')
  const overlapping=result.conflicts?.some(group=>group.variants?.some((a,i,list)=>
    list.slice(i+1).some(b=>a.scope && a.scope===b.scope && a.level===b.level &&
      (a.versions?.some(v=>b.versions?.includes(v)) || (!a.versions?.length && !b.versions?.length)))))
  if (overlapping || hits.length>1 && /冲突|不一致|矛盾|以哪.+为准/.test(query))
    return advise('verify','conflict')
  if (hits.some(hit=>hit.exact || hit.match_quality>=3)) return advise('use_results','strong')
  return hits.every(hit=>hit.match_quality==null) ? advise('read_sources','unknown') : advise('browse_wiki','weak')
}
