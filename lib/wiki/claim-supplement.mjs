import {coverageBonus} from './question-mode.mjs'

// 只使用已授权且版本仍有效的目录。补查词是定位线索，不能直接作为证据。
// 先找缺项与原问题重叠的短语，复核意见中的通用说明不作为检索词。
export function supplementTerms(claims,{query='',proposed_answer=''}={}){
  const missing=claims.filter(c=>c.status==='missing' && c.required!==false)
  const subject=missing.map(c=>c.text).join(' ')
  const detail=missing.map(c=>c.gap).join(' ')
  const question=query+' '+proposed_answer
  const fields=(subject+' '+detail).match(/\b[a-z]\w*(?:\.[a-z]\w*)+\b|\b[a-z]\w*_\w+\b/gi)??[]
  const short=(subject+' '+detail).match(/\b(?:[a-z]+\d+|[A-Z]{2,})\b/g)??[]
  const phrases=[]
  for(const part of question.split(/全部|所有|是否|如何|什么|哪些|涵盖|包括|的|与|和|及|按|用|[^\u4e00-\u9fff]+/)){
    for(let n=Math.min(part.length,10);n>=2;n--){
      for(let i=0;i+n<=part.length;i++){
        const word=part.slice(i,i+n)
        if(/^(分子|分母|口径|计算|定义|缺少|证据|引文|核对|确认|原文|问题|用户|全部)$/.test(word)) continue
        if((subject.includes(word)||detail.includes(word))&&!phrases.some(p=>p.includes(word))) phrases.push(word)
      }
    }
  }
  const words=subject.split(/尚未|缺少|未定义|证据不足|尚未核实|请补充|没有明确|无法|原文|引文|未获|是否|[^\u4e00-\u9fff]+/)
    .filter(w=>w.length>=2&&w.length<=10&&!/分[子母]|口径|定义|计算|缺口|确认|证实|核实|核验|说明|证据/.test(w))
  const duration=!proposed_answer && /^([\u4e00-\u9fff]{1,10})(时长|耗时)$/.exec(query.trim())
  const aliases=duration && missing.length && !/字段|上报|埋点|触发|属性/.test(query)
    ? [duration[1]+(duration[2]==='时长'?'耗时':'时长'),duration[0]] : []
  return [...new Set([...fields,...aliases,...phrases.sort((a,b)=>b.length-a.length)
      .filter((p,i)=>!phrases.slice(0,i).some(q=>q.includes(p))),...short,...(phrases.length?[]:words)]
    .map(x=>x.slice(0,120)))].slice(0,4)
}
export function supplementCandidates({pages,terms,seen,hits,field,query,claims=[],missingPoints=[],skipRolloutFilter=false}){
  const key=s=>String(s??'').toLowerCase()
  // 问题中明确指定的物理表必须完整匹配；同名跨库脚本不能凭列名选取。
  const tables=[...new Set(key([query,...terms].join(' ')).match(/\b[a-z]\w*\.(?:ads|dws|dwd)_\w+/g)??[])]
  if(tables.length>1)return []
  const table=field?.table??tables[0]
  const linked=new Set([...seen].flatMap(id=>pages.get(id)?.source_ids??[]))
  // 单独命中任务动作不代表找到了对象。无具体对象时仍允许纯方法问题。
  const generic=/^(命名|协作|异常|波动|归因|分析|报告|步骤|规则|方法|流程|查询|说明)$/
  const anchors=terms.filter(term=>!generic.test(term))
  const readPages=[...seen].map(id=>pages.get(id)).filter(Boolean)
  const bodies=new Set(readPages.map(p=>p.body?.trim()).filter(Boolean))
  const namedMetrics=terms.filter(t=>/^[A-Z]{2,}$/.test(t)&&
    (String(query).match(/\b[A-Z]{2,}\b/g)??[]).includes(t))
  const eligibility=/资格|才能|门槛|准入|解锁/.test(query) && !/护栏|告警|警报|srm/i.test(query)
  // 按未证实的必要问点分组，同一问点的多个近义词只计一次。
  const gaps=table?[]:claims.filter(c=>c.status==='missing' && c.required!==false)
    .map(c=>supplementTerms([c],{query}).map(key).filter(t=>!generic.test(t)))
    .filter(group=>group.length)
  // 仅剩落地状态时，通用交付词不能单独触发新的原文核验。
  const gapsToCheck=[...missingPoints,...claims.filter(c=>c.status==='missing'&&c.required!==false).map(c=>c.text)]
  const rolloutOnly=!skipRolloutFilter && !table && !field && gapsToCheck.length>0 &&
    claims.some(c=>c.required&&c.status==='verified') &&
    gapsToCheck.every(p=>/上线|部署|生产环境|正式服|实际执行|发布状态/.test(p)&&
      !/以及|并且|同时|和|[、，]|原因|步骤|方法|如何|怎么|流程|条件/.test(p))
  const scores=[]
  for(const [id,p] of pages){
    if(seen.has(id)||p.archive||(!table && bodies.has(p.body?.trim()))) continue
    const labels=key([p.concept_key,p.title,...(p.aliases??[])].join(' '))
    const text=labels+' '+key(p.body)
    if(rolloutOnly && p.body?.trim() &&
       !/上线|部署|生产|实测|验收结果|发布|[已未](?:执行|启用|生效|应用|投产)|回滚|正式服|落地|灰度|全量|停用|下线|撤回|投放|rollout|deploy|release/.test(text))continue
    if(table){
      const refs=text.match(/\b[a-z]\w*\.[a-z]\w*/g)??[]
      if(!refs.includes(table)||refs.some(r=>r!==table && r.split('.')[1]===table.split('.')[1]))continue
    }
    const exact=terms.some(t=>labels.split(/[^\w.]+/).includes(key(t)))
    const matched=terms.filter(t=>/^[a-z]/i.test(t)?
      text.split(/[^\w.]+/).some(word=>word===key(t)||word.endsWith('.'+key(t))):text.includes(key(t)))
    const matches=matched.length
    if(!matches || (anchors.length && !matched.some(t=>anchors.includes(t))))continue
    const hit=hits.find(h=>h.path===id)
    const related=linked.has(id)||p.source_ids?.some(x=>seen.has(x))||
      hit?.graph_path?.some(x=>seen.has(x))
    // 告警或护栏被触发不是用户取得资格；仍保留同篇另有触发规则的材料。
    if(eligibility && !table && !related &&
        matched.every(t=>t==='触发') && !labels.includes('触发') &&
        !text.replace(/触发(?:(?!触发)[^。；，\n]){0,16}(?:护栏|告警|警报|srm)/g,'').includes('触发'))continue
    // 资格类问题只碰到通用动作时，至少需要对象、门槛或来源关联。
    if(eligibility && !table && !related &&
        matched.every(t=>/^(活动|触发|开启|参与)$/.test(t)) &&
        !/资格|门槛|解锁|准入|开启条件|触发条件|参与条件|首通|通关|达到|通过第/.test(text) &&
        !(query.match(/\d+\s*[关级次天分人]/g)??[]).some(v=>text.includes(v)) &&
        !matched.some(t=>labels.includes(t)))continue
    // 异动题补查不能只靠通用的业务词跳到另一指标。
    if(!table && namedMetrics.length && /异常|波动|异动/.test(query) &&
        !matched.some(t=>namedMetrics.includes(t)))continue
    // 项目向上查找时，只有短词的正文重合不足以证明空间规则适用。
    const wider=!p.project_id && readPages.some(row=>row.project_id)
    // 缺项的长短语命中标题优先于泛关联；时间标识按完整词比较。
    const specificity=matched.reduce((sum,t)=>{
      const term=key(t)
      const weight=Math.min(term.length,10)
      return sum+weight*(labels.includes(term)?6:1)
    },0)
    // 多个缺项出现在同一段，比散落在无关段落更可能提供完整依据。
    const samePassage=matches>1 && text.split(/\r?\n/).some(line=>
      matched.every(t=>/^[a-z]/i.test(t)?
        line.split(/[^\w.]+/).some(w=>w===key(t)||w.endsWith('.'+key(t))):line.includes(key(t))))
    if(wider && !table && !related && !exact && !samePassage &&
        matched.every(t=>/^[\u4e00-\u9fff]{1,2}$/.test(t)&&!labels.includes(t)))continue
    const covered=gaps.filter(group=>group.some(t=>matched.some(word=>key(word)===t))).length
    const bonus=covered ? 12*covered+coverageBonus(query??'',text.slice(0,4096)) : 0
    const score=bonus+(samePassage?18:0)+(exact?100:0)+specificity+(related?8:0)+(hit?4:0)+matches
    scores.push({id,score,via:exact?'identifier':related?'relation':hit?'recall':'directory'})
  }
  return scores.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
}

// 缺项可能没有被模型写成 claim。仅从未读可见原文中提取与原问点相交的定位词。
export function pointTerms(points,pages,seen){
  const texts=[...pages].filter(([id,p])=>!seen.has(id)&&!p.archive)
    .map(([,p])=>(p.title+' '+(p.body??'')).toLowerCase())
  const groups=points.map(point=>{
    const candidates=new Set()
    for(const part of point.slice(0,180).toLowerCase().match(/[a-z][\w.]*|\d+|[\u4e00-\u9fff]{2,}/g)??[]){
      if(/^[a-z0-9]/.test(part)){candidates.add(part);continue}
      for(let i=0;i<part.length;i++)for(let n=2;n<=6&&i+n<=part.length;n++){
        const term=part.slice(i,i+n)
        if(!/如何|什么|是否|多少|怎么|哪个|本次|已经|可以|需要|原因|未见/.test(term))candidates.add(term)
      }
    }
    const result=[]
    for(const term of [...candidates].sort((a,b)=>b.length-a.length)){
      if(result.some(t=>t.includes(term)))continue
      if(texts.some(text=>text.includes(term)))result.push(term)
      if(result.length===3)break
    }
    return result
  })
  return [...new Set([0,1,2].flatMap(i=>groups.map(g=>g[i]).filter(Boolean)))].slice(0,4)
}
