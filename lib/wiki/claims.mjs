// 模型只提供段号，原文和版本由星域解析。依赖只能指向前项，避免循环。
export const extractClaims=' 另输出 claims 数组，按问题目的拆为至多 16 条独立事实（缺失也列出），每项 {id:"C1",text,required:boolean,cites:[段号],depends_on:[前项编号]}。修订和补证须保持原编号、依赖与已确认的文本不变。只问定义时不扩写实现，计算 SQL 必须覆盖过滤、事件、时间窗、分母与 schema。用户明确待证内容均为必要项，禁止从字段名推断。'
export const reviewClaims=' 对 claims 按编号逐项仅用其 cites 审核，另输出 reviews:[{id,status:"verified"|"missing"|"conflict",required:boolean,gap:string}]。独立检查遗漏和依赖。仅当已支持的各项足以覆盖原题和待证内容时 supported=true，缺项写入 gap。'
function valid(condition){
  if(!condition) throw Error('invalid_judgment')
}
export function parseClaims(rows,refs){
  valid(Array.isArray(rows)&&rows.length>0&&rows.length<=16)
  const seen=new Set()
  const claims=rows.map(({id,text,required,cites,depends_on=[]})=>{
    valid(/^C[1-9][0-9]?$/.test(id)&&typeof id==='string'&&!seen.has(id)&&
      typeof text==='string'&&text.trim()&&text.length<=1200&&typeof required==='boolean'&&
      Array.isArray(cites)&&cites.length<=32&&cites.every(ref=>refs.has(ref))&&
      Array.isArray(depends_on)&&depends_on.length<=16&&depends_on.every(key=>seen.has(key)))
    seen.add(id)
    return {id,text:text.trim(),required,cites:[...new Set(cites)],depends_on:[...new Set(depends_on)]}
  })
  valid(claims.some(c=>c.required))
  return claims
}

export function assessClaims(claims,reviews,round){
  valid(Array.isArray(reviews)&&reviews.length===claims.length)
  const passed=new Set()
  return claims.map(c=>{
    const review=reviews.find(r=>r?.id===c.id)
    valid(review&&['verified','missing','conflict'].includes(review.status)&&typeof review.required==='boolean'&&
      typeof review.gap==='string'&&review.gap.length<=1200)
    const dependent=c.depends_on.some(id=>!passed.has(id))
    const status=review.status==='verified' && (!c.cites.length||dependent) ? 'missing' : review.status
    if(status==='verified') passed.add(c.id)
    return {...c,required:c.required||review.required,status,round,
      gap:status==='verified'?'':review.gap||(dependent?'依赖项尚未核实':'缺少直接证据')}
  })
}

// 复核只认可有段号的独立事实。汇总时不再使用未核验的自由文本。
export function claimOutcome(draft,review,previous,round){
  const prior=previous?.claims??[]
  const items=review.items.map(item=>{
    const old=prior.find(c=>c.id===item.id)
    if(old?.status==='conflict') return old
    if(old?.status==='verified' && item.status!=='conflict'){
      if(old.text!==item.text) return {...old,status:'conflict',gap:'同一结论的表述发生变化，需复核'}
      return {...old,required:old.required||item.required}
    }
    return {...item,round,required:item.required||!!old?.required}
  })
  for(const old of prior) if(!items.some(c=>c.id===old.id)) items.push({...old})
  const supported=new Set()
  for(const item of items){
    if(item.status!=='verified')continue
    if(item.depends_on.some(id=>!supported.has(id))){
      item.status='missing'
      item.gap='依赖项尚未核实'
    }else supported.add(item.id)
  }
  const accepted=items.filter(c=>supported.has(c.id))
  const refs=new Set(accepted.flatMap(c=>c.cites))
  const citations=[...new Map([...(previous?.citations??[]),...draft.citations]
    .filter(c=>refs.has(c.ref)).map(c=>[c.ref,c])).values()]
  if(citations.length!==refs.size) throw Error('invalid_citation')
  const missing=items.filter(c=>c.status!=='verified')
  const enough=review.supported && accepted.length>0 && !missing.some(c=>c.required||c.status==='conflict')
  return {claims:items,status:enough?'sufficient':accepted.length?'partial':'insufficient',
    answer:accepted.map(c=>c.text).join('\n'),citations,
    gap:[...new Set([...missing.map(c=>c.gap),...(!enough?[review.gap]:[])].filter(Boolean))].join('；')}
}
