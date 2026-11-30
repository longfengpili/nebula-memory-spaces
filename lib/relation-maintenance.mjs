
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { MemoryRelations } from './memory-relations.mjs'
import { inspectRelations } from './relation-inspection.mjs'
import { memoryRootFingerprint } from './storage-paths.mjs'

const schema = `
  CREATE TABLE IF NOT EXISTS candidates (
    dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL,
    payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', decisions TEXT NOT NULL DEFAULT '[]',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (dataset,id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS maintenance_candidate_scope ON candidates(dataset,workspace_id,project_id,status);
  CREATE TABLE IF NOT EXISTS issues (
    dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT, project_id TEXT,
    payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY(dataset,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS automation (
    dataset TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), next_scan_at TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS automatic_failures (
    dataset TEXT PRIMARY KEY, due_at TEXT NOT NULL, failed_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS scans (
    dataset TEXT NOT NULL, id TEXT NOT NULL, report TEXT NOT NULL, PRIMARY KEY(dataset,id)
  ) STRICT;
`
const weekMs = 7 * 24 * 60 * 60 * 1000
const nextWeek = at => new Date(at + weekMs).toISOString()
const automationOff = { enabled:false, next_scan_at:null }
const active = new Set(['pending','deferred'])
const scopeFilter = ' WHERE dataset=? AND (? IS NULL OR workspace_id=?) AND (? IS NULL OR project_id=?)'
const pendingFilter = " AND status IN ('pending','deferred')"
const openFilter = " AND status='open'"
const outcomes = { confirm:'confirmed', reject:'rejected', defer:'deferred' }
const samePair = (edge, candidate)=>(edge.from === candidate.from && edge.to === candidate.to) ||
  (edge.from === candidate.to && edge.to === candidate.from)
const now = ()=>new Date().toISOString()

function text(value,label,max) {
  if (typeof value !== 'string' || !value.trim() || value.length>max) throw new Error(label+'无效')
  return value.trim()
}

function decode(row) {
  return row && { ...JSON.parse(row.payload), status:row.status, first_seen:row.first_seen,
    last_seen:row.last_seen, decisions:JSON.parse(row.decisions) }
}

function currentEndpoints(candidate, nodes) {
  const from = nodes.get(candidate.from)
  const to = nodes.get(candidate.to)
  if (!from || !to || from.revision !== candidate.revisions.from || to.revision !== candidate.revisions.to) return null
  if ([from,to].some(node=>node.workspace_id !== candidate.workspace_id || node.project_id !== candidate.project_id)) return null
  if (from.context_id !== to.context_id && from.context_id != null && to.context_id != null) return null
  const usable = node=>node.status==='published' || candidate.type==='update' && node.status==='superseded'
  if (!usable(from) || !usable(to)) return null
  return [from,to]
}

function reviewableEndpoints(candidate, { nodes,candidates }, stored) {
  const endpoints = currentEndpoints(candidate,nodes)
  if (!endpoints || candidate.type==='update' && !candidates.some(item=>item.id===candidate.id)) return null
  const existing = stored.filter(edge=>samePair(edge,candidate))
  return existing.length<2 && isDeepStrictEqual(existing[0] ?? null,candidate.existing) ? endpoints : null
}

function scopeValues(dataset, { workspaceId=null,projectId=null }) {
  return [dataset,workspaceId,workspaceId,projectId,projectId]
}

function pendingCandidates(rows, inspection, stored) {
  return rows.map(row=>({ ...JSON.parse(row.payload), status:row.status }))
    .filter(candidate=>reviewableEndpoints(candidate,inspection,stored))
}

function slot(table, clause) {
  return 'SELECT * FROM '+table+' WHERE dataset=? AND workspace_id=? AND project_id=?'+clause
}

export function checkMaintenancePath(root, target) {
  const absolute = path.resolve(target)
  let base = absolute
  const tail = []
  while (!fs.existsSync(base)) {
    const parent = path.dirname(base)
    if (parent === base) throw new Error('关系维护路径不存在可用的父目录')
    tail.unshift(path.basename(base))
    base = parent
  }
  const real = path.join(fs.realpathSync(base),...tail)
  if (path.relative(absolute,real) !== '') throw new Error('关系维护路径不能重定向')
  const relative = path.relative(fs.realpathSync(root),real)
  if (!relative || relative !== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative)) {
    throw new Error('关系维护记录须放在数据根之外')
  }
  return real
}

class MaintenanceLog {
  constructor(root, directory) {
    if (!path.isAbsolute(directory)) throw new Error('关系维护目录须为绝对路径')
    this.root = root
    this.directory = directory
    this.dataset = memoryRootFingerprint(root)
    this.file = path.join(directory,'relations.sqlite3')
  }

  withConnection(use, { readOnly=false } = {}) {
    const directory = checkMaintenancePath(this.root,this.directory)
    const header = fs.lstatSync(this.file,{ throwIfNoEntry:false })
    if (header && (!header.isFile() || header.nlink !== 1)) throw new Error('关系维护记录须为普通文件')
    if (readOnly && !header) return undefined
    if (!readOnly && !header) fs.mkdirSync(directory,{ recursive:true,mode:0o700 })
    const db = new DatabaseSync(this.file,{ readOnly })
    try {
      db.exec('PRAGMA busy_timeout=5000')
      if (!readOnly) db.exec(schema)
      return use(db)
    } finally { db.close() }
  }

  automation(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automation'").get()) return automationOff
    const row = db.prepare('SELECT enabled,next_scan_at FROM automation WHERE dataset=?').get(this.dataset)
    return row ? { enabled:Boolean(row.enabled), next_scan_at:row.next_scan_at } : automationOff
  }

  automaticFailure(db, due) {
    if (!due || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automatic_failures'").get()) return null
    return db.prepare('SELECT failed_at FROM automatic_failures WHERE dataset=? AND due_at=?')
      .get(this.dataset,due)?.failed_at ?? null
  }

  setAutomation(enabled, at) {
    this.withConnection(db => {
      db.prepare(`
        INSERT INTO automation(dataset,enabled,next_scan_at) VALUES (?,?,?)
        ON CONFLICT(dataset) DO UPDATE SET enabled=excluded.enabled,next_scan_at=excluded.next_scan_at
        WHERE automation.enabled<>excluded.enabled
      `).run(this.dataset,Number(enabled),enabled ? nextWeek(at) : null)
    })
  }

  recordAutomaticFailure(due) {
    this.withConnection(db => {
      db.prepare(`
        INSERT INTO automatic_failures(dataset,due_at,failed_at)
        SELECT dataset,?,? FROM automation WHERE dataset=? AND enabled=1 AND next_scan_at=?
        ON CONFLICT(dataset) DO UPDATE SET due_at=excluded.due_at,failed_at=excluded.failed_at
      `).run(due,now(),this.dataset,due)
    })
  }

  record(result, {
    full=false, workspaceId, projectId, inspectedAt=now(), trigger='manual', due, at
  } = {}) {
    const stamped = now()
    return this.withConnection(db=>{
      db.exec('BEGIN IMMEDIATE')
      try {
        if (due) {
          const claimed = db.prepare(`
            UPDATE automation SET next_scan_at=? WHERE dataset=? AND enabled=1 AND next_scan_at=?
          `).run(nextWeek(at),this.dataset,due)
          if (!claimed.changes) {
            db.exec('ROLLBACK')
            return null
          }
          db.prepare('DELETE FROM automatic_failures WHERE dataset=?').run(this.dataset)
        }
        const candidateInsert = db.prepare(`
          INSERT INTO candidates(dataset,id,workspace_id,project_id,payload,first_seen,last_seen)
          VALUES (?,?,?,?,?,?,?) ON CONFLICT(dataset,id) DO NOTHING
        `)
        const candidateSeen = db.prepare('UPDATE candidates SET last_seen=? WHERE dataset=? AND id=?')
        let newCandidates = 0
        for (const candidate of result.candidates) {
          newCandidates += candidateInsert.run(this.dataset,candidate.id,candidate.workspace_id,candidate.project_id,
            JSON.stringify(candidate),stamped,stamped).changes
          candidateSeen.run(stamped,this.dataset,candidate.id)
        }
        const issueWrite = db.prepare(`
          INSERT INTO issues(dataset,id,workspace_id,project_id,payload,first_seen,last_seen)
          VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(dataset,id) DO UPDATE SET payload=excluded.payload,last_seen=excluded.last_seen,status='open'
        `)
        const seen = new Set()
        for (const issue of result.issues) {
          seen.add(issue.id)
          issueWrite.run(this.dataset,issue.id,issue.workspace_id ?? null,issue.project_id ?? null,JSON.stringify(issue),stamped,stamped)
        }
        if (full) {
          const resolved = db.prepare("UPDATE issues SET status='resolved' WHERE dataset=? AND id=?")
          for (const row of db.prepare("SELECT id,workspace_id,project_id FROM issues WHERE dataset=? AND status='open' AND last_seen<?")
            .iterate(this.dataset,inspectedAt)) {
            if ((!workspaceId || row.workspace_id===workspaceId) && (!projectId || row.project_id===projectId) &&
                !seen.has(row.id)) resolved.run(this.dataset,row.id)
          }
        }
        const report = { id:randomUUID(), checked_at:stamped, trigger, scope:{ workspace_id:workspaceId,project_id:projectId },
          checked_nodes:result.nodes.size, issue_count:result.issues.length, candidate_count:result.candidates.length,
          new_candidates:newCandidates, issues:result.issues,candidate_ids:result.candidates.map(item=>item.id) }
        if (full) db.prepare('INSERT INTO scans VALUES (?,?,?)').run(this.dataset,report.id,JSON.stringify(report))
        db.exec('COMMIT')
        return report
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    })
  }
}

export function auditRelations(root, directory, { workspaceId,projectId,trigger='manual',due,at } = {}) {
  if (projectId && !workspaceId) throw new Error('项目巡检须指定所属空间')
  const file = path.join(root,'nebula.sqlite3')
  const header = Buffer.alloc(20)
  const fd = fs.openSync(file,'r')
  try { fs.readSync(fd,header,0,header.length,0) }
  finally { fs.closeSync(fd) }
  if (header[18] === 2 || header[19] === 2) throw new Error('只读关系巡检需要回滚日志模式，WAL 库请先制作副本')
  const inspectedAt = now()
  const db = new DatabaseSync(file,{ readOnly:true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN')
    if (db.prepare('PRAGMA user_version').get().user_version !== 2) throw new Error('关系巡检需要 SQLite v2')
    if (workspaceId && !db.prepare('SELECT 1 FROM workspaces WHERE workspace_id=?').get(workspaceId)) {
      throw new Error('巡检工作空间未登记')
    }
    if (projectId) {
      const row = db.prepare('SELECT value FROM workspace_state WHERE workspace_id=?').get(workspaceId)
      if (!Object.hasOwn(JSON.parse(row?.value ?? '{}').projects ?? {},projectId)) throw new Error('巡检项目未登记')
    }
    const result = inspectRelations(db,root,{ workspaceId,projectId })
    db.exec('COMMIT')
    return new MaintenanceLog(root,directory).record(result,{ full:true,workspaceId,projectId,inspectedAt,trigger,due,at })
  } finally { db.close() }
}

export class RelationMaintenance {
  constructor(root, database, directory) {
    this.root = root
    this.database = database
    this.log = new MaintenanceLog(root,directory)
    this.relations = new MemoryRelations(root,database)
  }

  statusScope(input) {
    const workspaceId = input.workspace_id === undefined ? undefined : text(input.workspace_id,'工作空间',128)
    const projectId = input.project_id === undefined ? undefined : text(input.project_id,'项目',128)
    if (projectId && !workspaceId) throw new Error('项目巡检须指定所属空间')
    if (projectId) this.scope({ workspace_id:workspaceId,project_id:projectId })
    else if (workspaceId && !this.database.readRecord('workspaces','',workspaceId)) throw new Error('巡检工作空间未登记')
    return { workspaceId,projectId }
  }

  automation() {
    return this.log.withConnection(db=>this.log.automation(db),{ readOnly:true }) ?? automationOff
  }

  settings(input = {}) {
    const selection = this.statusScope(input)
    const { workspaceId=null,projectId=null } = selection
    const snapshot = this.log.withConnection(db => {
      const scope = scopeValues(this.log.dataset,selection)
      const issueCount = db.prepare('SELECT COUNT(*) AS count FROM issues'+scopeFilter+openFilter).get(...scope).count
      const pending = db.prepare('SELECT payload,status FROM candidates'+scopeFilter+pendingFilter).all(...scope)
      // 只取覆盖当前范围的巡检。项目巡检不能代表整个空间或全库。
      const latest = db.prepare(`
        SELECT report FROM scans WHERE dataset=?
          AND (json_extract(report,'$.scope.workspace_id') IS NULL OR
            (json_extract(report,'$.scope.workspace_id')=? AND
              (json_extract(report,'$.scope.project_id') IS NULL OR json_extract(report,'$.scope.project_id')=?)))
        ORDER BY rowid DESC LIMIT 1
      `).get(this.log.dataset,workspaceId,projectId)
      let report = null
      if (latest) {
        const item = JSON.parse(latest.report)
        const issues = item.issues.filter(issue=>(!workspaceId || issue.workspace_id===workspaceId) &&
          (!projectId || issue.project_id===projectId)).map(({ id,kind,evidence })=>({ id,kind,evidence }))
        const candidateCount = workspaceId
          ? db.prepare('SELECT COUNT(*) AS count FROM candidates'+scopeFilter+' AND id IN (SELECT value FROM json_each(?))')
            .get(...scope,JSON.stringify(item.candidate_ids)).count
          : item.candidate_count
        report = {
          checked_at:item.checked_at, trigger:item.trigger ?? 'manual', scope:item.scope,
          issue_count:issues.length, candidate_count:candidateCount, issues
        }
      }
      const automation = this.log.automation(db)
      const failedAt = this.log.automaticFailure(db,automation.next_scan_at)
      return { ...automation, ...(failedAt ? { last_failure_at:failedAt } : {}),
        last_scan:report, issue_count:issueCount, pending }
    },{ readOnly:true })
    if (!snapshot) return { ...automationOff,last_scan:null,issue_count:0,pending_count:0 }
    const { pending,...status } = snapshot
    if (!pending.length) return { ...status,pending_count:0 }
    const inspection = inspectRelations(this.database.db,this.root,{ ...selection,checkFiles:false })
    const stored = this.relations.stored()
    return { ...status,pending_count:pendingCandidates(pending,inspection,stored).length }
  }

  queue({ kind,...input } = {}) {
    if (kind!=='issues' && kind!=='candidates') throw new Error('未知关系维护清单')
    const selection = this.statusScope(input)
    const scope = scopeValues(this.log.dataset,selection)
    const query = kind==='issues'
      ? 'SELECT * FROM issues'+scopeFilter+openFilter+' ORDER BY last_seen DESC,id'
      : 'SELECT payload,status FROM candidates'+scopeFilter+pendingFilter+' ORDER BY first_seen,id'
    const rows = this.log.withConnection(db=>db.prepare(query).all(...scope),{ readOnly:true }) ?? []
    if (!rows.length) return []
    const inspection = inspectRelations(this.database.db,this.root,{ ...selection,checkFiles:false })
    if (kind==='candidates') {
      return pendingCandidates(rows,inspection,this.relations.stored()).map(item=>({
        id:item.id, workspace_id:item.workspace_id, project_id:item.project_id,
        type:item.type, status:item.status,
        titles:[item.from,item.to].map(id=>inspection.nodes.get(id).title)
      }))
    }
    return rows.map(row=>{
      const { kind,evidence,entries } = JSON.parse(row.payload)
      const { id,workspace_id,project_id,first_seen,last_seen } = row
      const references = entries.flatMap(id=>{
        const node = inspection.nodes.get(id)
        return node ? [{ id,title:node.title }] : []
      })
      return { id,kind,evidence,workspace_id,project_id,first_seen,last_seen,references,
        unavailable_count:entries.length-references.length }
    })
  }

  configure({ enabled }, at = Date.now()) {
    if (typeof enabled !== 'boolean') throw new Error('自动维护开关须为布尔值')
    if (enabled !== this.automation().enabled) this.log.setAutomation(enabled,at)
    return this.settings()
  }

  manualAudit(input = {}) {
    auditRelations(this.root,this.log.directory,this.statusScope(input))
    return this.settings(input)
  }

  runDue(at = Date.now()) {
    const { enabled,next_scan_at:due } = this.automation()
    if (!enabled || !due || Date.parse(due)>at) return null
    try { return auditRelations(this.root,this.log.directory,{ trigger:'weekly',due,at }) }
    catch (error) {
      try { this.log.recordAutomaticFailure(due) } catch { /* 维护记录无法写入时，保留已到期的计划以便重试。 */ }
      throw error
    }
  }

  committed(changes) {
    if ((!changes.entries.length && !changes.archives.length) || !this.automation().enabled) return
    const result = inspectRelations(this.database.db,this.root,{ changes })
    this.log.record(result)
  }

  scope({ workspace_id,project_id }) {
    const workspace = this.database.readRecord('workspaces','',text(workspace_id,'工作空间',128))
    if (workspace?.storage !== 'native' ||
      !Object.hasOwn(this.database.businessMetadata(workspace_id).projects ?? {},text(project_id,'项目',128))) {
      throw new Error('候选关系范围须为已登记的原生空间和项目')
    }
    return [this.log.dataset,workspace_id,project_id]
  }

  list(input) {
    const scope = this.scope(input)
    const rows = this.log.withConnection(db=>db.prepare(slot('candidates',' ORDER BY first_seen,id')).all(...scope).map(decode),
      { readOnly:true }) ?? []
    if (!rows.some(candidate=>active.has(candidate.status))) return rows
    const inspection = inspectRelations(this.database.db,this.root,{
      workspaceId:input.workspace_id,projectId:input.project_id,checkFiles:false
    })
    const stored = this.relations.stored()
    return rows.map(candidate=>active.has(candidate.status) && !reviewableEndpoints(candidate,inspection,stored)
      ? { ...candidate,status:'stale' } : candidate)
  }

  detail(input) {
    const scope = this.scope(input)
    const id = text(input.id,'候选编号',128)
    const candidate = this.log.withConnection(db=>decode(db.prepare(slot('candidates',' AND id=?')).get(...scope,id)),
      { readOnly:true })
    if (!candidate) throw new Error('在指定范围找不到候选')
    const inspection = inspectRelations(this.database.db,this.root,{
      workspaceId:candidate.workspace_id,projectId:candidate.project_id,checkFiles:false
    })
    const endpoints = [candidate.from,candidate.to].flatMap(id=>{
      const node = inspection.nodes.get(id)
      if (!node || node.workspace_id!==candidate.workspace_id || node.project_id!==candidate.project_id) return []
      const { title,body,workspace_id,project_id,context_id,revision,scope,versions,archive_id,status } = node
      return [{ id,title,body,workspace_id,project_id,context_id,revision,scope,versions,archive_id,status }]
    })
    return { ...candidate,endpoints,
      ...(active.has(candidate.status) && !reviewableEndpoints(candidate,inspection,this.relations.stored()) ? { status:'stale' } : {}) }
  }

  review(input) {
    const scope = this.scope(input)
    const id = text(input.id,'候选编号',128)
    const reviewer = text(input.reviewer,'审核人',160)
    const suppliedReason = input.reason === undefined ? '' : input.reason
    if (typeof suppliedReason !== 'string' || suppliedReason.length>1000) throw new Error('确认依据无效')
    const reason = suppliedReason.trim()
    if (!Object.hasOwn(outcomes,input.decision)) throw new Error('请选择确认、驳回或暂缓')
    if (input.replace_existing !== undefined && typeof input.replace_existing !== 'boolean') throw new Error('关系替换标记无效')
    const exists = this.log.withConnection(db=>db.prepare(slot('candidates',' AND id=?')).get(...scope,id),
      { readOnly:true })
    if (!exists) throw new Error('在指定范围找不到候选')
    const db = this.database.db
    db.prepare('ATTACH DATABASE ? AS relation_review').run(this.log.file)
    try {
      return this.database.transaction(()=>{
        this.scope(input)
        const table = 'relation_review.candidates'
        const row = db.prepare(slot(table,' AND id=?')).get(...scope,id)
        const candidate = decode(row)
        if (!candidate) throw new Error('在指定范围找不到候选')
        if (!active.has(candidate.status)) {
          if (candidate.status === 'stale' || candidate.status === outcomes[input.decision]) return candidate
          throw new Error('候选已有终态')
        }
        let status = outcomes[input.decision]
        const inspection = inspectRelations(db,this.root,{
          workspaceId:candidate.workspace_id,projectId:candidate.project_id,checkFiles:false
        })
        const endpoints = reviewableEndpoints(candidate,inspection,this.relations.stored())
        if (!endpoints) {
          status = 'stale'
        } else if (input.decision === 'confirm') {
          if (candidate.existing && input.replace_existing !== true) throw new Error('同一对条目已有关系，需明确确认替换')
          const atomicJournals = ['delete','truncate','persist']
          for (const namespace of ['main','relation_review']) {
            const mode = db.prepare('PRAGMA '+namespace+'.journal_mode').get().journal_mode
            if (!atomicJournals.includes(mode)) throw new Error('关系确认需要支持双库原子提交的 SQLite 回滚日志模式')
          }
          this.relations.confirm(endpoints,{ from:candidate.from,to:candidate.to,type:candidate.type,reason })
        } else if (status === 'deferred') {
          const last = candidate.decisions.at(-1)
          if (last?.decision === 'defer' && last.reviewer === reviewer && (last.reason ?? '') === reason) return candidate
        }
        const decision = { decision:input.decision, status, reviewer, at:now(),
          ...(reason ? { reason } : {}),
          ...(input.replace_existing ? { replace_existing:true } : {}) }
        const decisions = [...candidate.decisions,decision]
        db.prepare('UPDATE '+table+' SET status=?,decisions=? WHERE dataset=? AND id=?')
          .run(status,JSON.stringify(decisions),this.log.dataset,id)
        return { ...candidate,status,decisions }
      })
    } finally { db.exec('DETACH DATABASE relation_review') }
  }
}
