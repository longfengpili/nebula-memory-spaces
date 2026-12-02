import { createHash, randomUUID } from 'node:crypto'
import { visibleEntry } from './memory-revision-history.mjs'
import { memorySnapshot } from './memory-revisions.mjs'
import { candidateTargets } from './native-memory.mjs'

export const manualRevisionSchema = `
  CREATE TABLE IF NOT EXISTS manual_memory_revision_reviews (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES memory_entries(entry_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending','confirmed','rejected')),
    payload TEXT NOT NULL CHECK(json_valid(payload))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS manual_revision_pending_entry
    ON manual_memory_revision_reviews(entry_id) WHERE status='pending';
`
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

export function submitMemoryRevision(service, input) {
  if (!service.database) throw new Error('记忆修订需要 SQLite')
  const database = service.database
  return database.transaction(()=>{
    const row = current(service,input.id)
    if (input.expected_revision!==fingerprint(row)) throw new Error('当前记忆已更新，请重新打开后再修订')
    const draft = {title:field(input.title,160,'标题'),body:field(input.body,12000,'正文'),
      scope:field(input.scope,12000,'适用范围'),reason:field(input.reason,600,'修订原因'),
      evidence:field(input.evidence ?? '',1000,'补充证据',false)}
    if (row.title===draft.title && row.body===draft.body && (row.record.scope ?? '')===draft.scope) throw new Error('请先修改记忆内容')
    const pending = database.db.prepare("SELECT id,payload FROM manual_memory_revision_reviews WHERE entry_id=? AND status='pending'").get(row.id)
    if (pending) {
      const saved=JSON.parse(pending.payload)
      if (saved.expected_revision===input.expected_revision && JSON.stringify(saved.draft)===JSON.stringify(draft)) {
        return {status:'pending',id:pending.id}
      }
      throw new Error('这条记忆已有待审核的修订，请先处理')
    }
    const conflicts = peers(service,row,draft)
    if (!conflicts.length) {
      publish(database,row,draft)
      return {status:'published',id:input.id}
    }
    const id=randomUUID()
    const payload = { memory_id:input.id, expected_revision:input.expected_revision,
      workspace_id:row.workspace_id,project_id:row.project_id,context_id:row.context_id,
      created_at:new Date().toISOString(),draft,conflicts }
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
      if (row.expected_revision!==fingerprint(entry) ||
          JSON.stringify(row.conflicts.map(item=>item.revision))!==JSON.stringify(peers(service,entry,row.draft).map(item=>item.revision))) {
        throw new Error('修订对象或冲突口径已更新，请驳回本稿后重新修订')
      }
      publish(database,entry,row.draft)
    }
    const { draft,conflicts,memory_id,expected_revision,workspace_id,project_id,context_id,created_at } = row
    const payload={draft,conflicts,memory_id,expected_revision,workspace_id,project_id,context_id,created_at,
      confirmation_ref:confirmation,review_decided_at:new Date().toISOString(),conflict_decision:input.decision}
    database.db.prepare('UPDATE manual_memory_revision_reviews SET status=?,payload=? WHERE id=?')
      .run(result,JSON.stringify(payload),row.id)
    return {id:row.id,status:result}
  })
}
