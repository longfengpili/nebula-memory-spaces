import { createHash, randomUUID } from 'node:crypto'

export const captureReceiptSchema = `
  CREATE TABLE IF NOT EXISTS capture_receipts (
    workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
    project_id TEXT NOT NULL, context_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('calculation','formal')), task_id TEXT NOT NULL,
    request_hash TEXT NOT NULL, result TEXT NOT NULL CHECK (json_valid(result)),
    PRIMARY KEY (workspace_id,project_id,context_id,kind,task_id)
  ) STRICT, WITHOUT ROWID;
`

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

function verifyTarget(service, scope, decision) {
  let cursor
  do {
    const page = service.captureCheck({ ...scope, concept_key:decision.target_concept_key, cursor })
    const target = page.hits.find(hit => hit.id === decision.target_id)
    if (target?.revision === decision.target_revision) return
    cursor = page.next_cursor
  } while (cursor)
  throw new Error('比对目标版本或可见范围已变化，请重新核对')
}

function validateDecisions(service, scope, input) {
  const original = new Set(), selected = new Set()
  for (const row of input.decisions) {
    if (!row || typeof row.candidate !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(row.candidate) ||
        original.has(row.candidate) || !['new','conflict','coexist','skip','reuse'].includes(row.action) ||
        typeof row.reason !== 'string' || !row.reason.trim()) throw new Error('逐项决定或候选身份无效')
    original.add(row.candidate)
    if (['conflict','coexist','reuse'].includes(row.action) || row.target_id !== undefined) {
      if (![row.target_id,row.target_revision,row.target_concept_key].every(value => typeof value === 'string' && value)) {
        throw new Error('比对目标身份和版本不完整')
      }
      verifyTarget(service, scope, row)
    }
    if (row.action === 'skip' || row.action === 'reuse') {
      if (row.concept_key !== undefined) throw new Error('未提交的候选不能带入库标识')
    } else {
      if (typeof row.concept_key !== 'string' || selected.has(row.concept_key)) throw new Error('入库标识无效或重复')
      selected.add(row.concept_key)
    }
  }
  if (selected.size !== input.items.length || input.items.some(row =>
    row.task_id !== input.task_id || !selected.delete(row.concept_key))) throw new Error('决定和提交项不一致')
}

function formalVersion(database,entryKey) {
  return database.db.prepare(`SELECT version,changed_at FROM memory_revisions
    WHERE entry_id=? AND context_id='' ORDER BY version DESC LIMIT 1`).get(entryKey)
}

function businessEntryKey(memoryId,workspace) {
  if (!memoryId?.startsWith('business:')) return
  const [space,location] = JSON.parse(memoryId.slice('business:'.length))
  if (workspace === space && location.startsWith('native/')) return JSON.stringify([space,location.slice('native/'.length)])
}

export function captureDelivery(service, scope, input, run, provenance) {
  const { receipt_version, kind, task_id, task_summary, decisions, items } = input
  if (!service.database || receipt_version !== 1 || !['formal','calculation'].includes(kind) ||
      typeof task_id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(task_id) ||
      !task_summary || task_summary.task_id !== task_id || task_summary.kind !== kind ||
      !Array.isArray(items) || !Array.isArray(decisions) || decisions.length > 50) throw new Error('交付回执协议或任务身份无效')
  const key = [scope.workspace_id,scope.project_id,scope.context_id,kind,task_id]
  const fingerprint = createHash('sha256').update(JSON.stringify(canonical({receipt_version,task_summary,decisions,items,...provenance}))).digest('hex')
  const database = service.database
  return database.transaction(() => {
    if (!service.native.captureAuthorization(service.native.metadata(scope.workspace_id),scope).enabled) {
      throw new Error('项目或绑定目录未授权自动收录')
    }
    const previous = database.db.prepare(`SELECT request_hash,result FROM capture_receipts
      WHERE workspace_id=? AND project_id=? AND context_id=? AND kind=? AND task_id=?`).get(...key)
    if (previous) {
      if (previous.request_hash !== fingerprint) throw new Error('已签发回执的交付内容发生变化，请使用新的任务标识')
      return JSON.parse(previous.result)
    }
    validateDecisions(service, scope, input)
    const { capturedRows, ...counts } = run()
    const entries = new Map(capturedRows.map(row => [row.concept_key,row]))
    const outcomes = decisions.map(decision => {
      const row = entries.get(decision.concept_key)
      const outcome = { ...decision, outcome_id:randomUUID() }
      if (decision.action === 'skip') return { ...outcome, status:'skipped' }
      if (decision.action === 'reuse') return { ...outcome, status:'reused', memory_id:decision.target_id }
      if (row.status === 'pending' && row.requires_conflict_review) {
        return { ...outcome, status:'conflict_pending', review_candidate_id:row.id }
      }
      const status = row.status === 'confirmed' && !row.superseded_by ? 'published' : 'captured'
      return { ...outcome, status, memory_id:'business:' + JSON.stringify([scope.workspace_id,'native/'+row.id]) }
    })
    for (const outcome of outcomes) {
      if (!['published','reused'].includes(outcome.status)) continue
      const key = businessEntryKey(outcome.memory_id,scope.workspace_id)
      if (key) outcome.memory_version = formalVersion(database,key)?.version ?? 1
    }
    const result = { receipt_version, receipt_id:randomUUID(), issued_at:new Date().toISOString(), kind, task_id, task_summary, outcomes, ...counts, ...provenance }
    database.db.prepare(`INSERT INTO capture_receipts
      (workspace_id,project_id,context_id,kind,task_id,request_hash,result) VALUES (?,?,?,?,?,?,?)`)
      .run(...key,fingerprint,JSON.stringify(result))
    return result
  })
}

// 审核及正式版本由记忆写事务维护。读取回执时在同一 SQLite 快照中关联这些权威记录。
function currentOutcome(service, scope, receipt, outcome, lookup) {
  const result = { ...outcome, current_status:outcome.status, current_at:receipt.issued_at,
    current_memory_id:null, current_version:null }
  if (outcome.status === 'skipped') return result
  const unavailable = () => ({...result,current_status:'unavailable',current_at:null})
  const dbKey = outcome.review_candidate_id ? JSON.stringify([scope.workspace_id,outcome.review_candidate_id]) :
    businessEntryKey(outcome.memory_id,scope.workspace_id)
  if (!dbKey) return unavailable()
  const entry = service.database.memory(dbKey)
  if (!entry) return unavailable()
  const reused = outcome.status === 'reused'
  let current = entry
  if (entry.status === 'superseded') {
    const seen = new Set([entry.id])
    while (current?.record.superseded_by) {
      const next = service.database.memory(JSON.stringify([scope.workspace_id,current.record.superseded_by]))
      if (!next || seen.has(next.id) || next.entry_type !== 'memory' || next.project_id !== entry.project_id ||
          next.context_id !== entry.context_id || next.record.concept_key !== entry.record.concept_key) {
        current = null
        break
      }
      seen.add(next.id)
      current = next
    }
    if (current?.status !== 'published') current = null
  }
  const currentId = current && 'business:' + JSON.stringify([scope.workspace_id,'native/'+current.record_id])
  if (reused) {
    if (!currentId || !lookup(outcome.target_concept_key).has(currentId)) return unavailable()
  } else if (entry.project_id !== scope.project_id || entry.context_id !== scope.context_id ||
      entry.record.task_id !== receipt.task_id ||
      entry.record.delivery_kind && entry.record.delivery_kind !== receipt.kind) return unavailable()
  const record = entry.record
  if (!reused && record.conflict_decision) {
    Object.assign(result,{review_decision:record.conflict_decision, review_reason:record.confirmation_ref,
      reviewed_at:record.conflict_resolved_at})
  }
  if (entry.status === 'published' || entry.status === 'superseded') {
    const version = current && formalVersion(service.database,current.id)
    result.current_status = entry.status === 'superseded' ? 'superseded' : reused ? 'reused' : 'published'
    result.current_memory_id = currentId
    result.current_version = current ? version?.version ?? 1 : null
    const latest = version?.changed_at ?? record.superseded_at ?? record.confirmed_at
    if (latest && latest > receipt.issued_at) result.current_at = latest
  } else if (entry.status === 'rejected' || entry.status === 'review_failed') {
    result.current_status = 'rejected'
    result.current_at = record.conflict_resolved_at ?? record.review_decided_at ?? null
  }
  return result
}

export function listCaptureReceipts(service, scope, tasks, verifyScope) {
  if (!tasks.every(task => ['formal','calculation'].includes(task.kind) && typeof task.task_id === 'string' &&
      /^[A-Za-z0-9_-]{1,120}$/.test(task.task_id))) throw new Error('交付回执任务范围无效')
  if (!service.database) return new Map()
  const database = service.database
  // DEFERRED 只读事务保证审核变化与正式版本来自同一快照，不占用写锁。
  const start = !database.db.isTransaction
  if (start) database.db.exec('BEGIN')
  try {
    if (verifyScope) verifyScope()
    else verifyLocalReceiptScope(service, scope)
    const query = database.db.prepare(`SELECT result FROM capture_receipts
      WHERE workspace_id=? AND project_id=? AND context_id=? AND kind=? AND task_id=?`)
    const targets = new Map()
    const lookup = key => {
      if (targets.has(key)) return targets.get(key)
      const ids = new Set()
      let cursor
      do {
        const page = service.captureCheck({...scope,concept_key:key,cursor})
        for (const hit of page.hits) ids.add(hit.id)
        cursor = page.next_cursor
      } while (cursor)
      targets.set(key,ids)
      return ids
    }
    const results = new Map()
    for (const {kind,task_id,receipt_id} of tasks) {
      const stored = query.get(scope.workspace_id,scope.project_id,scope.context_id,kind,task_id)
      if (!stored) continue
      const receipt = JSON.parse(stored.result)
      if (receipt_id !== undefined && receipt.receipt_id !== receipt_id) throw new Error('回执编号与任务不一致')
      const outcomes = receipt.outcomes.map(row=>currentOutcome(service,scope,receipt,row,lookup))
      results.set(JSON.stringify([kind,task_id]),{...receipt,outcomes})
    }
    if (start) database.db.exec('COMMIT')
    return results
  } catch (error) {
    if (start) database.db.exec('ROLLBACK')
    throw error
  }
}

function verifyLocalReceiptScope(service, scope) {
  const space = service.workspace(scope.workspace_id)
  const binding = service.bindings(scope.workspace_id).find(row=>row.project_id===scope.project_id &&
    row.context_id===scope.context_id && row.owner==='data-agent')
  if (space.storage !== 'native' || !binding) throw new Error('工作空间内未登记此项目上下文')
  service.verifyBinding(space,binding)
}

export function readArchivedCaptureReceipt(service, scope, kind, task_id) {
  const stored=service.database?.db.prepare(`SELECT result FROM capture_receipts
    WHERE workspace_id=? AND project_id=? AND context_id=? AND kind=? AND task_id=?`)
    .get(scope.workspace_id,scope.project_id,scope.context_id,kind,task_id)
  return stored ? JSON.parse(stored.result) : null
}

export function readCaptureReceipt(service, input) {
  const { workspace_id,project_id,context_id,kind,task_id,receipt_id } = input
  const results = listCaptureReceipts(service,{workspace_id,project_id,context_id},[{kind,task_id,receipt_id}])
  return results.get(JSON.stringify([kind,task_id])) ?? null
}
