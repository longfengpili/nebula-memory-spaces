import {reviewQueue,reviewDetail,reviewIdentity} from './review-resources.mjs'
import {smartDescription,undoDescription} from '../recall/description-queue.mjs'
import {wikiBusy} from '../wiki/directory-inspection.mjs'
import {relationAction,undoRelation,wikiAction,undoWiki} from './smart-actions.mjs'
import {kinds,modes,setMode,ledger,record,overview} from './smart-ledger.mjs'

const actions={relation:relationAction,wiki:wikiAction,description:smartDescription}

// 只从服务端当前队列领取。一次一条事务，重新验证，不接受客户端传来的正文、类型或审核结论。
export function runSmartReviews(service,limit=5){
  const settings=modes(service),results=[]
  for(const kind of kinds){
    if(settings[kind]!=='smart'||kind==='wiki'&&wikiBusy(service))continue
    const db=ledger(service)
    const seen=db.prepare('SELECT 1 FROM smart_reviews WHERE kind=? AND item=?')
    const rows=reviewQueue(service,{kind,status:'pending'},true).items
    let count=0
    for(const row of rows){
      if(count>=limit)break
      if(seen.get(kind,row.review_id)||row.description_review?.manual_only)continue
      try{
        const status=service.database.transaction(()=>{
          if(modes(service)[kind]!=='smart'||seen.get(kind,row.review_id))return
          const detail=reviewDetail(service,{review_id:row.review_id},true)
          if(detail.review_state!=='pending')return
          const result=actions[kind](service,detail)
          record(service,row,result)
          return result.status??'accepted'
        })
        if(status)results.push({kind,status})
      }catch(error){
        if(!seen.get(kind,row.review_id)){
          record(service,row,{status:'failed',reason:'复验失败，已留给人工处理',evidence:{error:error.message.slice(0,160)}})
          results.push({kind,status:'failed'})
        }
      }
      count++
    }
  }
  return results
}

export function manageSmartReviews(service,input,actor){
  if(actor?.isAdmin!==true||!service.database)throw Error('仅管理员可管理智能审核')
  return service.database.transaction(()=>{
    if(input.undo!==undefined){
      if(!Number.isSafeInteger(input.undo)||input.kind!==undefined)throw Error('撤销编号无效')
      const db=ledger(service),row=db.prepare("SELECT * FROM smart_reviews WHERE seq=? AND status='accepted' AND undone IS NULL").get(input.undo)
      if(!row)throw Error('审核记录不可撤销或已撤销')
      const {type,item}=reviewIdentity({review_id:row.item})
      if(type!==row.kind||type==='wiki'&&wikiBusy(service))throw Error('请稍后刷新重试')
      const snapshot=JSON.parse(row.snapshot)
      if(type==='wiki')undoWiki(service,item,snapshot,JSON.parse(row.evidence))
      else if(type==='relation')undoRelation(service,item,snapshot,actor)
      else if(type==='description')undoDescription(service,snapshot)
      else throw Error('未知审核类型')
      db.prepare('UPDATE smart_reviews SET undone=?,actor=? WHERE seq=?').run(Date.now(),actor.actor_name,row.seq)
    }else setMode(service,input)
    return overview(service)
  })
}
