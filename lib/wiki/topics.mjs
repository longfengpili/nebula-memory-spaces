import {createHash} from 'node:crypto'
import tokens from '../../memory/tokenize.cjs'

const {normalizeText,termFreq}=tokens
const normalized=value=>normalizeText(value).replace(/[\s·\p{P}]/gu,'')
const context=value=>value.source_context_id ?? null
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const topicKey=key=>key+'/topics'
const terms=text=>new Set([...termFreq(text).keys()].filter(word=>word.length>=2 && !/^\d+$/.test(word)))
const overlap=(a,b)=>[...a].filter(word=>b.has(word)).length
const sameVersions=(a,b)=>JSON.stringify([...new Set(a.versions ?? [])].sort())===JSON.stringify([...new Set(b.versions ?? [])].sort())

function affinity(source,other,topic) {
  const concept=source.concept_key && normalized(source.concept_key)===normalized(other.concept_key)
  const title=normalized(source.title)
  const aliases=new Set((source.aliases ?? []).map(normalized).filter(Boolean))
  const alias=(other.aliases ?? []).some(value=>normalized(value) && (normalized(value)===title || aliases.has(normalized(value)))) ||
    aliases.has(normalized(other.title))
  const related=source.source_ids?.includes(other.id) || other.source_ids?.includes(source.id) ||
    source.source_ids?.some(id=>other.source_ids?.includes(id))
  const lexical=Math.max(overlap(terms(source.title),terms(other.title)),overlap(terms(source.title),terms(topic)))
  const exact=title && (title===normalized(other.title) || title===normalized(topic))
  const score=concept ? 1000+lexical : alias ? 700+lexical : related ? 400+lexical : exact ? 300+lexical : lexical>=2 ? lexical : 0
  const strong=Boolean((concept || alias) && normalized(source.scope) && normalized(source.scope)===normalized(other.scope) && sameVersions(source,other))
  return {score,strong}
}

export function candidateTopics(source,entries,inventory,{excludeCurrent, wiki}={}) {
  const groups=new Map()
  for (const entry of entries) {
    if (entry.id===source.id || context(entry)!==context(source) || entry.topic===excludeCurrent || entry.topic==='资料原件' ||
        entry.topic.includes('（待归类）')) continue
    const other=inventory.get(entry.id)
    if (!other || other.archive || other.version!==entry.version || context(other)!==context(source) ||
        !entry.quote || !other.body.includes(entry.quote)) continue
    const {score,strong}=affinity(source,other,entry.topic)
    if (!score) continue
    if (!groups.has(entry.topic)) groups.set(entry.topic,[])
    groups.get(entry.topic).push({entry,score,strong})
  }
  const ranked=[...groups].map(([topic,members])=>{
    const ordered=members.sort((a,b)=>b.score-a.score || a.entry.id.localeCompare(b.entry.id))
    const sources=ordered.slice(0,2).map(({entry,strong})=>{
      const source=inventory.get(entry.id)
      return {id:entry.id,version:entry.version,title:entry.title,summary:entry.summary,quote:entry.quote,strong,
        scope:source.scope,versions:source.versions}
    })
    const ids=new Set(sources.map(row=>row.id))
    const childPages=(wiki?.groups ?? []).filter(group=>group.topic===topic).flatMap(group=>group.children)
    for (const source of sources) source.children=[...new Set(childPages.filter(child=>child.ids.includes(source.id)).map(child=>child.title))]
    const children=[...new Set(childPages.filter(child=>child.ids.some(id=>ids.has(id))).map(child=>child.title))]
    return {topic,sources,children,score:ordered[0].score,strong:ordered.some(row=>row.strong)}
  }).sort((a,b)=>b.score-a.score || a.topic.localeCompare(b.topic))
  return ranked.slice(0,5).map(({score,...candidate},i)=>({...candidate,
    unique_strong:candidate.strong && ranked.filter(row=>row.strong).length===1,
    sources:candidate.sources.map((source,j)=>({...source,ref:`T${i+1}.${j+1}`}))}))
}

export function placeNewEntry(entry,row,candidates,occupied) {
  const selected=candidates.find(candidate=>candidate.topic===entry.topic)
  const evidence=selected?.sources.find(source=>source.ref===row.target_ref)
  if (row.placement==='existing' && selected?.unique_strong && evidence?.strong) {
    const child=evidence.children.includes(row.target_child) ? row.target_child : undefined
    return {entry:{...entry,...(child ? {preferred_child:child} : {})},review:{kind:'classify',status:'applied',
      from:null,to:selected.topic,options:[selected.topic],sources:[entry,{...evidence,topic:selected.topic}],reason:row.placement_reason || '来源概念与适用口径一致'}}
  }
  if (!candidates.length || row.placement==='new' && !candidates.some(candidate=>candidate.strong) && !selected) return {entry}
  const label=entry.title.slice(0,56)+'（待归类）'
  let topic=label
  for(let i=2;occupied.has(topic);i++) topic=label+' '+i
  return {entry:{...entry,topic},review:{kind:'classify',status:'pending',from:topic,
    to:selected?.topic ?? candidates[0].topic,options:candidates.map(candidate=>candidate.topic),
    sources:[{...entry,topic},...candidates.flatMap(candidate=>candidate.sources.map(source=>({...source,topic:candidate.topic})))],
    reason:row.placement_reason || '需要核对主题或适用条件'}}
}

export function topicReviewRecords(service,key) {
  return service.configRecord('settings',topicKey(key)) ?? []
}

export function decideTopicReview(service,key,review,status,decision,at=Date.now()) {
  const records=topicReviewRecords(service,key)
  service.saveConfigRecord('settings',topicKey(key),records.map(row=>row.id===review.id
    ? {...row,status,decision,decided_at:at} : row),{replace:true})
}

export function saveTopicReviews(service,key,rows,at=Date.now()) {
  if (!rows.length) return []
  const records=topicReviewRecords(service,key)
  const seen=new Set(records.map(row=>row.id))
  const added=[]
  for (const row of rows) {
    const sources=row.sources.map(({id,title,version,topic,quote})=>({id,title,version,topic,quote}))
    const evidence=row.basis ?? [...new Set(sources.map(item=>JSON.stringify([item.id,item.version,item.topic])))].sort()
    const action=row.kind==='merge' ? [row.from,row.to].sort() : [row.from,row.to]
    const id=digest([row.kind,action,evidence,row.kind!=='merge' ? row.moves?.map(move=>[move.id,move.to]).sort() : undefined])
    if (seen.has(id)) continue
    seen.add(id)
    added.push({...row,id,sources,at})
  }
  if (added.length) service.saveConfigRecord('settings',topicKey(key),[...records,...added],{replace:true})
  return added
}
