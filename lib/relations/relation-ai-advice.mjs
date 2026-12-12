import { createHash } from 'node:crypto'
import { relationCandidateId } from './relation-inspection.mjs'

export function relationAdviceText(value,label,max) {
  if (typeof value !== 'string' || !value.trim() || value.length>max) throw new Error(label+'无效')
  return value.trim()
}

export const relationAiHash = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function adviceSnapshot(scope,endpoints,existing,cross) {
  return relationAiHash([
    scope.workspace_id,scope.project_id,scope.context_id,...endpoints.map(node=>[node.id,node.revision]),existing,
    ...(cross ? [cross.project_id,cross.context_id] : [])
  ])
}

export function revalidateAdvicePair(job,scopeAvailable,readPair) {
  try {
    if (!job.cross && !scopeAvailable()) return null
    const pair = readPair()
    return pair.snapshot===job.snapshot ? pair : null
  } catch (error) {
    if (/原生空间和项目|记忆不可用|多条关系/.test(error.message)) return null
    throw error
  }
}

export function readAdviceQuotes(endpoints,excerpts) {
  const quotes = [relationAdviceText(excerpts?.from,'起点原文摘录',600),
    relationAdviceText(excerpts?.to,'终点原文摘录',600)]
  if (endpoints.some((node,index)=>!node.body.includes(quotes[index]))) {
    throw new Error('AI 建议摘录必须出现在对应记忆原文中')
  }
  return quotes
}

// 调用方已核对操作并确定关系方向，引文与端点采用相同顺序。
export function buildAdviceCandidate(input,endpoints,existing,cross,reason,quotes) {
  const { task,action,type } = input
  const [from,to] = endpoints
  const candidate = { from:from.id,to:to.id,type,workspace_id:input.workspace_id,project_id:input.project_id,
    revisions:{ from:from.revision,to:to.revision }, existing,
    ...(cross ? { cross } : {}),
    evidence:'巡检 Agent 提交了待核对的 AI 建议',
    ai:{ task,action,reason,context_id:input.context_id,quotes:{ from:quotes[0],to:quotes[1] } } }
  candidate.id = relationCandidateId(candidate,action==='keep' || action==='remove' ? action : undefined)
  return candidate
}
