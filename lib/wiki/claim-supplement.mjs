// 只使用已授权且版本仍有效的目录。补查词是定位线索，不能直接作为证据。
export function supplementTerms(claims){
  const text=claims.filter(c=>c.status==='missing').map(c=>c.gap+' '+c.text).join(' ')
  const fields=text.match(/[a-z][\w]*(?:[._][a-z]\w*)+/gi)??[]
  const words=text.replace(/缺少|未定义|证据不足|尚未核实|请补充|没有明确/g,' ').match(/[\u4e00-\u9fa5]{2,20}/g)??[]
  return [...new Set([...fields,...words.filter(w=>!['分子','分母','定义','口径','分子定义','分母定义','计算','缺口'].includes(w))].map(x=>x.slice(0,120)))].slice(0,4)
}
export function supplementCandidates({pages,terms,seen,hits,field,query}){
  const key=s=>String(s??'').toLowerCase()
  // 问题中明确指定的物理表必须完整匹配；同名跨库脚本不能凭列名选取。
  const tables=[...new Set(key([query,...terms].join(' ')).match(/\b[a-z]\w*\.(?:ads|dws|dwd)_\w+/g)??[])]
  if(tables.length>1)return []
  const table=field?.table??tables[0]
  const linked=new Set([...seen].flatMap(id=>pages.get(id)?.source_ids??[]))
  const scores=[]
  for(const [id,p] of pages){
    if(seen.has(id)||p.archive) continue
    const labels=key([p.concept_key,p.title,...(p.aliases??[])].join(' '))
    const text=labels+' '+key(p.body)
    if(table){
      const refs=text.match(/\b[a-z]\w*\.[a-z]\w*/g)??[]
      if(!refs.includes(table)||refs.some(r=>r!==table && r.split('.')[1]===table.split('.')[1]))continue
    }
    const exact=terms.some(t=>labels.split(/[^\w.]+/).includes(key(t)))
    const matches=terms.filter(t=>text.includes(key(t))).length
    if(!matches)continue
    const hit=hits.find(h=>h.path===id)
    const related=linked.has(id)||p.source_ids?.some(x=>seen.has(x))||
      hit?.graph_path?.some(x=>seen.has(x))
    const score=(exact?100:0)+(related?30:0)+(hit?10:0)+matches
    scores.push({id,score,via:exact?'identifier':related?'relation':hit?'recall':'directory'})
  }
  return scores.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
}
