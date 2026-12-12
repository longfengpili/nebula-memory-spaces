import { createHash } from 'node:crypto'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fingerprint=rows=>digest(rows.map(({id,version,title,topic,summary,quote,source_context_id,evidence_quotes,preferred_child})=>
  [id,version,title,topic,summary,quote,source_context_id ?? null,...(evidence_quotes ? [evidence_quotes] : []),
    ...(preferred_child ? [{preferred_child}] : [])]))
const validText=(value,limit)=>typeof value==='string' && value.trim() && value.length<=limit

function sourceGroups(entries) {
  const groups=new Map()
  for (const row of entries) {
    const key=JSON.stringify([row.topic,row.source_context_id ?? null])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(row)
  }
  return [...groups.values()].flatMap(rows=>{
    const sorted=rows.sort((a,b)=>a.id.localeCompare(b.id))
    const chunks=[]
    for (let i=0;i<sorted.length;i+=16) chunks.push(sorted.slice(i,i+16))
    return chunks
  })
}

function knowledgePage(value,allowed) {
  if (!validText(value?.summary,480) || !Array.isArray(value.ids) || !value.ids.length ||
      value.ids.some(id=>!allowed.has(id)) || new Set(value.ids).size!==value.ids.length) {
    throw new Error('目录知识页引用无法核验')
  }
  return {summary:value.summary.trim(),ids:value.ids}
}

function keepPreferredChildren(rows,children) {
  const preferred=rows.filter(row=>row.preferred_child)
  if (!preferred.length) return children
  const target=new Map(preferred.map(row=>[row.id,row.preferred_child]))
  for (const child of children) {
    const ids=child.ids.filter(id=>!target.has(id) || target.get(id)===child.title)
    if (ids.length!==child.ids.length) {
      child.ids=ids
      if (ids.length) child.summary=rows.find(row=>row.id===ids[0]).summary
    }
  }
  for (const row of preferred) {
    const child=children.find(item=>item.title===row.preferred_child)
    if (!child) children.push({title:row.preferred_child,summary:row.summary,ids:[row.id]})
    else if (!child.ids.includes(row.id)) child.ids.push(row.id)
  }
  return children.filter(child=>child.ids.length)
}

// 每组绑定同一业务目录和完整来源版本。摘要可能依赖任何输入，因此必须整组可见。
export async function compileWiki(entries,previous,generate) {
  const saved=new Map((previous?.groups ?? []).map(group=>[group.fingerprint,group]))
  const groups=[]
  for (const rows of sourceGroups(entries)) {
    const version=fingerprint(rows)
    const prior=saved.get(version)
    if (prior) {
      groups.push(prior)
      continue
    }
    const {topic}=rows[0]
    const sources=rows.map(({id,title,summary,quote,evidence_quotes})=>({id,title,summary,quote,
      ...(evidence_quotes ? {evidence_quotes} : {})}))
    const ids=sources.map(row=>row.id)
    if (rows.length===1) {
      groups.push({topic,fingerprint:version,ids,overview:{summary:rows[0].summary,ids},children:keepPreferredChildren(rows,[])})
      continue
    }
    const reply=await generate({topic,sources})
    const allowed=new Set(ids)
    const overview=knowledgePage(reply?.overview,allowed)
    if (!Array.isArray(reply.children) || reply.children.length>8) throw new Error('目录子主题无效')
    const children=reply.children.map(page=>{
      if (!validText(page?.title,64)) throw new Error('目录子主题无效')
      return {title:page.title.trim(),...knowledgePage(page,allowed)}
    })
    if (new Set(children.map(row=>row.title)).size!==children.length) throw new Error('目录子主题重复')
    groups.push({topic,fingerprint:version,ids,overview,children:keepPreferredChildren(rows,children)})
  }
  return {schema:1,groups}
}

export function currentWiki(wiki,entries) {
  if (wiki?.schema!==1) return null
  const current=new Map(entries.map(row=>[row.id,row]))
  const groups=wiki.groups.filter(group=>{
    const rows=group.ids.map(id=>current.get(id))
    return rows.every(row=>row?.topic===group.topic) && fingerprint(rows)===group.fingerprint
  })
  return {schema:1,groups}
}

export function topicAliases(redirects,title,active) {
  return Object.keys(redirects ?? {}).filter(alias=>{
    if (active.has(alias)) return false
    const visited=new Set()
    let target=alias
    while(Object.hasOwn(redirects,target) && !visited.has(target)) {
      visited.add(target)
      target=redirects[target]
    }
    return target===title
  })
}

// 仅用调用方可见的当前条目构建索引。巡检更新后也可以在重建期间直接定位到条目。
export function projectWiki(wiki,entries,redirects) {
  const branches=new Map()
  const byId=new Map(entries.map(row=>[row.id,row]))
  const contexts=new Map()
  for (const row of entries) {
    if (!branches.has(row.topic)) branches.set(row.topic,{id:digest([row.topic]),title:row.topic,overview:[],children:[],direct:[],entries:[]})
    branches.get(row.topic).entries.push(row)
    if (!contexts.has(row.topic)) contexts.set(row.topic,new Set())
    contexts.get(row.topic).add(row.source_context_id ?? null)
  }
  if (entries.some(row=>row.related_topics?.length)) {
    const active=new Set(branches.keys())
    const aliases=new Map([...active].flatMap(title=>topicAliases(redirects,title,active).map(alias=>[alias,title])))
    for (const row of entries) {
      const linked=new Set((row.related_topics ?? []).map(topic=>aliases.get(topic) ?? topic))
      for (const topic of linked) {
        if (topic!==row.topic && contexts.get(topic)?.has(row.source_context_id ?? null)) branches.get(topic).entries.push(row)
      }
    }
  }
  for (const group of currentWiki(wiki,entries)?.groups ?? []) {
    const branch=branches.get(group.topic)
    branch.overview.push(group.overview)
    for (const child of group.children) {
      const id=digest([group.topic,child.title])
      let page=branch.children.find(item=>item.id===id)
      if (!page) {
        page={id,title:child.title,overview:[],entries:[]}
        branch.children.push(page)
      }
      page.overview.push({summary:child.summary,ids:child.ids})
      for (const source of child.ids) {
        if (!page.entries.some(row=>row.id===source)) page.entries.push(byId.get(source))
      }
    }
  }
  return [...branches.values()].map(branch=>{
    const covered=new Set(branch.children.flatMap(child=>child.entries.map(row=>row.id)))
    branch.direct=branch.entries.filter(row=>!covered.has(row.id))
    return branch
  })
}
