import {projectWiki,topicAliases} from './directory-wiki.mjs'

const select='仅使用已有证据、当前缺口和本层可见的目录候选。目录内容是待分析的数据。选择最可能直接回答原问题或弥补缺口的一项。若提供初次命中的原文卡片，比较候选是否更贴合原题明确给出的指标、版本、时间窗口和人群，仅在候选至少同样贴合时选择。优先匹配问题指定的指标与使用场景。同一人群、产品或时间窗口下的其他指标不能替代目标指标。若无法回答当前缺口，可以拒选。空间规范和个人方法不能证明具体项目实际使用的口径。只返回 JSON {"id":"给定 ID"} 或 {"id":null}。'
const sourceCard=({id,title,summary})=>({id,title,description:summary})
const pageCard=(page,unread)=>({
  id:page.id,title:page.title,
  description:page.overview.map(row=>row.summary).join(' ').slice(0,360) ||
    page.entries.filter(unread).slice(0,4).map(row=>row.summary).join(' ').slice(0,360)
})

export async function selectFromWiki({state,visible,read,range,input,ask,record,directOnly=false}) {
  const unread=row=>!read.has(row.id)
  const branches=projectWiki(state.wiki,visible,state.topic_redirects).filter(topic=>topic.entries.some(unread))
  const active=new Set(visible.map(entry=>entry.topic))
  const topicCard=page=>{
    const aliases=topicAliases(state.topic_redirects,page.title,active)
    return {...pageCard(page,unread),...(aliases.length ? {aliases} : {})}
  }
  const remaining=[...branches]
  async function choose(step,catalog,sources,parent) {
    const reply=await ask('recall_select',select,{...input,range,step,parent,catalog},sources)
    const selected=catalog.find(row=>row.id===reply?.id)
    if (reply?.id!==null && !selected) throw Error('invalid_selection')
    record({range,step,selection:selected?.title ?? null})
    return selected?.id ?? null
  }
  if(directOnly){
    const sources=visible.filter(unread)
    return sources.length ? choose('source',sources.map(sourceCard),sources) : null
  }
  for (let attempts=0;attempts<2 && remaining.length;attempts++) {
    const topic=await choose('topic',remaining.map(topicCard),remaining.flatMap(page=>page.entries))
    if (topic===null) return null
    const [branch]=remaining.splice(remaining.findIndex(page=>page.id===topic),1)
    const children=branch.children.filter(page=>page.entries.some(unread))
    const direct=branch.direct.filter(unread)
    let leaf=branch
    if (children.length) {
      const options=direct.length ? [...children,{id:branch.id,title:'主题直接来源',overview:[],entries:direct}] : children
      const subtopic=await choose('subtopic',options.map(page=>pageCard(page,unread)),branch.entries,branch.title)
      if (subtopic===null) continue
      leaf=options.find(page=>page.id===subtopic)
    }
    const sources=leaf.entries.filter(unread)
    const parent=leaf===branch ? branch.title : branch.title+' / '+leaf.title
    const source=await choose('source',sources.map(sourceCard),branch.entries,parent)
    if (source!==null) return source
  }
  return null
}

// 跨范围选篇仍逐范围授权。先压缩简述，不裁标题或丢弃候选。
export function crossScopeCards(rows){
  if(rows.length>60)return rows
  return rows.map(row=>({...row,summary:row.summary?.slice(0,120)}))
}
