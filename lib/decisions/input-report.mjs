// An external caller can attest only to its own input. Resolve positions against
// the immutable response, never against current search results or client text.
export function appendInputReport(row,input) {
  const {call_id,positions,citation_positions=[]}=input
  if(Object.keys(input).some(k=>!['navigation_ref','call_id','positions','citation_positions'].includes(k)) ||
    typeof call_id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(call_id)||
    !Array.isArray(positions)||positions.length>100)throw Error('输入回执格式无效')
  const hits=row.replay?.compact?row.replay.returned?.hits:row.hits
  if(!Array.isArray(hits)||positions.some(p=>!Number.isSafeInteger(p)||p<1||p>hits.length))
    throw Error('只能回报本次实际返回的条目')
  const selected=[...new Set(positions)].sort((a,b)=>a-b)
  const count=row.replay?.compact ? row.replay.returned?.citation_positions?.length :
    row.evidence?.citations?.length ?? row.verification_run?.citation_count
  if(!Array.isArray(citation_positions)||citation_positions.length>100||
    citation_positions.some(p=>!Number.isSafeInteger(p)||p<1||p>(count??0)))
    throw Error('只能回报本次实际返回的 Wiki 引用')
  const citations=[...new Set(citation_positions)].sort((a,b)=>a-b)
  const reports=row.input_reports??[]
  const old=reports.find(item=>item.call_id===call_id)
  if(old){
    if(JSON.stringify(old.positions)!==JSON.stringify(selected)||
      JSON.stringify(old.citation_positions??[])!==JSON.stringify(citations))throw Error('调用编号已回报其他内容')
    return old
  }
  if(reports.length>=50)throw Error('该次检索回报已达上限')
  const entry={call_id,positions:selected,...(citations.length?{citation_positions:citations}:{}),origin:'client_reported',at:new Date().toISOString()}
  row.input_reports=[...reports,entry]
  return entry
}

export function reportLocalInput(history,input){
  const [id,run,...extra]=String(input.navigation_ref).split('.')
  let receipt
  if(!run||extra.length||!history.updateRun(id,row=>{
    if(row.replay?.run!==run)return false
    receipt=appendInputReport(row,input)
    return true
  }))throw Error('检索已失效或本次回报不匹配')
  return receipt
}
