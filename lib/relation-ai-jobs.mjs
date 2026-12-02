import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { profileRecommendationTask } from './profile-recommendations.mjs'

export const inspectionTaskTypes = ['match_new','discover_existing','review_existing',profileRecommendationTask]

const weekly = 7 * 24 * 60 * 60 * 1000
const leaseTime = 5 * 60 * 1000
const retryWait = 60 * 1000
const maxAttempts = 3
const defaultPairs = 3
const statuses = ['pending','leased','done','stale','failed']

export const relationAiSchema = `
  CREATE TABLE IF NOT EXISTS relation_inspector_authorization (
    dataset TEXT PRIMARY KEY, token_hash TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS relation_ai_automation (
    dataset TEXT PRIMARY KEY, enabled INTEGER NOT NULL, max_pairs INTEGER NOT NULL,
    enabled_at INTEGER NOT NULL, next_scan_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS relation_ai_jobs (
    dataset TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, context_id TEXT NOT NULL,
    payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempt INTEGER NOT NULL DEFAULT 0,
    available_at INTEGER NOT NULL, lease TEXT, lease_until INTEGER, candidate_id TEXT,
    PRIMARY KEY (dataset,id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS relation_ai_jobs_scope
    ON relation_ai_jobs(dataset,workspace_id,project_id,context_id,status,available_at);
`

const projectWhere = 'dataset=? AND workspace_id=? AND project_id=?'
const scopeWhere = projectWhere+' AND context_id=?'
const datasetWhere = 'dataset=?'
const claimWhere = scopeWhere+" AND coalesce(json_extract(payload,'$.cross.context_id'),'-')<>''"
const hashToken = token=>createHash('sha256').update(token).digest()
const hasSettings = db=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='relation_ai_automation'").get())

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export class RelationAiJobs {
  constructor(log) {
    this.log = log
  }

  keys(scope) {
    return [this.log.dataset,scope.workspace_id,scope.project_id,scope.context_id]
  }

  inspectorAuthorized(token) {
    if (typeof token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false
    const stored = this.inspectorHash()
    return Boolean(stored && timingSafeEqual(Buffer.from(stored,'hex'),hashToken(token)))
  }

  inspectorHash() {
    return this.log.withConnection(db=>{
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='relation_inspector_authorization'").get()) return null
      return db.prepare('SELECT token_hash FROM relation_inspector_authorization WHERE dataset=?')
        .get(this.log.dataset)?.token_hash
    },{readOnly:true})
  }

  setInspectorAuthorization(enabled) {
    return this.log.withConnection(db=>transaction(db,()=>{
      if (!enabled) {
        db.prepare('DELETE FROM relation_inspector_authorization WHERE dataset=?').run(this.log.dataset)
        return null
      }
      const token = randomBytes(32).toString('base64url')
      db.prepare('INSERT INTO relation_inspector_authorization VALUES (?,?) ON CONFLICT(dataset) DO UPDATE SET token_hash=excluded.token_hash')
        .run(this.log.dataset,hashToken(token).toString('hex'))
      return token
    }))
  }

  policyFrom(db) {
    if (!hasSettings(db)) return undefined
    return db.prepare('SELECT enabled,max_pairs,enabled_at,next_scan_at FROM relation_ai_automation WHERE dataset=?')
      .get(this.log.dataset)
  }

  policy() {
    return this.log.withConnection(db=>this.policyFrom(db),{readOnly:true})
  }

  status(scope) {
    const counts = Object.fromEntries(statuses.map(status=>[status,0]))
    return this.log.withConnection(db=>{
      const settings = this.policyFrom(db)
      if (!settings) return undefined
      const condition = scope ? scopeWhere : 'dataset=?'
      const keys = scope ? this.keys(scope) : [this.log.dataset]
      for (const row of db.prepare('SELECT status,count(*) AS n FROM relation_ai_jobs WHERE '+condition+' GROUP BY status').iterate(...keys)) {
        counts[row.status] = row.n
      }
      return { enabled:Boolean(settings.enabled),max_pairs:settings.max_pairs,counts,
        next_scan_at:settings.enabled ? new Date(settings.next_scan_at).toISOString() : null }
    },{readOnly:true}) ?? { enabled:false,max_pairs:defaultPairs,counts,next_scan_at:null }
  }

  configure(enabled, maxPairs, at) {
    this.log.withConnection(db=>transaction(db,()=>{
      const current = this.policyFrom(db)
      const nextEnabled = enabled ?? Boolean(current?.enabled)
      const uninterrupted = current?.enabled && nextEnabled
      db.prepare(`
        INSERT INTO relation_ai_automation(dataset,enabled,max_pairs,enabled_at,next_scan_at)
        VALUES (?,?,?,?,?) ON CONFLICT(dataset) DO UPDATE SET
          enabled=excluded.enabled,max_pairs=excluded.max_pairs,
          enabled_at=excluded.enabled_at,next_scan_at=excluded.next_scan_at
      `).run(this.log.dataset,Number(nextEnabled),maxPairs ?? current?.max_pairs ?? defaultPairs,
        uninterrupted ? current.enabled_at : at,uninterrupted ? current.next_scan_at : at+weekly)
    }))
    return this.status()
  }

  enqueue(batches, at, enabledAt, weeklyScan=false) {
    return this.log.withConnection(db=>transaction(db,()=>{
      const settings = this.policyFrom(db)
      if (!settings?.enabled || settings.enabled_at!==enabledAt || (weeklyScan && settings.next_scan_at>at)) return 0
      const add = db.prepare(`
        INSERT INTO relation_ai_jobs(dataset,workspace_id,project_id,context_id,id,payload,available_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(dataset,id) DO NOTHING
      `)
      let total = 0
      for (const {scope,groups} of batches) {
        const keys = this.keys(scope)
        for (const group of groups) {
          let count = 0
          for (const job of group) {
            count += add.run(...keys,job.id,JSON.stringify(job),at).changes
            if (count>=settings.max_pairs) break
          }
          total += count
        }
      }
      if (weeklyScan) db.prepare('UPDATE relation_ai_automation SET next_scan_at=? WHERE dataset=?').run(at+weekly,this.log.dataset)
      return total
    }))
  }

  claim(scope, at, includeProfiles = false, capabilities) {
    return this.log.withConnection(db=>transaction(db,()=>{
      const base = scope ? claimWhere : datasetWhere
      const tasks = capabilities?.filter(task=>includeProfiles || task!==profileRecommendationTask)
      if (tasks && !tasks.length) return null
      const keys = scope ? this.keys(scope) : [this.log.dataset]
      const taskField = "coalesce(json_extract(payload,'$.task'),'')"
      const condition = tasks ? base+' AND '+taskField+' IN ('+tasks.map(()=>'?').join(',')+')' :
        includeProfiles ? base : base+' AND '+taskField+'<>?'
      if (tasks) keys.push(...tasks)
      else if (!includeProfiles) keys.push(profileRecommendationTask)
      const settings = this.policyFrom(db)
      if (!settings?.enabled) return null
      db.prepare("UPDATE relation_ai_jobs SET status='failed' WHERE "+condition+
        " AND status='leased' AND lease_until<=? AND attempt>=?").run(...keys,at,maxAttempts)
      const row = db.prepare('SELECT id,payload,attempt,workspace_id,project_id,context_id FROM relation_ai_jobs WHERE '+condition+
        " AND ((status='pending' AND available_at<=?) OR (status='leased' AND lease_until<=?))"+
        ' ORDER BY available_at,id LIMIT 1').get(...keys,at,at)
      if (!row) return null
      const lease = randomUUID()
      db.prepare("UPDATE relation_ai_jobs SET status='leased',attempt=attempt+1,lease=?,lease_until=? WHERE dataset=? AND id=?")
        .run(lease,at+leaseTime,this.log.dataset,row.id)
      const { workspace_id,project_id,context_id } = row
      return { ...JSON.parse(row.payload),attempt:row.attempt+1,lease,lease_expires_at:new Date(at+leaseTime).toISOString(),
        scope:{ workspace_id,project_id,context_id } }
    }))
  }

  finish(scope, id, lease, at, action) {
    return this.log.withConnection(db=>transaction(db,()=>{
      const condition = scope ? claimWhere : datasetWhere
      const keys = scope ? this.keys(scope) : [this.log.dataset]
      const settings = this.policyFrom(db)
      if (!settings?.enabled) throw new Error('AI 关系维护已关闭')
      const row = db.prepare('SELECT * FROM relation_ai_jobs WHERE '+condition+' AND id=?').get(...keys,id)
      if (!row || row.lease!==lease) throw new Error('任务领取记录不存在或已失效')
      const reply = (status,candidateId)=>({ id,status,...(candidateId ? {candidate_id:candidateId} : {}) })
      if (row.status!=='leased') return reply(row.status,row.candidate_id)
      if (row.lease_until<=at) throw new Error('任务领取已失效')
      const { workspace_id,project_id,context_id } = row
      let { status,candidate_id=null } = action(JSON.parse(row.payload),db,{ workspace_id,project_id,context_id })
      if (status==='retry') status = row.attempt<maxAttempts ? 'pending' : 'failed'
      db.prepare('UPDATE relation_ai_jobs SET status=?,candidate_id=?,available_at=?,lease_until=NULL WHERE dataset=? AND id=?')
        .run(status,candidate_id,at+(status==='pending' ? retryWait*row.attempt : 0),this.log.dataset,id)
      return reply(status,candidate_id)
    }))
  }
}
