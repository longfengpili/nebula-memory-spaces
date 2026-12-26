// 仅评估，不排队、不发送模型请求、不改变命中。
const stop=new Set('数据 分析 口径 计算 报告 结果 确认 使用 需要 如何 这个 那个 现在 项目 指标 规则 说明 问题 方法 是否 统计 哪些 怎么 以及 进行 内容 我们 用户 可以 以上 要求 设计 验证 通过 产品 休闲 麻将 新增 时间 对应 逻辑'.split(' '))
const result=(reason,candidate=false)=>({mode:'shadow',reason,candidate,model_calls:0})
export function evaluateFallback(input,search,loadTree,policy) {
  const query=String(input.query ?? input.q ?? '').trim().toLowerCase()
  if (!input.project_id || !query || input.known_at || input.as_of || input.version || input.updated_after ||
      search.query_analysis?.locked || /[a-z_]\w*\.[a-z_]\w*/.test(query)) return result('protected')
  if (query.length>90 || /^(确认|继续|提交|推送|部署|重新计算|改成|删除|请将|请把|按上|按这)|排版|卡片|提示框|气泡图|数据条|对比图|样式|布局|截图|重启|增添|交付|图表|tooltip|https?:/.test(query))
    return result('operation')
  if (/算下|算一下|分开算|分别算|重新估算|尽可能减少|模拟|测算|预估/.test(query)) return result('calculation')
  const hits=search.hits ?? []
  if (hits.some(h=>h.exact || h.match_quality>=3)) return result('strong')
  if (hits.length && hits.every(h=>h.match_quality==null)) return result('unknown_quality')
  if (!(hits.length ? policy.weak : policy.zero)) return result('disabled')
  const words=new Set()
  for (const part of query.match(/[a-z][a-z0-9_]{2,}|[\u3400-\u9fff]+/g) ?? []) {
    if (/^[a-z]/.test(part)) words.add(part)
    else for (let i=0;i<part.length-1;i++) if (!stop.has(part.slice(i,i+2))) words.add(part.slice(i,i+2))
  }
  if (words.size<4) return result('too_short')
  const tree=loadTree()
  if (!tree.wiki?.length) return result('no_directory')
  const names=new Map(tree.wiki.flatMap(t=>[...t.direct,...t.children.flatMap(c=>c.sources)].map(id=>[id,t.title])))
  const ranked=tree.entries.map(entry=>{
    const title=(entry.title+' '+names.get(entry.id)).toLowerCase()
    const content=title+' '+entry.summary.toLowerCase()
    const keys=[...words].filter(k=>content.includes(k))
    const head=keys.filter(k=>title.includes(k)).length
    return {id:entry.id,n:keys.length,head,score:keys.length+head}
  }).sort((a,b)=>b.score-a.score)
  if (!ranked[0]?.head || ranked[0].n<4 || !(ranked[1]?.n>=4)) return result('low_overlap')
  if (hits.some(h=>h.id===ranked[0].id || (h.path && ranked[0].id.endsWith(JSON.stringify(h.path)+']'))))
    return result('duplicate')
  return result(hits.length?'weak':'zero',true)
}
