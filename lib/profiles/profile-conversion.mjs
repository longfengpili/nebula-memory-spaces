import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { comparePersonalCapture } from '../delivery/capture-comparison.mjs'

export const profileConversionSchema = `
  CREATE TABLE IF NOT EXISTS profile_memory_conversions (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(entry_id),
    source_revision TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','published','reused','rejected','review_failed')),
    memory_id TEXT,
    value TEXT NOT NULL CHECK(json_valid(value)),
    UNIQUE(profile_id, source_revision)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS profile_conversion_memory ON profile_memory_conversions(memory_id) WHERE memory_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS profile_conversion_status ON profile_memory_conversions(status);
`

const read = row=>row && {...JSON.parse(row.value),id:row.id,profile_id:row.profile_id,
  source_revision:row.source_revision,status:row.status,memory_id:row.memory_id}
const level = layer=>layer==='workspace' ? 'company' : layer
const normalize = value=>String(value ?? '').normalize('NFKC').replace(/\s+/gu,' ').trim()
const same = (a,b)=>normalize(a)===normalize(b)
const sameMarkdown = (a,b)=>a.replace(/\r\n/g,'\n')===b.replace(/\r\n/g,'\n')
const targets = value=>({target_scope:value.target_scope ?? 'selected_projects',targets:[...(value.targets ?? [])].sort()})
const catalogId = (workspace,id)=>'business:'+JSON.stringify([workspace ?? 'personal',(workspace ? 'native/' : 'personal/')+id])

function sourceVersion(service, conversion) {
  const source=service.authoredProfileRevisions(conversion.profile_id).revisions.find(item=>item.revision===conversion.source_revision)
  if (!source) throw new Error('找不到发起转换时的画像修订')
  return source
}

function scopeOf(profile) {
  return {workspace_id:profile.workspace_id ?? null,project_id:profile.project_id ?? null,context_id:profile.context_id ?? null}
}

function comparison(service, conversion, source) {
  const {layer,workspace_id,project_id,context_id,concept_key}=conversion
  if (layer==='personal') {
    const result=comparePersonalCapture(service,{scope:'personal',title:source.title,definition:source.text})
    const match=result.matches.find(item=>item.id===result.target_id)
    const existing=result.status==='reuse' && match.title===source.title && sameMarkdown(source.text,match.definition) ? match.id : null
    return {existing,matches:!existing && result.status!=='new' ? result.matches : []}
  }
  const workspace=layer==='workspace'
  const published = new Set(service.native.overviewPages(workspace_id,project_id,{withBody:false}).map(page=>page.path))
  const rows=workspace ? service.database.workspaceLevelEntries(workspace_id) :
    service.database.recordsInProject(workspace_id,project_id,context_id,true)
  let existing=null
  const matches=[]
  for (const row of rows) {
    const record=workspace ? {...row.record,title:row.title,definition:row.body} : row
    if (!published.has('native/'+record.id) ||
        (!workspace && context_id && record.context_id && record.context_id!==context_id)) continue
    const sameScope=workspace ? isDeepStrictEqual(targets(record),targets(source)) : record.context_id===context_id
    const sameText=source.title===record.title && sameMarkdown(source.text,record.definition)
    if (sameScope && sameText && same(record.scope,application(conversion,source)) &&
        !row.retrieval_annotations && !record.versions?.length && !record.validity) {
      existing ??= catalogId(workspace_id,record.id)
    } else if (same(source.title,record.title) || record.concept_key===concept_key) {
      matches.push({id:record.id,title:record.title,scope:record.scope,definition:record.definition,context_id:record.context_id})
    }
  }
  return {existing:matches.length ? null : existing,matches}
}

function application(conversion, source) {
  if (conversion.layer==='project') return conversion.context_id ? '当前项目 · 仅适用目录 '+conversion.context_id : '当前项目'
  if (conversion.layer==='personal') return '个人知识'
  return {all_projects:'空间内全部项目',all_products:'空间内全部产品',selected_projects:'空间内指定项目'}[source.target_scope]
}

function publish(service, conversion, source, existing, proof) {
  const {database}=service
  const {workspace_id,project_id,context_id,layer,concept_key,profile_id,source_revision,id}=conversion
  const cap = service.authoredProfileRecord(profile_id)
  service.profileWriteScope({layer,workspace_id,project_id,context_id})
  const range = layer==='workspace' ? service.profileTarget(workspace_id,source) : {}
  const at=new Date().toISOString()
  const entry={id,level:level(layer),title:source.title,definition:source.text,scope:application(conversion,source),
    concept_key,confirmed_at:at,created_at:conversion.created_at,confirmation_ref:proof || '用户确认将画像转为同层记忆',
    publication_mode:'profile_conversion'}
  let memory_id=existing
  if (!memory_id) {
    if (layer==='personal') {
      memory_id=service.sourceArchive.savePersonalKnowledge({title:source.title,text:source.text},{origin:'profile_conversion'}).id
    } else {
      const state=service.native.load(workspace_id)
      state.items.push({...entry,...range,project_id,context_id,status:'confirmed',
        submission_source:'profile_conversion',sources:[]})
      service.native.save(workspace_id,state)
      memory_id=catalogId(workspace_id,id)
    }
  }
  const latest=service.authoredProfileRevisions(cap.id).revisions[0]
  let profile_state='changed'
  let disabled_revision
  if (latest.revision===source_revision) {
    disabled_revision=latest.enabled ? service.updateAuthoredProfile({profile_id,expected_revision:source_revision,enabled:false}).revision : latest.revision
    profile_state='disabled'
  }
  return {...conversion,status:existing?'reused':'published',memory_id,profile_state,disabled_revision,decided_at:at}
}

function persist(service, {id,profile_id,source_revision,status,memory_id,...value}) {
  service.database.db.prepare(`INSERT INTO profile_memory_conversions VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,memory_id=excluded.memory_id,value=excluded.value`)
    .run(id,profile_id,source_revision,status,memory_id ?? null,JSON.stringify(value))
}

function type(conversion) {
  return {personal:'personal',workspace:'workspace',project:'conflict'}[conversion.layer]
}

function receipt(conversion) {
  const {id,profile_id,source_revision,revision_number,status,memory_id,profile_state,disabled_revision}=conversion
  const key=[conversion.workspace_id,conversion.project_id,conversion.context_id,id]
  const review_id=conversion.review_required ? type(conversion)+':'+Buffer.from(JSON.stringify(key)).toString('base64url') : undefined
  return {id,profile_id,source_revision,revision_number,status,memory_id,profile_state,disabled_revision,review_id,...scopeOf(conversion)}
}

export function convertProfile(service, input) {
  const {profile_id,expected_revision,confirm}=input
  if (!service.database || confirm!==true || typeof profile_id!=='string' || typeof expected_revision!=='string' ||
      Object.keys(input).some(field=>!['profile_id','expected_revision','confirm'].includes(field))) {
    throw new Error('须确认转换当前版本的文本画像')
  }
  return service.database.transaction(()=>{
    const existing=read(service.database.db.prepare(`SELECT * FROM profile_memory_conversions WHERE profile_id=? AND
      (source_revision=? OR json_extract(value,'$.disabled_revision')=?) ORDER BY rowid DESC LIMIT 1`)
      .get(profile_id,expected_revision,expected_revision))
    if (existing) return receipt(existing)
    const profile=service.authoredProfileRecord(profile_id)
    const layer=profile.owner_level
    const scope=scopeOf(profile)
    service.profileWriteScope({layer,...scope})
    const source=service.authoredProfileRevisions(profile_id).revisions[0]
    if (source.revision!==expected_revision) throw new Error('画像已更新，请重新读取后再转换')
    const draft={id:randomUUID(),profile_id,source_revision:source.revision,revision_number:source.revision_number,
      layer,...scope,concept_key:profile.concept_key || 'profile-'+profile_id,created_at:new Date().toISOString(),status:'pending'}
    const found=comparison(service,draft,source)
    const result=layer==='workspace' || found.matches.length ? {...draft,review_required:true,matches:found.matches} :
      publish(service,draft,source,found.existing)
    persist(service,result)
    return receipt(result)
  })
}

export function profileConversionReceipts(service, ids) {
  if (!service.database || !ids.length) return new Map()
  const rows=service.database.db.prepare('SELECT * FROM profile_memory_conversions WHERE profile_id IN (SELECT value FROM json_each(?)) ORDER BY rowid')
    .all(JSON.stringify(ids))
  return new Map(rows.map(row=>[row.profile_id,receipt(read(row))]))
}

export function profileConversionSources(service, memoryId) {
  if (!service.database) return {}
  const rows=service.database.db.prepare('SELECT * FROM profile_memory_conversions WHERE memory_id=? ORDER BY rowid').all(memoryId)
  return rows.length ? {profile_sources:rows.map(row=>{
    const conversion=read(row)
    return {profile_id:conversion.profile_id,revision_number:conversion.revision_number,title:sourceVersion(service,conversion).title}
  })} : {}
}

function conflictRevision(matches) {
  // 审核依据包含页面展示的完整口径，查询顺序不影响审核。
  const rows=matches.map(({id,title,definition,scope,context_id})=>[id,title,definition,scope,context_id])
  rows.sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0)
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}

function reviewRow(service, conversion) {
  const source=sourceVersion(service,conversion)
  const {layer,workspace_id,project_id,context_id,id,created_at,matches,decision,evidence_ref,decided_at}=conversion
  const review_state=['published','reused'].includes(conversion.status)?'confirmed':conversion.status
  const draft=review_state==='pending' ? comparison(service,conversion,source).matches : matches
  return {id,workspace_id,project_id,context_id,level:level(layer),title:source.title,definition:source.text,
    scope:application(conversion,source),created_at,status:review_state,profile_conversion:true,review_state,
    source_profile:{profile_id:conversion.profile_id,revision_number:conversion.revision_number,title:source.title},
    ...(layer==='project'?{requires_conflict_review:true,conflicts:draft,replace_available:false,conflict_decision:decision}:{}),
    ...(layer==='project' && review_state==='pending'?{conflict_revision:conflictRevision(draft)}:{}),
    ...(layer==='personal'?{matches:draft}:{}),
    ...(decision ? {reviews:[{decision,evidence_ref,at:decided_at,channel:'web'}]}:{}),
    ...(conversion.memory_id?{memory_id:conversion.memory_id}: {})}
}

export function profileConversionReviews(service, {id,status,workspace_id,project_id,context_id,kind}) {
  if (!service.database) return []
  const db=service.database.db
  const rows=id ? db.prepare('SELECT * FROM profile_memory_conversions WHERE id=? AND json_extract(value,\'$.review_required\')=1').all(id) :
    db.prepare(`SELECT * FROM profile_memory_conversions WHERE status IN (?,?) AND json_extract(value,'$.review_required')=1`)
      .all(status==='confirmed'?'published':status,status==='confirmed'?'reused':status)
  return rows.map(read).filter(item=>(!workspace_id || item.workspace_id===workspace_id) &&
    (!project_id || item.project_id===project_id) && (!context_id || item.context_id===context_id) && (!kind || type(item)===kind))
    .map(item=>reviewRow(service,item))
}

export function decideProfileConversion(service, input) {
  return service.database.transaction(()=>{
    const conversion=read(service.database.db.prepare('SELECT * FROM profile_memory_conversions WHERE id=?').get(input.id))
    const {layer}=conversion
    const {decision}=input
    if (conversion.status!=='pending') {
      if (conversion.decision!==decision) throw new Error('本次转换已经审核')
      return receipt(conversion)
    }
    const allowed={personal:['confirm','reject'],workspace:['PASS','FAIL'],project:['coexist','reject']}[layer]
    if (!allowed.includes(decision)) throw new Error('画像转换审核决定无效')
    const approved=['confirm','coexist','PASS'].includes(decision)
    const evidence_ref=String(input.evidence_ref ?? input.confirmation_ref ?? '').trim()
    if (evidence_ref.length>500 || (decision==='FAIL' && !evidence_ref)) throw new Error('请提供有效的审核依据')
    const source=sourceVersion(service,conversion)
    if (input.title!==undefined && input.title!==source.title) throw new Error('转换须保留原画像名称')
    const found=approved ? comparison(service,conversion,source) : {matches:conversion.matches}
    if (approved && layer==='project' && (input.expected_conflict_revision!==conflictRevision(found.matches) ||
        !Array.isArray(input.expected_conflict_ids) ||
        !isDeepStrictEqual([...input.expected_conflict_ids].sort(),found.matches.map(row=>row.id).sort()))) {
      throw new Error('相关正式口径已变化，请刷新后重新审核')
    }
    const reviewed={...conversion,decision,evidence_ref,matches:found.matches,decided_at:new Date().toISOString()}
    const result=approved ? publish(service,reviewed,source,found.existing,evidence_ref) :
      {...reviewed,status:layer==='workspace'?'review_failed':'rejected'}
    persist(service,result)
    return receipt(result)
  })
}
