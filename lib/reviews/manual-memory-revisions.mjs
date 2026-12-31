import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { memoryOriginAvailable, memoryReference, sameHistoryScope, visibleEntry } from './memory-revision-history.mjs'
import { memorySnapshot } from './memory-revisions.mjs'
import { candidateTargets } from '../projects/native-memory.mjs'

const fingerprint = row => createHash('sha256').update(JSON.stringify([row.id,row.updated_at,memorySnapshot(row)])).digest('hex')
const normalize = value => value.normalize('NFKC').replace(/\s+/g,' ').trim()
function field(input, limit, label, required = true) {
  if (typeof input !== 'string' || (required && !input.trim()) || input.length > limit) {
    throw new Error(label + '无效')
  }
  return input.trim()
}

function current(service, id) {
  const row = editableMemory(service,id)
  if (!row) throw new Error('这条记忆无法手动修订')
  return row
}

function editableMemory(service, id) {
  if (!service.database || typeof id !== 'string' || !id.startsWith('business:') || id.length > 1000) return null
  return visibleEntry(service,id)
}

export function memoryRevisionDraft(service, id) {
  const row = editableMemory(service,id)
  return row ? { expected_revision:fingerprint(row), snapshot:memorySnapshot(row) } : null
}

function peers(service, row, draft) {
  if (!row.record?.concept_key || (normalize(row.body)===normalize(draft.body) &&
      normalize(row.record.scope ?? '')===normalize(draft.scope))) return []
  const candidates = row.workspace_id
    ? service.native.overviewPages(row.workspace_id,row.project_id)
      .filter(page=>row.owner_level==='project' ? page.origin_project_id===row.project_id && page.level==='project' : page.level==='company')
      .map(page=>service.database.memory(JSON.stringify([row.workspace_id,page.path.slice('native/'.length)])))
    : service.database.personalKnowledge().map(item=>service.database.memory(item.id))
  const workspace = row.owner_level==='workspace' ? service.native.metadata(row.workspace_id) : null
  const applicableProjects = workspace ? new Set(candidateTargets(row.record,workspace) ?? []) : null
  return candidates.filter(item=>item && item.id!==row.id && item.record?.concept_key===row.record.concept_key &&
    (!applicableProjects || (candidateTargets(item.record,workspace) ?? []).some(id=>applicableProjects.has(id))) &&
    (normalize(item.body)!==normalize(draft.body) || normalize(item.record.scope ?? '')!==normalize(draft.scope)))
    .map(item=>({id:item.id,title:item.title,definition:item.body,scope:item.record.scope,revision:fingerprint(item)}))
    .sort((a,b)=>a.id.localeCompare(b.id))
}

function publish(database, row, draft) {
  const { record_id: _recordId, ...entry } = row
  const changesMeaning = draft.body!==row.body || draft.scope!==row.record.scope
  database.putMemory({...entry,title:draft.title,body:draft.body,updated_at:new Date().toISOString(),
    record:{...row.record, scope:draft.scope,manual_revision:{
      reason:draft.reason,evidence:draft.evidence,changed_at:new Date().toISOString(),review_required:changesMeaning || Boolean(row.record.manual_revision?.review_required)
    }}})
}

export function pendingRevisions(database,...entries) {
  const placeholders=entries.map(()=>'?').join(',')
  return database.db.prepare(`SELECT id,payload FROM manual_memory_revision_reviews WHERE status='pending' AND
    (entry_id IN (${placeholders}) OR json_extract(payload,'$.merge_source.id') IN (${placeholders}))`)
    .all(...entries.map(row=>row.id),...entries.map(memoryReference))
}

export function submitMemoryRevision(service,input){
  return submitRevision(service,input)
}

// 只有后台可以提交补证草稿。无冲突也必须走管理员审核。
export function suggestWikiRevision(service,target,source,quote,category){
  if(!quote?.trim() || quote.length>700 || source===target)return
  const from=current(service,source),to=current(service,target)
  if(!sameHistoryScope(from,to)||from.context_id!==to.context_id||!from.body.includes(quote)||
      to.body.includes(quote)||pendingRevisions(service.database,to).length||!to.record.scope)return
  const body=to.body+'\n\n'+quote
  if(body.length>12000||to.title.length>160)return
  return submitRevision(service,{id:target,title:to.title,scope:to.record.scope,body,
    expected_revision:fingerprint(to),reason:'Wiki 知识完整性巡检 · '+category+'待核实',
    evidence:(source+' · '+from.title+' · '+quote).slice(0,1000)},
    {id:source,revision:fingerprint(from),quote})
}

function submitRevision(service, input, wikiSource) {
  if (!service.database) throw new Error('记忆修订需要 SQLite')
  const database = service.database
  return database.transaction(()=>{
    const row = current(service,input.id)
    if (input.expected_revision!==fingerprint(row)) throw new Error('当前记忆已更新，请重新打开后再修订')
    const draft = {title:field(input.title,160,'标题'),body:field(input.body,12000,'正文'),
      scope:field(input.scope,12000,'适用范围'),reason:field(input.reason,600,'修订原因'),
      evidence:field(input.evidence ?? '',1000,'补充证据',false)}
    if (row.title===draft.title && row.body===draft.body && (row.record.scope ?? '')===draft.scope) throw new Error('请先修改记忆内容')
    const [pending] = pendingRevisions(database,row)
    if (pending) {
      const saved=JSON.parse(pending.payload)
      if (saved.expected_revision===input.expected_revision && JSON.stringify(saved.draft)===JSON.stringify(draft)) {
        return {status:'pending',id:pending.id}
      }
      throw new Error('这条记忆已有待审核的修订，请先处理')
    }
    const conflicts = peers(service,row,draft)
    if (!conflicts.length && !wikiSource) {
      publish(database,row,draft)
      return {status:'published',id:input.id}
    }
    const id=randomUUID()
    const payload = { memory_id:input.id, expected_revision:input.expected_revision,
      workspace_id:row.workspace_id,project_id:row.project_id,context_id:row.context_id,
      created_at:new Date().toISOString(),draft,conflicts,...(wikiSource?{wikiSource}:{}) }
    database.db.prepare('INSERT INTO manual_memory_revision_reviews VALUES (?,?,?,?)').run(id,row.id,'pending',JSON.stringify(payload))
    return {status:'pending',id}
  })
}

export function manualRevisionReviews(service, { status, workspace_id, project_id, context_id, id } = {}) {
  if (!service.database) return []
  return service.database.db.prepare(`SELECT * FROM manual_memory_revision_reviews
    WHERE (? IS NULL OR status=?) AND (? IS NULL OR id=?) ORDER BY rowid DESC`)
    .all(status ?? null,status ?? null,id ?? null,id ?? null)
    .map(row=>({...JSON.parse(row.payload),id:row.id,status:row.status}))
    .filter(row=>(!workspace_id || row.workspace_id===workspace_id) && (!project_id || row.project_id===project_id) &&
      (!context_id || row.context_id===context_id))
    .map(row=>({...row,title:row.draft.title,scope:row.draft.scope,definition:row.draft.body,manual_revision:row.draft,
      manual_revision_review:true,requires_conflict_review:true,replace_available:false}))
}

function mergeRows(service,id,sourceId) {
  const target=current(service,id)
  const source=current(service,sourceId)
  if (target.id===source.id || !sameHistoryScope(target,source)) {
    throw new Error('只能合并同一范围的两条原生记忆')
  }
  if (!originsAvailable(service,target,source)) throw new Error('两个来源目录均须在同一项目下有效登记')
  const dependency=mergeDependency(service,target,source)
  if (dependency) throw new Error(dependency)
  if (!sameMergeMeaning(target,source)) throw new Error('概念、正文或适用范围不同，请按相应口径分别保留')
  return {target,source}
}

function originsAvailable(service,target,source) {
  return target.context_id===source.context_id || memoryOriginAvailable(service,target) && memoryOriginAvailable(service,source)
}

function sameMergeMeaning(target,source) {
  const left=memorySnapshot(target), right=memorySnapshot(source)
  const meaning=({versions,validity,targets,target_scope})=>({versions,validity,targets,target_scope})
  const lineEndings=value=>value.replaceAll('\r\n','\n')
  return Boolean(target.record?.concept_key) && target.record.concept_key===source.record?.concept_key &&
    lineEndings(left.body)===lineEndings(right.body) && lineEndings(left.scope ?? '')===lineEndings(right.scope ?? '') &&
    isDeepStrictEqual(meaning(left),meaning(right)) && isDeepStrictEqual(target.retrieval_annotations,source.retrieval_annotations)
}

export function mergeDependency(service,target,source) {
  const {database}=service
  const targetRef=memoryReference(target),sourceRef=memoryReference(source)
  const targetPath='native/'+target.record_id,sourcePath='native/'+source.record_id
  const linkedProfile=database.db.prepare(`SELECT 1 FROM profiles WHERE origin='memory' AND workspace_id IS ? AND
    ((json_extract(selection,'$.enabled')=1 AND selection_ref IN (?,?,?,?)) OR
     (json_extract(selection,'$.project_profile')=1 AND json_extract(selection,'$.path') IN (?,?))) LIMIT 1`).get(
    target.workspace_id,targetRef,sourceRef,target.id,source.id,targetPath,sourcePath)
  if (linkedProfile) return '有启用的画像使用这两条记忆之一，请先调整画像来源'
  const derived=database.db.prepare(`SELECT 1 FROM memory_entries m WHERE (m.workspace_id IS ? OR ? IS NULL)
    AND m.entry_type='memory' AND m.status='published'
    AND (EXISTS (SELECT 1 FROM json_each(m.attributes,'$.record.sources') s WHERE s.value=?) OR
      EXISTS (SELECT 1 FROM json_each(m.attributes,'$.record.source_ids') s WHERE s.value=?) OR
      EXISTS (SELECT 1 FROM json_each(m.attributes,'$.record.promotion_sources') s WHERE s.value=?) OR
      EXISTS (SELECT 1 FROM json_each(m.attributes,'$.record.supplementary_sources') s WHERE s.value=?)) LIMIT 1`).get(
    target.workspace_id,target.workspace_id,source.record_id,source.record_id,source.record_id,source.record_id)
  if (derived) return '待合并条目仍是正式记忆的来源，请先调整该来源引用'
  const relation=database.db.prepare('SELECT 1 FROM memory_relations WHERE from_id=? OR to_id=? LIMIT 1')
    .get(sourceRef,sourceRef)
  if (relation) return '待合并条目仍有已确认关系，请先调整关系指向'
  const links=target.workspace_id && service.native.metadata?.(target.workspace_id)?.links
  if (links?.some(link=>link.source_id===source.record_id)) return '待合并条目仍被关联项目引用，请先调整该来源引用'
}

function mergePin(service,row) {
  const {archive_id,source_sha256}=memorySnapshot(row)
  let archive
  if (archive_id) {
    try {
      service.assertArchiveVisible(archive_id)
      archive=service.sourceArchive.verify(archive_id)
      const scope=archive.scope ?? {}
      const hashes=archive.files.map(file=>file.sha256)
      if (!hashes.length) {
        hashes.push(createHash('sha256').update(service.sourceArchive.document(archive_id).text).digest('hex'))
        archive={...archive,body_sha256:hashes[0]}
      }
      if (['workspace_id','project_id','context_id'].some(key=>(scope[key] ?? null)!==row[key]) ||
          source_sha256 && !hashes.includes(source_sha256)) throw new Error('原件不属于该固定来源')
    } catch (cause) { throw new Error('无法复核固定版本的归档原件',{cause}) }
  } else if (source_sha256) throw new Error('缺少有指纹的归档原件')
  const revisions=service.database.db.prepare('SELECT context_id,max(version) AS version FROM memory_revisions WHERE entry_id=? GROUP BY context_id ORDER BY context_id').all(row.id)
  return createHash('sha256').update(JSON.stringify([fingerprint(row),row.retrieval_annotations,revisions,archive])).digest('hex')
}

function matchesMergePin(saved,target,source,pins) {
  if (saved.merge_pins) return isDeepStrictEqual(saved.merge_pins,pins)
  return Boolean(target.workspace_id) && target.context_id===source.context_id &&
    saved.expected_revision===fingerprint(target) && saved.merge_source?.revision===fingerprint(source)
}

export function listMemoryMergeSources(service,id) {
  const target=current(service,id)
  if (!target.record?.concept_key) return {items:[]}
  const db=service.database
  const candidates=db.db.prepare(`SELECT entry_id,title FROM memory_entries WHERE workspace_id IS ? AND project_id IS ?
    AND owner_level=? AND entry_type='memory' AND status='published' AND entry_id<>?
    AND json_extract(attributes,'$.record.concept_key')=? ORDER BY title,entry_id`).all(
      target.workspace_id,target.project_id,target.owner_level,target.id,target.record.concept_key)
  const visible=target.workspace_id && new Set(service.native.overviewPages(target.workspace_id).map(page=>page.path))
  const items=candidates.flatMap(row=>{
    const source=db.memory(row.entry_id)
    if (visible && !visible.has('native/'+source.record_id) || !sameHistoryScope(target,source) ||
        !originsAvailable(service,target,source) || !sameMergeMeaning(target,source) || mergeDependency(service,target,source)) return []
    return [{id:memoryReference(source),title:row.title,context_id:source.context_id}]
  })
  return {items}
}

export function queueMemoryMerge(service,input) {
  if (Object.keys(input).some(key=>!['id','source_id'].includes(key))) throw new Error('合并参数无效')
  const db=service.database
  if (!db) throw new Error('记忆合并需要 SQLite')
  return db.transaction(()=>{
    const {target,source}=mergeRows(service,input.id,input.source_id)
    const expected_revision=fingerprint(target), source_revision=fingerprint(source)
    const merge_pins=[mergePin(service,target),mergePin(service,source)]
    const pending=pendingRevisions(db,target,source)
    for (const row of pending) {
      const saved=JSON.parse(row.payload)
      if (pending.length===1 && saved.merge_source?.id===input.source_id && saved.memory_id===input.id &&
          matchesMergePin(saved,target,source,merge_pins)) return {id:row.id,status:'pending'}
      throw new Error('已有待处理的记忆修订或合并')
    }
    const id=randomUUID()
    const {workspace_id,project_id,context_id}=target
    const payload={memory_id:input.id,expected_revision,workspace_id,project_id,context_id,merge_pins,
      created_at:new Date().toISOString(),merge_source:{id:input.source_id,revision:source_revision,context_id:source.context_id},
      draft:{title:target.title,body:target.body,scope:target.record.scope,reason:'合并等价记忆，保留来源与旧版'},
      conflicts:[{id:input.source_id,title:source.title,definition:source.body,scope:source.record.scope,context_id:source.context_id}]}
    db.db.prepare('INSERT INTO manual_memory_revision_reviews VALUES (?,?,?,?)').run(id,target.id,'pending',JSON.stringify(payload))
    return {id,status:'pending'}
  })
}

export function decideMemoryMerge(service,input) {
  const db=service.database
  return db.transaction(()=>{
    const row=db.db.prepare('SELECT * FROM manual_memory_revision_reviews WHERE id=?').get(input.id)
    if (!row) throw new Error('找不到记忆合并候选')
    const payload=JSON.parse(row.payload)
    if (!payload.merge_source || !['merge','reject'].includes(input.decision)) throw new Error('请选择合并或驳回')
    const confirmation=field(input.confirmation_ref,600,'处理依据')
    if (row.status!=='pending') {
      if (payload.conflict_decision===input.decision && payload.confirmation_ref===confirmation) return {id:input.id,status:row.status}
      throw new Error('该合并已处理')
    }
    const now=new Date().toISOString()
    const status=input.decision==='merge' ? 'confirmed' : 'rejected'
    if (status==='confirmed') {
      const {target,source}=mergeRows(service,payload.memory_id,payload.merge_source.id)
      if (!matchesMergePin(payload,target,source,[mergePin(service,target),mergePin(service,source)])) {
        throw new Error('待合并的记忆已更新，请重新核对')
      }
      const {record_id: _sourceId,...prior}=source
      const {record_id:targetId,...kept}=target
      const sourceMetadata=memorySnapshot(source)
      db.putMemory({...kept,updated_at:now,record:{...target.record,
        sources:[...new Set([...(target.record.sources ?? target.record.source_ids ?? []),...(source.record.sources ?? source.record.source_ids ?? [])])],
        supplementary_sources:[...new Set([...(target.record.supplementary_sources ?? []),...(source.record.supplementary_sources ?? [])])],
        evidence_refs:[...new Set([...(target.record.evidence_refs ?? []),...(source.record.evidence_refs ?? [])])],
        merged_from:[...(target.record.merged_from ?? []),{id:payload.merge_source.id,revision:payload.merge_source.revision,
          archive_id:sourceMetadata.archive_id,confirmed_at:now,reason:confirmation}]
      }})
      db.putMemory({...prior,status:'superseded',updated_at:now,record:{...source.record,superseded_by:targetId,superseded_at:now}})
    }
    db.db.prepare('UPDATE manual_memory_revision_reviews SET status=?,payload=? WHERE id=?').run(status,JSON.stringify({
      ...payload,conflict_decision:input.decision,confirmation_ref:confirmation,review_decided_at:now}),input.id)
    return {id:input.id,status}
  })
}

export function decideManualRevision(service, input) {
  const database=service.database
  return database.transaction(()=>{
    const row=manualRevisionReviews(service,{id:input.id})[0]
    if (!row || row.status!=='pending') throw new Error('这条修订已处理')
    if (!['coexist','reject'].includes(input.decision)) throw new Error('请选择发布修订或不收录')
    const confirmation = field(input.confirmation_ref,600,'处理依据')
    const result=input.decision==='coexist'?'confirmed':'rejected'
    if (result==='confirmed') {
      const entry=current(service,row.memory_id)
      if(row.wikiSource){
        const source=current(service,row.wikiSource.id)
        if(fingerprint(source)!==row.wikiSource.revision||!sameHistoryScope(source,entry)||
           source.context_id!==entry.context_id||!source.body.includes(row.wikiSource.quote))
          throw Error('补证原文已变化，请驳回后重新核验')
      }
      if (row.expected_revision!==fingerprint(entry) ||
          JSON.stringify(row.conflicts.map(item=>item.revision))!==JSON.stringify(peers(service,entry,row.draft).map(item=>item.revision))) {
        throw new Error('修订对象或冲突口径已更新，请驳回本稿后重新修订')
      }
      publish(database,entry,row.draft)
    }
    const { draft,conflicts,memory_id,expected_revision,workspace_id,project_id,context_id,created_at } = row
    const payload={draft,conflicts,memory_id,expected_revision,...(row.wikiSource?{wikiSource:row.wikiSource}:{}),workspace_id,project_id,context_id,created_at,
      confirmation_ref:confirmation,review_decided_at:new Date().toISOString(),conflict_decision:input.decision}
    database.db.prepare('UPDATE manual_memory_revision_reviews SET status=?,payload=? WHERE id=?')
      .run(result,JSON.stringify(payload),row.id)
    return {id:row.id,status:result}
  })
}
