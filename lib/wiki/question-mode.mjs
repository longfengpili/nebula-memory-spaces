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
  return selection[questionMode(query,proposed)]??''
}
