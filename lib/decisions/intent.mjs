// Classify explicit instructions only. A fact about this report is not a preference.
export function memoryIntent(text){
  if(typeof text!=='string'||!text.trim())throw Error('请提供待判断的要求')
  const s=text.trim()
  if(/^(?:请)?(?:不要记住|不用记住|不要保存|不入库|不要收录)/u.test(s))return 'private'
  if(/^(?:请)?(?:仅限?|只限?)?(?:本次|这次|本轮|当前任务|这一次)(?:的?(?:周报|报告|月报|日报|分析|任务))?[，, ]*(?:有效|使用|请|只|仅|临时|不要|不用|按|用|先|改|不|写|输出|给|需要)/u.test(s))return 'task'
  if(/^(?:请记住|以后|今后|从今以后|始终|默认都|所有报告统一|每次都|长期使用)/u.test(s))return 'preference'
  return 'knowledge'
}

export function guardCapture(candidate){
  const intent=memoryIntent(candidate.definition)
  if(intent!=='knowledge')throw Error(intent==='preference'?'长期要求请确认适用层级后维护画像':'临时或禁止保存的要求不能自动收录')
}
