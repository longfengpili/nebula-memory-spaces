// 模型只提供段号，原文和版本由星域解析。依赖只能指向前项，避免循环。
export const extractClaims=' 另输出 claims 数组，按问题目的拆为至多 16 条独立事实（缺失也列出），每项 {id:"C1",text,required:boolean,cites:[段号],depends_on:[前项编号]}。修订和补证须保持原编号、依赖与已确认的文本不变。只问定义时不扩写实现，计算 SQL 必须覆盖过滤、事件、时间窗、分母与 schema。用户明确待证内容均为必要项，禁止从字段名推断。按独立问点拆分。历史或设计事实须在 text 写清适用范围。线上状态用另一个编号和独立引文，缺证时不得将未核实状态拼入历史事实。简单定义或单个字段映射只写一项。同一引文完整支持、同范围同条件且共同回答一个问点的枚举、公式或步骤合写一项，不逐词拆分，不另列重复总述。若可单独缺证、冲突或需不同依据，必须分项，各引最小证据。不同字段的独立来源、不同时间窗、定义与额外推论分别核对。仅在逻辑上依赖时填 depends_on。每项保留足以限定原意的人群、时点、适用条件和例外，不把公式或区间截断。用户未问的推论直接省略。定义后不要追加“包括、例如、其中”等补充说明；如用户要求核实某个具体成员的归属，单独列项并引用直接证据。始终只用这些项构成 answer，enough 只表示必要项是否完整。缺证时保留该问点，不要以相似任务的说明占用编号。不要解释未采用某材料的原因，不要添加其他场景的排除性断言。补充背景若必须列出，单列 required=false，不与必要项混写。不得因补读材料新增题外要求、示例统计或无关分母。缺证时写待核实的具体对象且 cites 为空。总 cites 必须包含各项段号的并集。'
export const reviewClaims=' 对 claims 按编号逐项仅用其 cites 审核，另输出 reviews:[{id,status:"verified"|"missing"|"conflict",required:boolean,gap:string,outside_question:boolean}]。只有整项与原题及待证内容无关且不影响必要结论时才标 outside_question=true、required=false。缺证的题外项标 missing，若所有必答项均有直接证据则 supported=true 且总 gap 为空。涉及适用性、用户指定条件或影响计算的限制不得省略。只根据原题、待证内容和必要依赖判定 supported、can_revise 及总 gap。独立检查遗漏，误标为补充的必要项要提升为 required=true。仅补充说明缺证不要求修订，不写入总 gap。无关材料不构成反证，同范围真实矛盾无论是否必要均标 conflict 并拒绝通过。逐编号裁定，不因附加例子缺证否定有直接证据的定义。用户明确要求的细节和影响结论的约束必须为 required=true。合写项须覆盖每个组成部分，任一部分缺证不可整项通过，指出具体缺口。每项须由指定段号直接支持，同时检查其余引文是否与之冲突，冲突标 conflict。原文未交代某项不能算该项已证实，标为 missing，gap 写明所缺对象。仅当已支持的各项足以覆盖原题和待证内容时 supported=true，缺项写入 gap。'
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

// 拆解时仍把适用范围保留在送审正文中。只识别独立、明确未知的落地状态。
function rolloutParts(text){
  const unknown=/^(?:(?:线上|正式服|生产环境|实际)(?:部署|上线|发布|执行|落地|生效)(?:情况|状态)?(?:仍|尚)?(?:未核实|待核实|未确认|待确认)|(?:仍|尚)?未(?:核实|确认)(?:线上|正式服|生产环境|实际)(?:部署|上线|发布|执行|落地|生效))。?$/u
  const bracket=text.match(/（([^（）]+)）|\(([^()]+)\)/u)
  if(bracket && unknown.test(bracket[1]??bracket[2])){
    const fact=text.replace(bracket[0],'').trim()
    if(/历史|按设计|按规范|按文档/.test(fact)&&!/当前|现行|已部署|已上线|生产已/.test(fact))
      return {fact,scope:'',deployment:bracket[1]??bracket[2]}
  }
  const tail=text.match(/^([\s\S]+[。；])\s*((?:(?:该结论|结论)?仅?限于历史(?:代码|文档)?(?:核查|核验|记录)|这是历史代码核查确认的规则|该规则仅由历史代码核查确认)，)?([^，。；]+。?)$/u)
  if(tail&&unknown.test(tail[3]))
    return {fact:tail[1],scope:tail[2]?.replace(/，$/,'。')??'',deployment:tail[3]}
}

// 仅拆明确追加的解释。保留主项编号，不改写已核实项或其他结论的依赖目标。
export function splitDetails(claims,previous=[],question=''){
  const used=new Set([...claims,...previous].map(c=>c.id))
  const referenced=new Set([...claims,...previous].flatMap(c=>c.depends_on))
  const locked=new Set(previous.filter(c=>c.status==='verified').map(c=>c.id))
  let spare=16-used.size
  let next=99
  return claims.flatMap(c=>{
    if(spare<=0 || !c.cites.length || locked.has(c.id))return [c]
    // 独立的落地状态不能抹掉有证据的设计或历史结论。限定条件仍留在原句。
    const rollout=rolloutParts(c.text)
    // 有后续依赖时，只有明确限定历史且不涉及当前状态的链条可沿用主编号。
    const historicalOnly=rollout && /历史/.test(rollout.fact) &&
      claims.filter(x=>x.depends_on.includes(c.id)).every(x=>/历史/.test(x.text)) &&
      !previous.some(x=>x.depends_on.includes(c.id)) &&
      !/当前|现行|上线|部署|正式服|生产环境|落地|生效|实际执行|线上/.test(
        [question,rollout.fact,...claims.filter(x=>x!==c).map(x=>x.text)].join(' '))
    if(rollout && (!referenced.has(c.id)||historicalOnly) && question && /历史|设计|规划|规范|按文档/.test(question) &&
        !unresolved(rollout.fact) && !/但|前提|除非|否则|例外|不适用|仅当部署/.test(rollout.fact)){
      while(used.has('C'+next))next--
      spare--
      const text=rollout.fact+rollout.scope
      return [{...c,text},
        {...c,id:'C'+next--,text:rollout.deployment,cites:[],depends_on:[],
          required:/当前|现行|线上|上线|部署|正式服|生产环境|落地|生效|实际执行/.test(question)}]
    }
    if(referenced.has(c.id))return [c]
    // 复算缺口独立送审，不能吞掉已知算法，也不能因拆分消除复用限制。
    const reuse=c.text.match(/^([\s\S]+。)((?:复用|复算|重算)[^。！？\n]+[。]?)$/u)
    if(reuse && /历史/.test(reuse[1]) && /采用|算法|计算|均值|公式/.test(reuse[1]) &&
        !unresolved(reuse[1]) && unresolved(reuse[2]) && !/但|除非|否则|例外|不适用|错误|更正/.test(reuse[2])){
      while(used.has('C'+next))next--
      spare--
      return [{...c,text:reuse[1]},
        {...c,id:'C'+next--,text:reuse[2],depends_on:[c.id]}]
    }
    const match=c.text.match(/^([^。！？；\n]{6,})，((?:包括|其中|例如|比如)[^，。！？；\n]{4,})[。]?$/u)
    // 只在识别结构时略过时区和开闭边界标注，复核时保留原句。
    const structure=c.text.replace(/（(?:UTC|不含|含)）|\((?:UTC|不含|含)\)/g,'')
    if(!match || !/(?:是|为|取|采用|等于|按)/.test(match[1]) ||
       /(?:但|除外|仅限|前提|除非|不含|排除|如果|条件|才可|否则|[“”「」‘’()\[\]（）])/.test(structure) ||
       unresolved(c.text))return [c]
    while(used.has('C'+next))next--
    spare--
    return [{...c,text:match[1]+'。'},
      {id:'C'+next--,text:match[2]+'。',cites:c.cites,required:c.required,depends_on:[c.id]}]
  })
}

// “确认原文没有说明”不等于确认了业务事实。避免把未登录、未展示等事实当缺口。
export function unresolved(text){
  return /(?:尚待|仍待|有待|待)(?:进一步|独立)?(?:核实|确认|核验|查明)|(?:未能|无法|不能|难以|不足以|未获|未被|尚未|未)(?:由|从|据|根据|得到)?(?:现有|给定|直接|明确|相关|所列|原文|引文|材料|证据|中|的){0,5}(?:证实|核实|确认|证明|判定|确定|推断|核验|说明|给出|明确|界定)|尚不明确|证据不足|缺少(?:直接)?(?:依据|证据)|\b(?:unverified|not (?:confirmed|established|specified)|insufficient evidence)\b/i.test(text)
}

export function assessClaims(claims,reviews,round){
  valid(Array.isArray(reviews)&&reviews.length===claims.length)
  const passed=new Set()
  return claims.map(c=>{
    const review=reviews.find(r=>r?.id===c.id)
    valid(review&&['verified','missing','conflict'].includes(review.status)&&typeof review.required==='boolean'&&
      typeof review.gap==='string'&&review.gap.length<=1200)
    const dependent=c.depends_on.some(id=>!passed.has(id))
    const status=review.status==='verified' && (review.subject_missing===true||!c.cites.length||dependent||unresolved(c.text)||unresolved(review.gap)) ? 'missing' : review.status
    if(status==='verified') passed.add(c.id)
    const unrelated=round>1 && !unresolved(c.text) && review.status==='missing' && status==='missing' && review.outside_question===true && !review.required && !dependent
    return {...c,required:!unrelated&&(c.required||review.required),status,round,
      gap:status==='verified'?'':review.gap||(unresolved(c.text)?c.text:dependent?'依赖项尚未核实':'缺少直接证据')}
  })
}

// 依赖沿编号回溯。补充说明只有在影响必要项或存在冲突时才进入核验主流程。
export function coreClaims(items){
  const byId=new Map(items.map(item=>[item.id,item]))
  const ids=new Set()
  function include(item){
    if(!item || ids.has(item.id))return
    ids.add(item.id)
    for(const id of item.depends_on)include(byId.get(id))
  }
  for(const item of items)if(item.required || item.status==='conflict')include(item)
  return items.filter(item=>ids.has(item.id))
}

// 复核只认可有段号的独立事实。汇总时不再使用未核验的自由文本。
export function claimOutcome(draft,review,previous,round){
  const prior=previous?.claims??[]
  const disputed=new Set()
  const merged=review.items.map(item=>{
    const old=prior.find(c=>c.id===item.id)
    if(old?.status==='conflict') return old
    if(old?.status==='verified' && item.status!=='conflict'){
      // 不允许改写已经确认的事实。措辞漂移保留原证据，但不得整题放行。
      if(old.text!==item.text || item.status!=='verified' ||
         JSON.stringify(old.depends_on)!==JSON.stringify(item.depends_on)) disputed.add(item.id)
      const cites=disputed.has(item.id) ? old.cites : item.cites
      return {...old,cites,required:old.required||item.required}
    }
    return {...item,round,required:item.required||!!old?.required}
  })
  for(const old of prior) if(!merged.some(c=>c.id===old.id)) merged.push({...old})
  const items=coreClaims(merged)
  const changed=items.some(item=>disputed.has(item.id))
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
  const enough=!changed && draft.enough!==false && !unresolved(review.gap) && review.supported && accepted.length>0 && !missing.some(c=>c.required||c.status==='conflict')
  return {claims:items,status:enough?'sufficient':accepted.length?'partial':'insufficient',
    answer:accepted.map(c=>c.text).join('\n'),citations,
    gap:[...new Set([...missing.filter(c=>c.required||c.status==='conflict').map(c=>c.gap),...(!enough?[review.gap,draft.gap,changed?'已核验项本轮未获一致支持，已保留原结论，需复核':'']:[])].filter(Boolean))].join('；')}
}

// 复核输入与最终展示使用同一份已确认事实。新稿的引文仍交给复核方检查矛盾。
export function pinVerified(draft,previous){
  if(!draft.claims || !previous?.claims)return
  const locked=previous.claims.filter(c=>c.status==='verified')
  if(!locked.length)return
  const byId=new Map(draft.claims.map(c=>[c.id,c]))
  for(const {id,text,cites,required,depends_on} of locked){
    const candidate=byId.get(id)
    const refs=candidate?.text===text ? [...new Set([...cites,...candidate.cites])].slice(0,32) : cites
    byId.set(id,{id,text,cites:refs,required:required||!!candidate?.required,depends_on})
  }
  const claims=[...byId.values()]
  valid(claims.length<=16)
  const seen=new Set()
  const ordered=[]
  while(ordered.length<claims.length){
    const next=claims.find(c=>!seen.has(c.id)&&c.depends_on.every(id=>seen.has(id)))
    valid(next)
    ordered.push(next)
    seen.add(next.id)
  }
  draft.claims=ordered
  draft.answer=ordered.map(c=>c.text).join('\n')
  draft.citations=[...new Map([...draft.citations,...previous.citations].map(c=>[c.ref,c])).values()]
}

// 只在同一次核验内复用。新增段号或依赖变化都需要完整复核。
export function retainedIds(claims,previous){
  const retained=new Set()
  for(const item of claims??[]){
    const old=previous?.find(c=>c.id===item.id)
    if(old?.status==='verified' && old.text===item.text && old.required===item.required &&
       JSON.stringify(old.cites)===JSON.stringify(item.cites) &&
       JSON.stringify(old.depends_on)===JSON.stringify(item.depends_on) &&
       item.depends_on.every(id=>retained.has(id))) retained.add(item.id)
  }
  return [...retained]
}

export function expandReviews(review,retained,claims){
  if(review.unchanged===undefined)return review.reviews
  valid(Array.isArray(review.unchanged)&&Array.isArray(review.reviews))
  const ids=new Set(review.unchanged)
  valid(ids.size===review.unchanged.length)
  return [...review.reviews,...review.unchanged.map(id=>{
    valid(retained.includes(id)&&!review.reviews.some(r=>r?.id===id))
    return {id,status:'verified',required:claims.find(c=>c.id===id).required,gap:''}
  })]
}

// 只拆明确的独立问题，避免把条件、数值区间、缩写拆成必答项。
export function requiredQuestions(query){
  const points=query.split(/[?？]+/).map(s=>s.trim()).filter(Boolean)
  if(points.length===1){
    const match=points[0].match(/^(.+)[，,]\s*((?:能否|能|可以|是否能)(?:确定|确认|说明|查明).{0,8}原因吗?)$/)
    if(match)return match.slice(1)
  }
  return points.length>1&&points.length<=8?points:[]
}

export function checkQuestionCoverage(points,review){
  if(!points.length)return []
  const verified=new Set(review.items.filter(c=>c.status==='verified'&&c.required&&c.cites.length).map(c=>c.id))
  const map=review.question_claims
  const gaps=points.filter((_,i)=>!Array.isArray(map)||map.length!==points.length||
    !Array.isArray(map[i])||!map[i].length||!map[i].every(id=>verified.has(id)))
  if(!gaps.length)return []
  review.supported=false
  review.gap=[review.gap,'待核实问点：'+gaps.join('；')].filter(Boolean).join('；')
  return gaps
}
