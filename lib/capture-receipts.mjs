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

export function captureDelivery(service, scope, input, run) {
  const { receipt_version, kind, task_id, task_summary, decisions, items } = input
  if (!service.database || receipt_version !== 1 || !['formal','calculation'].includes(kind) ||
      typeof task_id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(task_id) ||
      !task_summary || task_summary.task_id !== task_id || task_summary.kind !== kind ||
      !Array.isArray(items) || !Array.isArray(decisions) || decisions.length > 50) throw new Error('交付回执协议或任务身份无效')
  const key = [scope.workspace_id,scope.project_id,scope.context_id,kind,task_id]
  const fingerprint = createHash('sha256').update(JSON.stringify(canonical({receipt_version,task_summary,decisions,items}))).digest('hex')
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
    const result = { receipt_version, receipt_id:randomUUID(), issued_at:new Date().toISOString(), kind, task_id, task_summary, outcomes, ...counts }
    database.db.prepare(`INSERT INTO capture_receipts
      (workspace_id,project_id,context_id,kind,task_id,request_hash,result) VALUES (?,?,?,?,?,?,?)`)
      .run(...key,fingerprint,JSON.stringify(result))
    return result
  })
}
