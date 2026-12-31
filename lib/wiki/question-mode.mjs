// 只从问题形态选择固定提示，不把用户文本拼进系统指令。
export function questionMode(query,proposed){
  const q=String(query??'').trim()
  if(!q||proposed||/\b\w+\.\w+\.\w+\b/.test(q))return 'explicit'
  if(/^[a-z]\w*(?:[._]\w+)+$/i.test(q))return 'identifier'
  if(/核验|对账|校验|操作步骤|操作流程/.test(q))return 'procedure'
  if(/为什么|原因|报错|异常|故障/.test(q))return 'diagnosis'
  if(q.length>48||/[?？=]|计算|怎么|如何|多少|是否|必须|才能|证明|列出|请|具体|步骤|公式|对比|复算|验证/.test(q))return 'explicit'
  if(/均|率|占比|次数|总量|数量|留存|分母|分子/.test(q))return 'measure'
  return /[\p{Script=Han}]/u.test(q)?'topic':'explicit'
}

const selection={
  identifier:'精确标识优先选择有该完整名称的定义。只有相同前缀或一般方法时拒选。',
  procedure:'优先包含适用条件、执行步骤和验收标准的操作文档，不以单一指标定义代替。',
  diagnosis:'查找与故障对象、现象及环境直接对应的记录。只有其他系统的一般方法时拒选。',
  measure:'先区分统计的行为、单位和人群。允许不同表述的同一指标，优先含计算依据的来源。人均量查总次数及对应人数，留存查入组和后续窗口，收益或单次触发不能代替。',
  topic:'先找同时解释主题词之间关系或适用边界的来源。能直接回答一部分也可选，不强求完整教程。'
}

export function selectionHint(query,proposed){
  const mode=questionMode(query,proposed)
  if(!proposed && /顺序|先后|前应|之前|之后|先报|先做/.test(query) && !/\b\w+\.\w+\.\w+\b/.test(query))
    return '先确认提问中的目标动作，再核对该动作的前置条件、先后关系和关联依据。优先直接规定顺序的来源，只有名称列表或其他动作的流程不能替代。'
  if(!selection[mode])return ''
  return selection[mode]+'比较标题与简述的证据覆盖，不按顺序直接选首篇。等价来源优先覆盖更多问点的原始依据。区分实际记录、规则与历史案例。'
}

// 只重排本轮已授权的来源卡。四路命中提供线索，不授予可见性，也不淘汰低分项。
export function rankSources(input,hits=[]){
  if(!input.catalog?.length || (input.step && input.step!=='source'))return input
  const tokens=new Set()
  for(const word of String(input.question??'').toLowerCase().match(/[a-z][\w.]*|\d+|[\p{Script=Han}]{2,}/gu)??[]){
    if(/^[a-z0-9]/.test(word))tokens.add(word)
    else for(let i=1;i<word.length;i++)tokens.add(word.slice(i-1,i+1))
  }
  if(!tokens.size)return input
  const recalled=new Set(hits.map(row=>row.path??row.id))
  const ranked=input.catalog.map(card=>{
    const title=String(card.title??'').toLowerCase()
    const summary=String(card.description??card.summary??'').toLowerCase()
    let score=0
    for(const term of tokens){
      const weight=/^[a-z0-9]/.test(term)?3:1
      if(title.includes(term))score+=2*weight
      else if(summary.includes(term))score+=weight
    }
    if(score && recalled.has(card.id))score+=2
    if(score)score+=coverageBonus(input.question??'',title+' '+summary)
    return {card,score}
  })
  return {...input,catalog:ranked.sort((a,b)=>b.score-a.score).map(r=>r.card)}
}

// 只使用卡片中可见的信息。命中不同问点比重复同一主题更有价值。
export function coverageBonus(question,text){
  const parts=question.toLowerCase().split(/[，,；;？?]|以及|并且/).filter(Boolean)
  const content=text.toLowerCase()
  let count=0
  for(const part of parts){
    const words=part.match(/[a-z][\w.]*|[\p{Script=Han}]{2,}/gu)??[]
    const overlap=words.some(word=>/^[a-z]/.test(word)?content.split(/[^\w.]+/).includes(word):
      [...word].slice(1).some((c,i)=>!['什么','如何','哪个','是否','多少','怎么','哪些'].includes(word[i]+c)&&content.includes(word[i]+c)))
    if(overlap)count++
  }
  if(!count)return 0
  const order=/顺序|先后|前应|之前|之后|先报|先做/.test(question) &&
    /先[^。；\n]{1,60}(再|后)|之前|之后|前需|前应|先于/.test(content)
  return (count-1)*4+(order?6:0)
}
