import {reviewEvents} from '../team/team-provenance.mjs'
import {requireReviewAdmin} from '../team/team-member-review.mjs'
import {remedies,resolutionPin,resolveDefinition} from './definition-decisions.mjs'
import {scopeKeys,typedReviewId} from './review-id.mjs'
import { personalReviews, decidePersonal } from '../team/team-personal-review.mjs'
import { manualRevisionReviews, decideManualRevision, decideMemoryMerge } from './manual-memory-revisions.mjs'
import { decideProfileConversion, profileConversionReviews } from '../profiles/profile-conversion.mjs'

import { maintenanceReviewTypes, maintenanceReviews, decideMaintenanceReview } from './maintenance-reviews.mjs'

const types = ['personal','promotion','profile','workspace','project','conflict','relation',...maintenanceReviewTypes]
const isMaintenanceReview = type=>maintenanceReviewTypes.includes(type)
// 仅在已验证的管理员读取入口使用。此能力不参与任何写入判断。
const reader = Symbol('review-reader')
const canReadAll = access => access===true || access===reader
const requirePanel = panel=>{
  if (panel!==true) throw Object.assign(new Error('请在星域网页审核此类记录'),{httpStatus:403})
}
const states = ['pending','confirmed','rejected','review_failed','superseded']
export {typedReviewId}

export function reviewIdentity(input) {
  const match = /^([a-z]+):([A-Za-z0-9_-]+)$/.exec(input.review_id)
  if (!match || !types.includes(match[1])) throw new Error('审核编号无效')
  let key
  try { key = JSON.parse(Buffer.from(match[2],'base64url')) } catch { throw new Error('审核编号无效') }
  if (!Array.isArray(key) || key.length!==4 || !key[3] ||
      key.some(value=>value!==null && typeof value!=='string')) throw new Error('审核编号无效')
  const item = Object.fromEntries([...scopeKeys,'id'].map((name,index)=>[name,key[index]]))
  if (typedReviewId(match[1],item)!==input.review_id) throw new Error('审核编号无效')
  for (const name of [...scopeKeys,'id']) {
    if (input[name] !== undefined && (input[name] || null)!==item[name]) throw new Error('审核编号与请求范围不一致')
  }
  return {type:match[1],item}
}

const itemType = item => item.profile_conversion && item.level==='personal' ? 'personal' :
  ['profile','promotion'].includes(item.kind) ? item.kind : item.level==='company' ? 'workspace' :
  item.requires_conflict_review || item.conflict_decision ? 'conflict' : 'project'

function describe(type,item,panel) {
  let allowed_actions = []
  const state = item.review_state ?? item.status
  const panelRequired = item.profile_conversion || item.manual_revision_review || ['personal','profile','workspace','promotion',...maintenanceReviewTypes].includes(type)
  if (panel!==reader && (state==='pending' || type==='relation' && state==='deferred') && (!panelRequired || panel)) {
    if (type==='conflict') allowed_actions = [item.merge_source ? 'merge' : 'coexist',...(item.replace_available ? ['replace'] : []),'reject']
    else if (type==='project' || type==='personal') allowed_actions = ['confirm','reject']
    else if (type==='relation') allowed_actions = ['confirm','reject','defer']
    else if (isMaintenanceReview(type)) allowed_actions = ['accept','reject']
    else allowed_actions = ['PASS','FAIL']
  }
  if(panel!==reader && type==='relation' && item.ai?.finding==='conflict' && item.endpoints?.length===2 && state!=='rejected' && !item.resolution?.closed){
    item={...item,resolution_pin:resolutionPin(item)}
    allowed_actions=[...allowed_actions,...remedies]
  }
  return {...item,review_type:type,review_id:typedReviewId(type,item),review_state:state,allowed_actions,
    permissions:{read:true,decide:allowed_actions.length>0,requires_web:panelRequired}}
}

export function reviewQueue(service,input,panel) {
  const {kind,status='pending',workspace_id,project_id,context_id} = input
  if (kind && !types.includes(kind)) throw new Error('审核类型无效')
  if (context_id && (!project_id || !workspace_id)) throw new Error('目录筛选缺少空间或项目')
  const items = []
  const errors = {}
  if (isMaintenanceReview(kind) && !canReadAll(panel)) requirePanel(panel)
  if (canReadAll(panel) && states.includes(status)) {
    for (const type of maintenanceReviewTypes) {
      if (kind && kind!==type) continue
      try { items.push(...maintenanceReviews(service,type,{...input,status}).map(item=>describe(type,item,panel))) }
      catch (error) {
        if (kind) throw error
        errors[type]='暂时无法读取此类审核记录，请刷新重试。'
      }
    }
  }
  if (!isMaintenanceReview(kind) && states.includes(status) && kind!=='relation') {
    items.push(...profileConversionReviews(service,{status,workspace_id,project_id,context_id,kind})
      .map(item=>describe(itemType(item),item,panel)))
  }
  if ((!kind || kind==='personal') && !workspace_id && !project_id) {
    items.push(...personalReviews(service,{status}).map(item=>describe('personal',item,panel)))
  }
  if (kind!=='relation' && !isMaintenanceReview(kind)) {
    if (!states.includes(status)) throw new Error('审核状态无效')
    if (!kind || kind==='conflict') for (const item of manualRevisionReviews(service,{status,workspace_id,project_id,context_id})) {
      items.push(describe('conflict',item,panel))
    }
    for (const item of service.memoryReviewQueue({workspace_id,project_id,kind,status}).items) {
      const type = itemType(item)
      if ((!kind || kind===type) && (!context_id || context_id===item.context_id)) items.push(describe(type,item,panel))
    }
  }
  if ((!kind || kind==='relation') && !context_id) {
    const maintenance = service.database?.relationMaintenance
    const scope = {workspace_id,project_id}
    if (kind==='relation' && status==='all') {
      if (!maintenance) throw new Error('关系维护需要 SQLite')
      for (const row of maintenance.list(scope)) items.push(describe('relation',row,panel))
    } else if (status==='pending' && maintenance) {
      const queued=maintenance.queue({...scope,kind:'candidates'})
      for (const row of queued) items.push(describe('relation',row,panel))
      // A changed source can make the original relation proposal stale. Keep the dispute reachable.
      if(canReadAll(panel)){
        const open=maintenance.database.db.prepare(`SELECT payload FROM candidates WHERE dataset=?
          AND status IN ('pending','deferred','confirmed','stale') AND json_extract(payload,'$.ai.finding')='conflict'
          AND coalesce(json_extract(payload,'$.resolution.closed'),0)=0
          AND (? IS NULL OR workspace_id=?) AND (? IS NULL OR project_id=?)`)
          .all(maintenance.log.dataset,workspace_id??null,workspace_id??null,project_id??null,project_id??null)
        for(const {payload} of open){
          const c=JSON.parse(payload)
          if(queued.some(q=>q.id===c.id)) continue
          const row=maintenance.detail(c)
          if(row.endpoints?.length===2) items.push(describe('relation',{id:c.id,workspace_id:c.workspace_id,
            project_id:c.project_id,status:'pending',type:c.type,finding:'conflict',titles:row.endpoints.map(e=>e.title)},panel))
        }
      }
    } else if (kind==='relation' && status!=='pending') throw new Error('关系审核按 pending 或指定项目的 all 查询')
  }
  if (isMaintenanceReview(kind) && !states.includes(status)) throw new Error('审核状态无效')
  const {offset,limit}=input
  const response=Object.keys(errors).length ? {errors} : {}
  if (panel===reader) {
    response.total=items.length
    response.counts={}
    for(const {review_type:type} of items) response.counts[type]=(response.counts[type]??0)+1
    // 网页单独请求巡检问题。这些问题没有审核编号，不伪装成可裁定的候选。
    if ((!kind || kind==='relation') && !context_id && status==='pending' && service.database?.relationMaintenance) {
      try {
        response.issues=service.database.relationMaintenance.queue({workspace_id,project_id,kind:'issues'})
        if(response.issues.length) response.counts.relation=(response.counts.relation??0)+response.issues.length
        response.queue_total=items.length+response.issues.length
      } catch { response.errors={...errors,issues:'未能读取巡检问题'} }
    } else response.queue_total=items.length
  }
  if (offset===undefined && limit===undefined) return {...response,items}
  if (!/^\d{1,8}$/.test(offset ?? '0') || !/^(?:[1-9]|[1-9]\d|100)$/.test(limit ?? '50')) throw new Error('审核分页参数无效')
  const start=Number(offset ?? 0)
  return {...response,total:items.length,items:items.slice(start,start+Number(limit ?? 50))}
}

export function reviewDetail(service,input,panel) {
  const {type,item} = reviewIdentity(input)
  if (isMaintenanceReview(type)) {
    if (!canReadAll(panel)) requirePanel(panel)
    const row=maintenanceReviews(service,type,item).find(row=>typedReviewId(type,row)===input.review_id)
    if (row) return describe(type,row,panel)
    throw new Error('找不到当前范围的审核记录')
  }
  const [conversion]=profileConversionReviews(service,{...item,kind:type})
  if (conversion && typedReviewId(type,conversion)===input.review_id) return describe(type,conversion,panel)
  if (type==='personal') {
    const row=personalReviews(service,item)[0]
    if(row && typedReviewId(type,row)===input.review_id) return describe(type,row,panel)
    throw new Error('找不到个人候选')
  }
  if (type==='conflict') {
    const row=manualRevisionReviews(service,{id:item.id})[0]
    if (row && typedReviewId(type,row)===input.review_id) return describe(type,row,panel)
  }
  if (type==='relation') {
    if (!service.database?.relationMaintenance) throw new Error('关系维护需要 SQLite')
    const row = service.database.relationMaintenance.detail(item)
    if (typedReviewId(type,row)===input.review_id) return describe(type,row,panel)
  } else {
    const workspace = item.workspace_id ? service.workspace(item.workspace_id) : null
    let rows = []
    if (type==='promotion' && service.promotionRecommendations) {
      for (const status of states) {
        rows = service.promotionRecommendations.reviews(workspace,item.project_id,status,item.id)
        if (rows.length) break
      }
    } else if (type==='profile' && service.profileRecommendations) {
      const recommendations = service.profileRecommendations
      for (const status of states) {
        rows = recommendations.reviews(workspace,item.project_id,status,item.id)
        if (rows.length) break
      }
    } else if (workspace?.storage==='native') {
      const record = service.native.load(item.workspace_id).items.find(row=>row.id===item.id)
      if (record) rows = service.memoryReviewItems(workspace,item.project_id,record.superseded_by?'superseded':record.status)
    }
    const row = rows.find(row=>itemType(row)===type && typedReviewId(type,row)===input.review_id)
    if (row) return describe(type,row,panel)
  }
  throw new Error('找不到当前范围的审核记录')
}

export function reviewSource(service,input,panel) {
  const row = reviewDetail(service,input,panel)
  if (row.review_type==='wiki') return {files:[],sources:row.sources}
  if (row.review_type==='description') return {files:[],source_id:row.source_id,quote:row.description_review.review.quote}
  if (row.profile_conversion) return {files:[],source_profile:row.source_profile}
  if (row.review_type==='personal') return {files:[],matches:row.matches}
  if (row.review_type==='promotion') return {sources:row.sources,files:[]}
  if (row.review_type==='profile') return {source_id:row.source_id,definition:row.definition,quote:row.quote,files:[]}
  if (row.review_type==='relation') return {endpoints:row.endpoints ?? [],files:[]}
  if (row.manual_revision_review) return {files:[]}
  return service.memoryReviewArchive(row)
}

export function readReviewResource(service,operation,input) {
  if (operation==='reviews') return reviewQueue(service,input,reader)
  if (operation==='review-source') return reviewSource(service,input,reader)
  if (operation==='review-detail') {
    const detail=reviewDetail(service,input,reader)
    return {...detail,review_events:reviewEvents(service.database,detail.review_id)}
  }
  throw Object.assign(new Error('审核查询仅支持读取'),{httpStatus:403})
}

export function reviewDecision(service,input,panel,actor) {
  requireReviewAdmin(actor)
  const {type,item} = reviewIdentity(input)
  if (isMaintenanceReview(type)) {
    requirePanel(panel)
    const row=reviewDetail(service,input,panel)
    if (!row.allowed_actions.includes(input.decision)) throw new Error('建议已处理或来源已变化，请刷新队列')
    return decideMaintenanceReview(service,type,item,input,actor)
  }
  if (['personal','profile','workspace','promotion'].includes(type) && !panel) {
    throw Object.assign(new Error('请在星域网页审核此类记录'),{httpStatus:403})
  }
  const row = reviewDetail(service,input,panel)
  if (row.profile_conversion && !panel) throw Object.assign(new Error('请在星域网页审核画像转换'),{httpStatus:403})
  const args = {...input,...item}
  // Completed decisions can only repeat the same outcome. The storage handler
  // verifies the original title, evidence, reviewer channel and other inputs.
  const completed = type==='relation' ? {confirmed:'confirm',rejected:'reject'} :
    ['workspace','profile','promotion'].includes(type) ? {confirmed:'PASS',rejected:'FAIL',review_failed:'FAIL'} :
    type==='conflict' ? {[row.review_state]:row.conflict_decision} : {confirmed:'confirm',rejected:'reject'}
  const replay = !['pending','deferred','superseded','stale'].includes(row.review_state) &&
    typeof args.decision==='string' && completed[row.review_state]===args.decision
  if (!row.allowed_actions.includes(args.decision) && !replay) throw new Error('当前审核记录不允许此决定')
  if(type==='relation' && remedies.includes(args.decision)) {
    return resolveDefinition(service,{...args,reviewer:actor.actor_name})
  }
  if (row.profile_conversion) return decideProfileConversion(service,args)
  if (type==='personal') return decidePersonal(service,args)
  if (row.merge_source) {
    if (!panel) throw Object.assign(new Error('请在星域网页审核记忆合并'),{httpStatus:403})
    return decideMemoryMerge(service,args)
  }
  if (row.manual_revision_review) return decideManualRevision(service,args)
  if (type==='promotion') return service.promotionRecommendations.review(args)
  if (type==='profile') return service.profileRecommendations.review({...args,workspace_id:item.workspace_id ?? '',layer:row.profile_layer})
  if (type==='relation') return service.database.relationMaintenance.review(args)
  if (type==='workspace') return service.memoryReviewDecision(args)
  if (type==='project' && args.decision==='confirm') delete args.decision
  const {workspace_id,project_id,context_id} = item
  return {scope:{workspace_id,project_id,context_id},result:service.workflow(type==='project'?'confirm':'resolve-conflict',args)}
}
