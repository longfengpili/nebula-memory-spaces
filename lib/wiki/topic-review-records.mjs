import {createHash} from 'node:crypto'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const topicKey=key=>key+'/topics'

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
