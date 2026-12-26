
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from '../node-sqlite.mjs'
import { isDeepStrictEqual } from 'node:util'
import { MemoryRelations, references } from './memory-relations.mjs'
import { comparableDefinitions, inspectRelations, inspectUpperRelations } from './relation-inspection.mjs'
import { adviceSnapshot, buildAdviceCandidate, readAdviceQuotes, relationAdviceText as text,
  relationAiHash as aiHash, revalidateAdvicePair } from './relation-ai-advice.mjs'
import { RelationAiJobs } from '../inspection/job-queue.mjs'
import { taskCapabilities } from '../inspection/inspection-model-provider.mjs'
import { promotionTasks } from '../inspection/promotion-recommendations.mjs'
import { profileRecommendationLayer, profileRecommendationTask } from '../profiles/profile-recommendations.mjs'
import { initializeRelationStore, maintenanceDataset } from './relation-maintenance-store.mjs'

const weekMs = 7 * 24 * 60 * 60 * 1000
const nextWeek = at => new Date(at + weekMs).toISOString()
const automationOff = { enabled:false, next_scan_at:null }
const active = new Set(['pending','deferred'])
const scopeFilter = ' WHERE dataset=? AND (? IS NULL OR workspace_id=?) AND (? IS NULL OR project_id=?)'
const pendingFilter = " AND status IN ('pending','deferred')"
const openFilter = " AND status='open'"
const adviceActions = {
  review_existing:new Set(['keep','replace','remove']),
  discover_existing:new Set(['add']),
  match_new:new Set(['add'])
}
const adviceTypes = new Set(['same','difference','related','update'])
const outcomes = { confirm:'confirmed', reject:'rejected', defer:'deferred' }
const samePair = (edge, candidate)=>(edge.from === candidate.from && edge.to === candidate.to) ||
  (edge.from === candidate.to && edge.to === candidate.from)
const now = ()=>new Date().toISOString()

function decode(row) {
  return row && { ...JSON.parse(row.payload), status:row.status, first_seen:row.first_seen,
    last_seen:row.last_seen, decisions:JSON.parse(row.decisions) }
}

function endpointDetails(node) {
  const { id,title,body,workspace_id,project_id,context_id,revision,scope,versions,archive_id,status } = node
  return { id,title,body,workspace_id,project_id,context_id,revision,scope,versions,archive_id,status }
}

function writeAiAdvice(db, dataset, candidate) {
  const { id,workspace_id,project_id,ai } = candidate
  const stamp = now()
  const row = db.prepare(`
    INSERT INTO candidates(dataset,id,workspace_id,project_id,payload,first_seen,last_seen)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(dataset,id) DO UPDATE SET
      payload=CASE WHEN candidates.status IN ('pending','deferred') THEN
        json_set(CASE WHEN json_type(candidates.payload,'$.ai') IS NULL
          THEN json_set(candidates.payload,'$.rule',json('true'))
          ELSE candidates.payload END,'$.ai',json(?))
        ELSE candidates.payload END,
      last_seen=excluded.last_seen
    RETURNING status
  `).get(dataset,id,workspace_id,project_id,JSON.stringify(candidate),stamp,stamp,JSON.stringify(ai))
  return { id,status:row.status }
}

const upperScope = workspace_id=>({workspace_id:workspace_id || '',project_id:'',context_id:'',include_shared:true})
const aiSameScope = (node,scope)=>Boolean(node) && (scope.project_id ?
  node.level==='project' && node.workspace_id===scope.workspace_id &&
  node.project_id===scope.project_id && (node.context_id==null || node.context_id===scope.context_id) :
  node.level===(scope.workspace_id ? 'company' : 'personal') && !node.project_id &&
  (node.workspace_id || '')===scope.workspace_id &&
  (node.entry_type==='memory' || node.provenance?.kind==='published_wiki'))
const crossTypes = new Set(['same','difference','reference'])
const projectKey = ({ workspace_id,project_id })=>JSON.stringify([workspace_id,project_id])
const scopeKey = ({ workspace_id,project_id,context_id })=>JSON.stringify([workspace_id,project_id,context_id])
const pairKey = (a,b)=>JSON.stringify([a,b].sort())
const searchableNode = node=>({ ...node,text:node.body,
  concept_key:node.record?.concept_key ?? node.attributes?.concept_key })
const projectEntries = (inspection,scope)=>[...inspection.nodes.values()].filter(node=>
  aiSameScope(node,scope) && node.status==='published' && (scope.include_shared || node.context_id!==null))
const conceptKey = node=>node.record?.concept_key ?? node.attributes?.concept_key

function referenceTargets(node) {
  const declared = [node.record?.reference_ids,node.attributes?.reference_ids].filter(Array.isArray).flat()
  return new Set([...references(node.body),...declared])
}

function explicitReference(from,to,targets=referenceTargets(from)) {
  return [to.id,to.entry_id,to.record_id].some(id=>targets.has(id))
}

const sourceUpdatedAt=(nodes,committedAt)=>committedAt ?? Math.max(0,...nodes.map(node=>Date.parse(node.updated_at) || 0))

function planCrossJobs(scope, scopes, inspect, stored, relations, changed, at, committedAt) {
  const entries = projectEntries(inspect(scope),scope)
  const stride = 10
  const week = Math.floor(at/weekMs)
  const offset = entries.length ? (week*stride)%entries.length : 0
  const seeds = changed ? entries.filter(node=>changed.has(node.entry_id)).slice(0,stride) :
    [...entries.slice(offset),...entries.slice(0,offset)].slice(0,stride)
  if (!seeds.length) return [[],[]]
  const peers = scopes.filter(other=>other.workspace_id===scope.workspace_id && other.project_id!==scope.project_id &&
    (changed || scope.project_id<other.project_id))
  if (!peers.length) return [[],[]]
  const peersOffset = week%peers.length
  const sourceReferences = new Map(seeds.map(node=>[node.id,referenceTargets(node)]))
  const edges = new Map()
  for (const edge of stored) {
    const key = pairKey(edge.from,edge.to)
    edges.set(key,edges.has(key) ? false : edge)
  }
  const reviews = []
  const targetsByProject = new Map()
  for (const peer of [...peers.slice(peersOffset),...peers.slice(0,peersOffset)]) {
    const targets = projectEntries(inspect(peer),peer)
    const byId = new Map(targets.map(node=>[node.id,node]))
    if (!byId.size) continue
    const cross = { project_id:peer.project_id,context_id:peer.context_id }
    const jobs = targetsByProject.get(peer.project_id) ?? []
    targetsByProject.set(peer.project_id,jobs)
    const seen = new Set()
    const searchable = targets.map(searchableNode)
    const targetReferences = new Map(targets.map(node=>[node.id,referenceTargets(node)]))
    function add(seed,target,task,existing,ruleType) {
      const key = pairKey(seed.id,target.id)
      if (seen.has(key)) return
      seen.add(key)
      const endpoints = [seed,target]
      const ordered = [[seed.id,seed.revision,scope.context_id],[target.id,target.revision,peer.context_id]]
        .sort(([a],[b])=>a.localeCompare(b))
      const id = aiHash([scope.workspace_id,'cross-project',ordered,existing])
      const job = { id,task,from:seed.id,to:target.id,cross,source_updated_at:sourceUpdatedAt(endpoints,committedAt),
        snapshot:adviceSnapshot(scope,endpoints,existing,cross),...(ruleType ? { rule_type:ruleType } : {}) }
      if (task==='review_existing') reviews.push(job)
      else jobs.push(job)
    }
    if (!changed) {
      const sources = new Map(entries.map(node=>[node.id,node]))
      for (const {from,to} of stored) {
        const source = sources.get(from) ?? sources.get(to)
        const target = byId.get(from) ?? byId.get(to)
        const edge = edges.get(pairKey(from,to))
        if (source && target && edge && !edge.automatic && crossTypes.has(edge.type)) {
          add(source,target,'review_existing',edge)
        }
      }
    }
    for (const seed of seeds) {
      const hints = new Map()
      const commonConcepts = []
      for (const target of targets) {
        if (explicitReference(seed,target,sourceReferences.get(seed.id)) ||
            explicitReference(target,seed,targetReferences.get(target.id))) hints.set(target.id,'reference')
        else if (conceptKey(seed) && conceptKey(seed)===conceptKey(target)) commonConcepts.push(target.id)
      }
      for (const id of commonConcepts) hints.set(id,'same')
      const search = [searchableNode(seed),...searchable]
      for (const { id } of relations.suggestions(search,seed.id,[],[peer.project_id])) {
        if (byId.has(id) && !hints.has(id)) hints.set(id,null)
      }
      for (const [id,ruleType] of hints) {
        if (!edges.has(pairKey(seed.id,id))) {
          add(seed,byId.get(id),changed ? 'match_new' : 'discover_existing',null,ruleType)
        }
      }
    }
  }
  // Each other project can contribute before a single project fills the budget.
  const ordered = [...targetsByProject.values()]
  const jobs = []
  const rounds = Math.max(0,...ordered.map(group=>group.length))
  for (let i=0;i<rounds;i++) {
    for (const group of ordered) if (group[i]) jobs.push(group[i])
  }
  return [reviews,jobs]
}

function pairJob(scope,endpoints,task,existing,ruleType,committedAt) {
  const ordered=endpoints.map(node=>[node.id,node.revision]).sort(([a],[b])=>a.localeCompare(b))
  const comparison=task==='review_existing' ? 'review_existing' : 'unlinked'
  return {id:aiHash([scope.workspace_id,scope.project_id,scope.context_id,comparison,ordered,existing]),
    task,from:endpoints[0].id,to:endpoints[1].id,source_updated_at:sourceUpdatedAt(endpoints,committedAt),
    snapshot:adviceSnapshot(scope,endpoints,existing),...(ruleType ? {rule_type:ruleType} : {})}
}

function planAiJobs(scope, inspection, relations, changed, at, committedAt) {
  const { nodes,candidates } = inspection
  const scoped = [...nodes.values()].filter(node=>aiSameScope(node,scope))
  const entries = scoped.filter(node=>node.status==='published')
  const updated = changed && entries.filter(node=>changed.has(node.entry_id) || changed.has(node.id))
  if (updated && !updated.length) return [[]]
  const stored = relations.stored().filter(edge=>aiSameScope(nodes.get(edge.from),scope) && aiSameScope(nodes.get(edge.to),scope))
  const searchable = entries.map(searchableNode)
  const known = relations.edges(searchable)
  const bySource = new Map()
  for (const candidate of candidates) {
    for (const id of [candidate.from,candidate.to]) {
      if (!bySource.has(id)) bySource.set(id,[])
      bySource.get(id).push(candidate)
    }
  }
  const jobs = []
  const seen = new Set()
  function add(task, from, to, existing=null, ruleType) {
    const endpoints = [nodes.get(from),nodes.get(to)]
    if (from===to || endpoints.some(node=>!aiSameScope(node,scope))) return
    if (!scope.include_shared && endpoints.every(node=>node.context_id==null)) return
    const job=pairJob(scope,endpoints,task,existing,ruleType,committedAt)
    if (!seen.has(job.id)) {
      seen.add(job.id)
      jobs.push(job)
    }
  }
  const isKnown = pair=>known.some(edge=>samePair(edge,pair)) || stored.some(edge=>samePair(edge,pair))
  if (!changed) {
    for (const edge of stored) {
      if (!edge.automatic && adviceTypes.has(edge.type)) add('review_existing',edge.from,edge.to,edge)
    }
  }
  const reviewJobs = jobs.splice(0)
  const stride = 10
  const offset = entries.length ? (Math.floor(at/weekMs)*stride)%entries.length : 0
  const seeds = updated ? updated.slice(0,stride) :
    [...entries.slice(offset),...entries.slice(0,offset)].slice(0,stride)
  const task = changed ? 'match_new' : 'discover_existing'
  // Include same-concept pairs even when lexical suggestions miss them, also on upper layers.
  const byConcept = new Map()
  for (const entry of entries) {
    const key=conceptKey(entry)
    if (!key) continue
    if (!byConcept.has(key)) byConcept.set(key,[])
    byConcept.get(key).push(entry)
  }
  for (const seed of seeds) {
    for (const other of byConcept.get(conceptKey(seed)) ?? []) {
      if (seed!==other && comparableDefinitions(seed,other) && !isKnown({from:seed.id,to:other.id}))
        add(task,seed.id,other.id,null,'difference')
    }
  }
  for (const seed of seeds) {
    for (const candidate of bySource.get(seed.id) ?? []) {
      if (!candidate.existing && !isKnown(candidate)) add(task,candidate.from,candidate.to,null,candidate.type)
    }
    for (const suggestion of relations.suggestions(searchable,seed.id,known)) {
      if (!isKnown({ from:seed.id,to:suggestion.id })) add(task,seed.id,suggestion.id)
    }
  }
  // A small rotating sample covers pairs without shared search terms.
  for (const seed of seeds) {
    const start = entries.indexOf(seed)
    for (let step=1; step<Math.min(entries.length,6); step++) {
      const target = entries[(start+step)%entries.length]
      if (!isKnown({ from:seed.id,to:target.id })) add(task,seed.id,target.id)
    }
  }
  return changed ? [jobs.slice(0,scope.max_pairs)] : [reviewJobs,jobs]
}

function currentEndpoints(candidate, { nodes,cross }) {
  const from = nodes.get(candidate.from)
  const to = nodes.get(candidate.to)
  if (!from || !to || from.revision !== candidate.revisions.from || to.revision !== candidate.revisions.to) return null
  if ([from,to].some(node=>(node.workspace_id || '') !== (candidate.workspace_id || ''))) return null
  if (candidate.cross) {
    if (!isDeepStrictEqual(candidate.cross,cross) || !crossTypes.has(candidate.type) ||
        ![from,to].some(node=>node.project_id===candidate.project_id) ||
        ![from,to].some(node=>node.project_id===cross.project_id) ||
        [from,to].some(node=>node.status!=='published')) return null
  } else {
    if ([from,to].some(node=>(node.project_id || '') !== (candidate.project_id || ''))) return null
    if (from.context_id !== to.context_id && from.context_id != null && to.context_id != null) return null
  }
  const usable = node=>node.status==='published' || candidate.type==='update' && node.status==='superseded'
  if (!usable(from) || !usable(to)) return null
  return [from,to]
}

function reviewableEndpoints(candidate, inspection, stored) {
  if (!inspection) return null
  const endpoints = currentEndpoints(candidate,inspection)
  const reviewingExisting = ['keep','remove'].includes(candidate.ai?.action)
  if (!endpoints || (!reviewingExisting && candidate.type==='update' &&
      !inspection.candidates.some(item=>item.id===candidate.id))) return null
  const existing = stored.filter(edge=>samePair(edge,candidate))
  return existing.length<2 && isDeepStrictEqual(existing[0] ?? null,candidate.existing) ? endpoints : null
}

function scopeValues(dataset, { workspaceId=null,projectId=null }) {
  return [dataset,workspaceId,workspaceId,projectId,projectId]
}

function candidateScope(candidate) {
  return { workspaceId:candidate.workspace_id,projectId:candidate.project_id,
    ...(!candidate.rule && typeof candidate.ai?.context_id==='string' ? { contextId:candidate.ai.context_id } : {}) }
}

function pendingCandidates(rows, validate) {
  return rows.flatMap(row=>{
    const candidate = { ...JSON.parse(row.payload),status:row.status }
    const endpoints = validate(candidate)
    return endpoints ? [{ candidate,endpoints }] : []
  })
}

function redactCandidate(candidate) {
  const { id,workspace_id,project_id,type,status } = candidate
  return { id,workspace_id,project_id,type,status:active.has(status) ? 'stale' : status,
    ...(candidate.cross ? { cross_project:true } : {}),
    evidence:'条目已超出可访问范围',endpoints:[],decisions:[] }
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
  constructor(root, db) {
    this.db = db
    this.file = path.join(root,'nebula.sqlite3')
    this.dataset = maintenanceDataset
  }

  withConnection(use, { readOnly=false } = {}) {
    if (!readOnly) return use(this.db)
    const reader = new DatabaseSync(this.file,{ readOnly:true })
    try {
      reader.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000')
      return use(reader)
    } finally { reader.close() }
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

  recordAdvice(candidate) {
    return this.withConnection(db=>writeAiAdvice(db,this.dataset,candidate))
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
        const candidateSeen = db.prepare(`
          UPDATE candidates SET last_seen=?,payload=CASE WHEN json_type(payload,'$.ai')='object'
            THEN json_set(payload,'$.rule',json('true'),'$.evidence',?) ELSE payload END
          WHERE dataset=? AND id=?
        `)
        let newCandidates = 0
        for (const candidate of result.candidates) {
          newCandidates += candidateInsert.run(this.dataset,candidate.id,candidate.workspace_id,candidate.project_id,
            JSON.stringify(candidate),stamped,stamped).changes
          candidateSeen.run(stamped,candidate.evidence,this.dataset,candidate.id)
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
        const report = scanReport(result,{ stamped,trigger,workspaceId,projectId,newCandidates })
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

function scanReport(result,{ stamped=now(),trigger='manual',workspaceId,projectId,newCandidates=0 } = {}) {
  return { id:randomUUID(), checked_at:stamped, trigger, scope:{ workspace_id:workspaceId,project_id:projectId },
    checked_nodes:result.nodes.size, issue_count:result.issues.length, candidate_count:result.candidates.length,
    new_candidates:newCandidates, issues:result.issues,candidate_ids:result.candidates.map(item=>item.id) }
}

export function auditRelations(root, selection = {}) {
  const { result } = scanRelations(root,selection)
  return scanReport(result,selection)
}

function scanRelations(root, { workspaceId,projectId }) {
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
    if (![2,3].includes(db.prepare('PRAGMA user_version').get().user_version)) throw new Error('关系巡检需要星域正式 SQLite 库')
    if (workspaceId && !db.prepare('SELECT 1 FROM workspaces WHERE workspace_id=?').get(workspaceId)) {
      throw new Error('巡检工作空间未登记')
    }
    if (projectId) {
      const row = db.prepare('SELECT value FROM workspace_state WHERE workspace_id=?').get(workspaceId)
      if (!Object.hasOwn(JSON.parse(row?.value ?? '{}').projects ?? {},projectId)) throw new Error('巡检项目未登记')
    }
    const result = inspectRelations(db,root,{ workspaceId,projectId })
    db.exec('COMMIT')
    return { result,inspectedAt }
  } finally { db.close() }
}

export class RelationMaintenance {
  constructor(root, database) {
    this.root = root
    this.database = database
    initializeRelationStore(database.db,root)
    this.log = new MaintenanceLog(root,database.db)
    this.relations = new MemoryRelations(root,database)
    this.aiJobs = new RelationAiJobs(this.log)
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

  candidateInspection(candidate) {
    if (!candidate.project_id && candidate.ai) {
      const scope=upperScope(candidate.workspace_id)
      return this.aiScopeAvailable(scope) ? this.aiInspection(scope) : null
    }
    if (!candidate.cross) {
      const selection = candidateScope(candidate)
      if (selection.contextId!==undefined && !this.aiScopeAvailable({
        workspace_id:selection.workspaceId,project_id:selection.projectId,context_id:selection.contextId
      })) return null
      return inspectRelations(this.database.db,this.root,{ ...selection,checkFiles:false })
    }
    const scope = { workspace_id:candidate.workspace_id,project_id:candidate.project_id,
      context_id:candidate.ai.context_id }
    return this.crossInspection(scope,candidate.cross)
  }

  candidateValidation(inspection, stored) {
    const cache = new Map()
    return candidate=>{
      if (candidate.cross) return reviewableEndpoints(candidate,this.candidateInspection(candidate),stored)
      const scope = candidateScope(candidate)
      if (scope.contextId===undefined) return reviewableEndpoints(candidate,inspection,stored)
      const key = JSON.stringify(scope)
      if (!cache.has(key)) cache.set(key,this.candidateInspection(candidate))
      return reviewableEndpoints(candidate,cache.get(key),stored)
    }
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
    const reviewable = pendingCandidates(pending,this.candidateValidation(inspection,stored))
    return { ...status,pending_count:reviewable.length,
      ai_pending_count:reviewable.filter(({candidate})=>candidate.ai).length }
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
      return pendingCandidates(rows,this.candidateValidation(inspection,this.relations.stored())).map(({candidate:item,endpoints})=>({
        id:item.id, workspace_id:item.workspace_id, project_id:item.project_id,
        type:item.type, status:item.status,
        ...(item.ai ? { ai_task:item.ai.task, ai_action:item.ai.action,...(item.ai.finding ? {finding:item.ai.finding} : {}) } : {}),
        ...(item.cross ? { cross_project:true } : {}),
        titles:endpoints.map(node=>node.title)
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

  recordAudit(selection) {
    const { result,inspectedAt } = scanRelations(this.root,selection)
    return this.log.record(result,{ ...selection,full:true,inspectedAt })
  }

  manualAudit(input = {}) {
    this.recordAudit(this.statusScope(input))
    return this.settings(input)
  }

  runDue(at = Date.now()) {
    const { enabled,next_scan_at:due } = this.automation()
    if (!enabled || !due || Date.parse(due)>at) return null
    try { return this.recordAudit({ trigger:'weekly',due,at }) }
    catch (error) {
      try { this.log.recordAutomaticFailure(due) } catch { /* 维护记录无法写入时，保留已到期的计划以便重试。 */ }
      throw error
    }
  }

  committed(changes) {
    if (!changes.entries.length && !changes.archives.length) return
    if (this.automation().enabled) {
      const result = inspectRelations(this.database.db,this.root,{ changes })
      this.log.record(result)
    }
    this.flushAiChanges()
  }

  aiInspection(scope) {
    if (!scope.project_id) return inspectUpperRelations(this.database.db,scope.workspace_id)
    return inspectRelations(this.database.db,this.root,{ workspaceId:scope.workspace_id,
      projectId:scope.project_id,contextId:scope.context_id,checkFiles:false })
  }

  aiInspections() {
    const cache = new Map()
    return scope=>{
      const key = scopeKey(scope)
      if (!cache.has(key)) cache.set(key,this.aiInspection(scope))
      return cache.get(key)
    }
  }

  flushAiChanges(at=Date.now()) {
    const db = this.database.db
    const events = db.prepare(`
      WITH changes AS (
        SELECT e.entry_id,e.event_id,e.committed_at,m.workspace_id,m.project_id,m.context_id
        FROM relation_ai_changes e JOIN memory_entries m USING(entry_id)
        UNION ALL
        SELECT entry_id,event_id,committed_at,NULL,NULL,NULL FROM relation_ai_archive_changes
      )
      SELECT * FROM changes WHERE event_id IN (
        SELECT event_id FROM changes GROUP BY event_id ORDER BY min(committed_at),event_id LIMIT 20
      )
      ORDER BY committed_at,event_id,entry_id
    `).all()
    if (!events.length) return
    const policy = this.automation().enabled ? this.aiJobs.policy() : null
    const scopes = new Map()
    const affected = new Set(events.map(event=>event.workspace_id).filter(Boolean))
    const bindings = policy?.enabled ? this.aiProjectScopes(affected) : []
    const inspect = this.aiInspections()
    const stored = policy?.enabled ? this.relations.stored() : []
    for (const scope of bindings) {
      const key = projectKey(scope)
      if (!scopes.has(key)) scopes.set(key,[])
      scopes.get(key).push(scope)
    }
    const batches = new Map()
    for (const event of events) {
      const key = JSON.stringify([event.event_id,projectKey(event)])
      if (!batches.has(key)) batches.set(key,[])
      batches.get(key).push(event)
    }
    const acknowledge = ['relation_ai_changes','relation_ai_archive_changes'].map(table=>
      db.prepare('DELETE FROM '+table+' WHERE event_id=? AND entry_id IN (SELECT value FROM json_each(?))'))
    for (const batch of batches.values()) {
      const planned = []
      const committedAt=Math.max(...batch.map(event=>event.committed_at))
      if (policy?.enabled && !batch[0].project_id) {
        const scope=upperScope(batch[0].workspace_id)
        const changed=new Set(batch.filter(event=>event.committed_at>=policy.enabled_at).map(event=>event.entry_id))
        if (changed.size && this.aiScopeAvailable(scope)) planned.push({scope,groups:
          planAiJobs({...scope,max_pairs:policy.max_pairs},inspect(scope),this.relations,changed,at,committedAt)})
      }
      for (const scope of scopes.get(projectKey(batch[0])) ?? []) {
        const entries = batch.filter(event=>event.committed_at>=policy.enabled_at &&
          (event.context_id==null || event.context_id===scope.context_id)).map(event=>event.entry_id)
        if (!entries.length) continue
        const inspection = inspectRelations(db,this.root,{
          workspaceId:scope.workspace_id,projectId:scope.project_id,contextId:scope.context_id,
          changes:{ entries,archives:[] },checkFiles:false
        })
        const changed = new Set(entries)
        const groups = planAiJobs({...scope,max_pairs:policy.max_pairs},inspection,this.relations,changed,at,committedAt)
        const [,crossJobs] = planCrossJobs(scope,bindings,inspect,stored,this.relations,changed,at,committedAt)
        planned.push({scope,groups:[...groups,crossJobs]})
      }
      if (planned.length) this.aiJobs.enqueue(planned,at,policy.enabled_at)
      const ids=JSON.stringify(batch.map(event=>event.entry_id))
      for (const remove of acknowledge) remove.run(batch[0].event_id,ids)
    }
  }

  reviewScope(input) {
    if (input.project_id) return this.scope(input)
    const scope=upperScope(input.workspace_id)
    if (input.context_id || !this.aiScopeAvailable(scope)) throw new Error('关系巡检范围无效')
    return [this.log.dataset,scope.workspace_id,scope.project_id]
  }

  scope({ workspace_id,project_id }) {
    const workspace = this.database.readRecord('workspaces','',text(workspace_id,'工作空间',128))
    if (workspace?.storage !== 'native' ||
      !Object.hasOwn(this.database.businessMetadata(workspace_id).projects ?? {},text(project_id,'项目',128))) {
      throw new Error('候选关系范围须为已登记的原生空间和项目')
    }
    return [this.log.dataset,workspace_id,project_id]
  }

  aiScope(input) {
    this.scope(input)
    const { workspace_id,project_id,context_id } = input
    if (typeof context_id!=='string' || !/^C[0-9]+$/.test(context_id)) throw new Error('AI 维护目录上下文无效')
    return { workspace_id,project_id,context_id }
  }

  aiBindings({ projects,workspaces,contexts } = {}) {
    const rows = this.database.db.prepare(`
      SELECT b.workspace_id,b.project_id,b.context_id,b.value
      FROM project_bindings b JOIN workspaces w USING(workspace_id)
      WHERE w.storage='native' AND b.binding_owner='data-agent'
      ORDER BY b.workspace_id,b.project_id,b.context_id
    `).all()
    const shared = new Set()
    return rows.flatMap(({ workspace_id,project_id,context_id,value })=>{
      const key = JSON.stringify([workspace_id,project_id])
      if (projects && !projects.has(key) || workspaces && !workspaces.has(workspace_id) ||
          contexts && !contexts.has(scopeKey({workspace_id,project_id,context_id}))) return []
      if (!Object.hasOwn(this.database.businessMetadata(workspace_id).projects ?? {},project_id)) return []
      if (this.aiBindingAllowed && !this.aiBindingAllowed(workspace_id,JSON.parse(value))) return []
      const include_shared = !shared.has(key)
      shared.add(key)
      return [{ workspace_id,project_id,context_id,include_shared }]
    })
  }

  aiProjectScopes(workspaces) {
    const scopes = this.aiBindings({ workspaces })
    const found = new Set(scopes.map(projectKey))
    for (const {workspace_id} of this.database.db.prepare("SELECT workspace_id FROM workspaces WHERE storage='native' ORDER BY workspace_id").iterate()) {
      if (workspaces && !workspaces.has(workspace_id)) continue
      const projects = this.database.businessMetadata(workspace_id).projects ?? {}
      for (const project_id of Object.keys(projects).sort()) {
        const scope = {workspace_id,project_id,context_id:'',include_shared:true}
        if (!found.has(projectKey(scope))) scopes.push(scope)
      }
    }
    return scopes
  }

  aiScopeAvailable(scope) {
    if (!scope.project_id) return !scope.context_id && (!scope.workspace_id ||
      this.database.readRecord('workspaces','',scope.workspace_id)?.storage==='native')
    const workspace = this.database.readRecord('workspaces','',scope.workspace_id)
    if (workspace?.storage!=='native' ||
        !Object.hasOwn(this.database.businessMetadata(scope.workspace_id).projects ?? {},scope.project_id)) return false
    if (scope.context_id==='') return true
    return this.aiBindings({ projects:new Set([projectKey(scope)]) })
      .some(candidate=>scopeKey(candidate)===scopeKey(scope))
  }

  inspectorStatus() {
    const state = this.settings()
    return { ...this.aiSettings(),pending_review:state.ai_pending_count ?? 0 }
  }

  aiSettings() {
    return { ...this.aiJobs.status(),maintenance_enabled:this.automation().enabled }
  }

  aiStatus(input) {
    return { ...this.aiJobs.status(this.aiScope(input)),maintenance_enabled:this.automation().enabled }
  }

  configureAi(input, at=Date.now()) {
    const { enabled,max_pairs } = input
    if (Object.keys(input).some(key=>!['enabled','max_pairs'].includes(key)) ||
        (enabled===undefined && max_pairs===undefined) || (enabled!==undefined && typeof enabled!=='boolean')) {
      throw new Error('AI 维护开关须为布尔值，或提供任务上限')
    }
    if (max_pairs!==undefined && (!Number.isInteger(max_pairs) || max_pairs<1 || max_pairs>5)) {
      throw new Error('每次 AI 任务上限须为 1 至 5')
    }
    return { ...this.aiJobs.configure(enabled,max_pairs,at),maintenance_enabled:this.automation().enabled }
  }

  // Search supplies only visible IDs. Re-read the authoritative scope, revisions and existing edges.
  requestDefinitionCheck(workspace,project,context,from,to) {
    const db=this.database.db
    if (db.isTransaction || !this.automation().enabled) return 'disabled'
    const policy=this.aiJobs.policy()
    if (!policy?.enabled) return 'disabled'
    const scope=project ? this.aiProjectScopes(new Set([workspace])).find(item=>
      item.project_id===project && (context ? item.context_id===context : item.include_shared)) : upperScope(workspace)
    if (!scope || !this.aiScopeAvailable(scope)) return 'unavailable'
    const {endpoints,existing}=this.adviceContext({...scope,from,to})
    if (!comparableDefinitions(...endpoints) || existing) return 'excluded'
    const job=pairJob(scope,endpoints,'discover_existing',null,'difference')
    const previous=db.prepare('SELECT status FROM relation_ai_jobs WHERE dataset=? AND id=?').get(this.log.dataset,job.id)
    if (previous) return previous.status
    return this.aiJobs.enqueue([{scope,groups:[[job]]}],Date.now(),policy.enabled_at) ? 'pending' : 'unchanged'
  }

  runAiDue(at=Date.now()) {
    this.flushAiChanges(at)
    if (!this.automation().enabled) return 0
    const policy = this.aiJobs.policy()
    if (!policy?.enabled || policy.next_scan_at>at) return 0
    const bindings = this.aiProjectScopes()
    const inspect = this.aiInspections()
    const stored = this.relations.stored()
    const batches = bindings.map(scope=>({scope,groups:[
      ...planAiJobs(scope,inspect(scope),this.relations,null,at),
      ...planCrossJobs(scope,bindings,inspect,stored,this.relations,null,at)
    ]}))
    const workspaces=this.database.db.prepare("SELECT workspace_id FROM workspaces WHERE storage='native' ORDER BY workspace_id").all()
    for (const scope of [upperScope(null),...workspaces.map(row=>upperScope(row.workspace_id))]) {
      batches.push({scope,groups:planAiJobs(scope,inspect(scope),this.relations,null,at)})
    }
    return this.aiJobs.enqueue(batches,at,policy.enabled_at,true)
  }

  crossInspection(scope, cross) {
    const peer = { workspace_id:scope.workspace_id,...cross }
    const keys = new Set([projectKey(scope),projectKey(peer)])
    if (keys.size!==2) return null
    if (!this.aiScopeAvailable(scope) || !this.aiScopeAvailable(peer)) return null
    const local = this.aiInspection(scope)
    const remote = this.aiInspection(peer)
    const nodes = new Map([...local.nodes,...remote.nodes])
    return { nodes,candidates:[],cross }
  }

  currentAiPair(scope, job) {
    return revalidateAdvicePair(job,()=>this.aiScopeAvailable(scope),
      ()=>this.adviceContext({ ...scope,from:job.from,to:job.to },job.cross))
  }

  retryFailedInspectionJob(id,at=Date.now()) {
    const config=this.database.readRecord('settings','','inspection-model')
    if(!this.automation().enabled || !this.aiJobs.policy()?.enabled || !config?.enabled) throw new Error('请先开启巡检配置')
    return this.aiJobs.retryFailed(text(id,'巡检任务编号',128),at,config,taskCapabilities(config))
  }

  claimAi(input, at=Date.now()) {
    return this.claimAiTask(this.aiScope(input),at)
  }

  claimAiInstance(at=Date.now(), profiles, capabilities, since, scopes) {
    return this.claimAiTask(null,at,profiles,capabilities,since,scopes)
  }

  claimAiTask(scope, at, profiles, capabilities, since, scopes) {
    if (!this.automation().enabled || !this.aiJobs.policy()?.enabled) return null
    for (let checked=0; checked<5; checked++) {
      const job = this.aiJobs.claim(scope,at,Boolean(profiles),capabilities,since,scopes)
      if (!job) return null
      if (promotionTasks.includes(job.task)) {
        const data=profiles?.service.promotionRecommendations.claim(job.scope,job)
        if (data) {
          if(scopes && !scopes.all && !(scopes.workspaces??[]).includes(job.scope.workspace_id)) {
            const permitted=new Set((scopes.projects??[]).filter(p=>p.workspace_id===job.scope.workspace_id).map(p=>p.project_id))
            data.projects=data.projects.filter(p=>permitted.has(p.id))
            // Workspace candidates concern a higher layer than a project-only model grant.
            data.existing_targets=[]
          }
          return {...job,...data}
        }
        this.aiJobs.finish(scope,job.id,job.lease,at,()=>({status:'stale'}))
        continue
      }
      if (job.task===profileRecommendationTask) {
        const source = profiles.claim(job.scope,job)
        if (source) return {...job,scope:{...job.scope,layer:profileRecommendationLayer(job.scope)},source}
        this.aiJobs.finish(scope,job.id,job.lease,at,()=>({status:'stale'}))
        continue
      }
      const pair = this.currentAiPair(job.scope,job)
      if (pair) {
        const endpoints = pair.endpoints.map(endpointDetails)
        if (!scope) {
          const projects = job.scope.project_id ? this.database.businessMetadata(job.scope.workspace_id).projects : {}
          for (const endpoint of endpoints) {
            endpoint.project_name = projects[endpoint.project_id]?.name ?? endpoint.project_id
            endpoint.body_truncated = endpoint.body.length>12000
            endpoint.body = endpoint.body.slice(0,12000)
          }
        }
        return { ...job,...(job.cross ? { cross_project:true } : {}),endpoints,existing:pair.existing }
      }
      this.aiJobs.finish(scope,job.id,job.lease,at,()=>({status:'stale'}))
    }
    return null
  }

  finishAi(input, at=Date.now()) {
    return this.finishAiTask(this.aiScope(input),input,at)
  }

  finishAiInstance(input, at=Date.now(), profiles) {
    return this.finishAiTask(null,input,at,profiles)
  }

  finishAiTask(scope, input, at, profiles) {
    if (!this.automation().enabled) throw new Error('关系自动维护已关闭')
    const id = text(input.id,'AI 任务编号',128)
    const lease = text(input.lease,'任务领取记录',128)
    return this.aiJobs.finish(scope,id,lease,at,(job,ledger,jobScope)=>{
      if (promotionTasks.includes(job.task)) {
        if (!profiles) throw new Error('此任务须通过实例巡检入口提交')
        return profiles.service.promotionRecommendations.finish(jobScope,job,input,at)
      }
      if (job.task===profileRecommendationTask) {
        if (!profiles) throw new Error('此任务须通过实例巡检入口提交')
        return profiles.finish(jobScope,job,input,at)
      }
      const pair = this.currentAiPair(jobScope,job)
      if (!pair) return {status:'stale'}
      if (input.retry===true) return {status:'retry'}
      const result = input.result
      if (!result || typeof result!=='object' || Array.isArray(result)) throw new Error('AI 任务结果无效')
      if (result.skip===true) return {status:'done'}
      const { action,type,reason,quotes } = result
      const candidate = this.draftAdvice({ ...jobScope,from:job.from,to:job.to,task:job.task,snapshot:job.snapshot,
        action,type,reason,quotes,finding:result.finding },pair)
      return {status:'done',candidate_id:writeAiAdvice(ledger,this.log.dataset,candidate).id}
    })
  }

  adviceContext(input, cross) {
    this.reviewScope(input)
    const contextId = input.context_id==='' ? '' : text(input.context_id,'目录上下文',128)
    const from = text(input.from,'起点记忆',512)
    const to = text(input.to,'终点记忆',512)
    if (from===to) throw new Error('须选择两条不同的记忆')
    const scope = { workspace_id:input.workspace_id,project_id:input.project_id,context_id:contextId }
    const inspection = cross ? this.crossInspection(scope,cross) : this.aiInspection(scope)
    const endpoints = [from,to].map(id=>inspection?.nodes.get(id))
    if (cross ? !aiSameScope(endpoints[0],scope) ||
          !aiSameScope(endpoints[1],{ workspace_id:scope.workspace_id,...cross }) ||
          endpoints.some(node=>node.status!=='published')
        : endpoints.some(node=>!aiSameScope(node,scope))) throw new Error('项目范围内的记忆不可用')
    const stored = this.relations.stored()
    const edges = stored.filter(edge=>samePair(edge,{ from,to }))
    if (edges.length>1) throw new Error('条目之间有多条关系，请先处理巡检问题')
    const existing = edges[0] ?? null
    const snapshot = adviceSnapshot(scope,endpoints,existing,cross)
    return { inspection,stored,endpoints,existing,snapshot }
  }

  advicePair(input) {
    const { endpoints,existing,snapshot } = this.adviceContext(input)
    return { endpoints:endpoints.map(endpointDetails), existing, snapshot }
  }

  submitAdvice(input) {
    return this.log.recordAdvice(this.draftAdvice(input,this.adviceContext(input)))
  }

  draftAdvice(input, { inspection,stored,endpoints,existing,snapshot }) {
    if (input.snapshot!==snapshot) throw new Error('条目或已有关系已变化，请重新读取后提交')
    const { task,action,type } = input
    const { cross } = inspection
    const types = cross ? crossTypes : adviceTypes
    if (!Object.hasOwn(adviceActions,task) || !adviceActions[task].has(action) || !types.has(type)) {
      throw new Error('AI 建议的任务、操作或关系类型无效')
    }
    if (action==='add' ? existing : !existing || existing.automatic ||
      (action==='replace' ? existing.type===type : existing.type!==type)) {
      throw new Error('建议操作与当前已有关系不符')
    }
    const reason = text(input.reason,'AI 建议依据',1200)
    const quotes = readAdviceQuotes(endpoints,input.quotes)
    const preserveDirection = ['update','reference'].includes(type) && ['keep','remove'].includes(action)
    let reverse = preserveDirection ? endpoints[0].id!==existing.from :
      type!=='update' && endpoints[0].id>endpoints[1].id
    if (type==='reference' && !preserveDirection) {
      if (!explicitReference(endpoints[0],endpoints[1]) && !explicitReference(endpoints[1],endpoints[0])) {
        throw new Error('引用建议须有指向目标记忆的明确引用')
      }
      reverse = !explicitReference(endpoints[0],endpoints[1])
    }
    if (reverse) {
      endpoints.reverse()
      quotes.reverse()
    }
    const candidate = buildAdviceCandidate(input,endpoints,existing,cross,reason,quotes)
    if (input.finding!=null) {
      if (!['equivalent','scope','version','insufficient','conflict'].includes(input.finding)) throw Error('口径判断无效')
      if (input.finding==='conflict' && (type!=='difference' || action==='remove')) throw Error('冲突须提交差异关系')
      // Version-specific alternatives are never mutually exclusive when their version sets are disjoint.
      const [left,right]=endpoints.map(node=>node.versions)
      const disjoint=Array.isArray(left) && Array.isArray(right) && left.length && right.length &&
        !left.some(version=>right.includes(version))
      candidate.ai.finding=input.finding==='conflict' && disjoint ? 'version' : input.finding
    }
    if (!reviewableEndpoints(candidate,inspection,stored)) throw new Error('条目状态或更新依据不足，无法登记建议')
    return candidate
  }

  list(input) {
    const scope = this.scope(input)
    const rows = this.log.withConnection(db=>db.prepare(slot('candidates',' ORDER BY first_seen,id')).all(...scope).map(decode),
      { readOnly:true }) ?? []
    if (!rows.some(candidate=>active.has(candidate.status) || candidate.ai)) return rows
    const inspection = inspectRelations(this.database.db,this.root,{
      workspaceId:input.workspace_id,projectId:input.project_id,checkFiles:false
    })
    const stored = this.relations.stored()
    const validate = this.candidateValidation(inspection,stored)
    return rows.map(candidate=>{
      if (candidate.cross || candidate.ai && !candidate.rule) {
        const pair = this.candidateInspection(candidate)
        if (!pair || ![candidate.from,candidate.to].every(id=>pair.nodes.has(id))) return redactCandidate(candidate)
        return { ...candidate,...(candidate.cross ? { cross_project:true } : {}),
          ...(active.has(candidate.status) && !reviewableEndpoints(candidate,pair,stored) ? { status:'stale' } : {}) }
      }
      return active.has(candidate.status) && !validate(candidate) ? { ...candidate,status:'stale' } : candidate
    })
  }

  detail(input) {
    const scope = this.reviewScope(input)
    const id = text(input.id,'候选编号',128)
    const candidate = this.log.withConnection(db=>decode(db.prepare(slot('candidates',' AND id=?')).get(...scope,id)),
      { readOnly:true })
    if (!candidate) throw new Error('在指定范围找不到候选')
    const inspection = this.candidateInspection(candidate)
    if (!inspection || candidate.cross && ![candidate.from,candidate.to].every(id=>inspection.nodes.has(id))) {
      return redactCandidate(candidate)
    }
    const projects = candidate.cross ? this.database.businessMetadata(candidate.workspace_id).projects : null
    const endpoints = [candidate.from,candidate.to].flatMap(id=>{
      const node = inspection.nodes.get(id)
      if (!node || (node.workspace_id || '')!==(candidate.workspace_id || '') ||
          !candidate.cross && (node.project_id || '')!==(candidate.project_id || '')) return []
      return [{ ...endpointDetails(node),...(candidate.cross ? {
        project_name:projects[node.project_id]?.name ?? node.project_id
      } : {}) }]
    })
    return { ...candidate,endpoints,...(candidate.cross ? { cross_project:true } : {}),
      ...(active.has(candidate.status) && !reviewableEndpoints(candidate,inspection,this.relations.stored()) ? { status:'stale' } : {}) }
  }

  review(input) {
    const scope = this.reviewScope(input)
    const id = text(input.id,'候选编号',128)
    const reviewer = text(input.reviewer,'审核人',160)
    const suppliedReason = input.reason === undefined ? '' : input.reason
    if (typeof suppliedReason !== 'string' || suppliedReason.length>1000) throw new Error('确认依据无效')
    const reason = suppliedReason.trim()
    if (!Object.hasOwn(outcomes,input.decision)) throw new Error('请选择确认、驳回或暂缓')
    if (input.replace_existing !== undefined && typeof input.replace_existing !== 'boolean') throw new Error('关系替换标记无效')
    if (input.remove_existing !== undefined && typeof input.remove_existing !== 'boolean') throw new Error('关系撤销标记无效')
    const db = this.database.db
    return this.database.transaction(()=>{
      this.reviewScope(input)
      const table = 'candidates'
      const row = db.prepare(slot(table,' AND id=?')).get(...scope,id)
      const candidate = decode(row)
      if (!candidate) throw new Error('在指定范围找不到候选')
      const inspection = this.candidateInspection(candidate)
      const hidden = !inspection || candidate.cross && ![candidate.from,candidate.to].every(id=>inspection.nodes.has(id))
      if (!active.has(candidate.status)) {
        if (candidate.status === 'stale' || candidate.status === outcomes[input.decision]) {
          return hidden ? redactCandidate(candidate) : candidate
        }
        throw new Error('候选已有终态')
      }
      let status = outcomes[input.decision]
      const keep = candidate.ai?.action==='keep'
      const remove = candidate.ai?.action==='remove'
      const endpoints = reviewableEndpoints(candidate,inspection,this.relations.stored())
      if (!endpoints) {
        status = 'stale'
      } else if (input.decision === 'confirm' && !keep) {
        if (remove && input.remove_existing !== true) throw new Error('需明确确认撤销已有关系')
        if (!remove && candidate.existing && input.replace_existing !== true) throw new Error('同一对条目已有关系，需明确确认替换')
        if (remove) this.relations.write(this.relations.stored().filter(edge=>!samePair(edge,candidate)))
        else this.relations.confirm(endpoints,{ from:candidate.from,to:candidate.to,type:candidate.type,reason })
      } else if (status === 'deferred') {
        const last = candidate.decisions.at(-1)
        if (last?.decision === 'defer' && last.reviewer === reviewer && (last.reason ?? '') === reason) return candidate
      }
      const decision = { decision:input.decision, status, reviewer, at:now(),
        ...(reason ? { reason } : {}),
        ...(status==='confirmed' && !keep && !remove && input.replace_existing ? { replace_existing:true } : {}),
        ...(status==='confirmed' && remove ? { remove_existing:true } : {}) }
      const decisions = [...candidate.decisions,decision]
      db.prepare('UPDATE '+table+' SET status=?,decisions=? WHERE dataset=? AND id=?')
        .run(status,JSON.stringify(decisions),this.log.dataset,id)
      const result = { ...candidate,status,decisions }
      return hidden ? redactCandidate(result) : result
    })
  }
}
