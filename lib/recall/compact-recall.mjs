export const compactRecallLimit=12 * 1024
// 证据组装期间为 incomplete 状态和原因预留空间，写入命中时可用全部余额。
const fits=(value,reserve=64)=>Buffer.byteLength(JSON.stringify(value))<=compactRecallLimit-reserve

export function compactRecall(result) {
  const response={response_mode:'compact',truncated:false,hits:[]}
  const {next_action,reason,level,adoption_allowed}=result.verification ?? {}
  const essential={next_action,reason,level,adoption_allowed}
  // 强制核验与争议状态不能随展开建议被裁掉。字段由服务端的枚举和布尔值产生。
  const mandatory=level==='required' || level==='disputed' || reason==='unavailable'
  if (mandatory) response.verification=essential
  function add(target,key,value) {
    if (value===undefined) return true
    target[key]=value
    if (fits(response)) return true
    delete target[key]
    response.truncated=true
    return false
  }
  function append(target,value,reserve) {
    target.push(value)
    if (fits(response,reserve)) return true
    target.pop()
    response.truncated=true
    return false
  }
  add(response,'scope',result.scope)
  add(response,'next_context',result.next_context)
  if (result.evidence) assembleEvidence(response,result.evidence,add,append)
  for (const {id,path,title,level,owner_level,entry_type,score,revision_id,revision_number,versions,validity,source_request} of result.hits ?? []) {
    const version={revision_id,revision_number,versions,validity,source_request}
    if (append(response.hits,{id,path,title,level,owner_level,entry_type,score,...version},0)) continue
    const identity=id!=null ? {id} : {path}
    if (id==null && path==null) break
    if (append(response.hits,{...identity,...version},0)) continue
    if (!append(response.hits,identity,0)) break
  }
  // 核验建议仅使用证据和命中后的余额，超限先去掉展开信息。
  if (result.verification) {
    response.verification=result.verification
    if (!fits(response,0)) {
      response.truncated=true
      response.verification=essential
      if (!fits(response,0)) delete response.verification
    }
  }
  return response
}

function assembleEvidence(response,source,add,append) {
  const {status,answer,gap,reason,citations=[],candidates,sql_lineage}=source
  const evidence={status,citations:[]}
  if (!add(response,'evidence',evidence)) {
    response.evidence={status:'incomplete',reason:'response_budget'}
    return
  }
  let complete=true
  for (const citation of citations) {
    if (!append(evidence.citations,citation)) complete=false
  }
  if (candidates) {
    if (!add(evidence,'candidates',[])) complete=false
    else for (const candidate of candidates) {
      if (!append(evidence.candidates,candidate)) { complete=false; break }
    }
  }
  if (sql_lineage || candidates) {
    const gapFits=add(evidence,'gap',gap)
    if (!gapFits || !add(evidence,'sql_lineage',sql_lineage)) complete=false
  }
  if (!complete || !add(evidence,'answer',answer)) {
    delete evidence.sql_lineage
    evidence.status='incomplete'
    evidence.reason='response_budget'
  } else {
    add(evidence,'reason',reason)
    if (!sql_lineage && !candidates) add(evidence,'gap',gap)
  }
}
