import { appendNavigation } from './navigation-history.mjs'
import fs from 'node:fs'
import { relationTypes } from '../relations/memory-relations.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { memoryDataRoot } from '../storage-paths.mjs'

export const fallbackRecallQueries = [
  '最近在做什么',
  '这个项目有哪些坑',
  '我叫什么',
  '我的偏好是什么',
  '今天有哪些进展',
]

const days = 90 * 24 * 60 * 60 * 1000
const maximum = 1000
const profileSnapshotKind = 'search_profile_snapshots'
// 与 String.trim 对旧记录的处理保持一致，查询键仍由 queryId 统一计算。
const sqliteQuery = "trim(json_extract(value,'$.query'),char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))"
const sqliteSequence = "json_extract(value,'$.sequence')"
const sqliteProfiles = "json_extract(value,'$.profile_snapshots')"
const sqliteLastProfiles = "json_extract(value,'$.last_hit.profile_snapshots')"
const snapshotKey = /^[a-f0-9]{64}$/
const recordId = /^(?:\d{13}-[a-f0-9-]{36}|query-[a-f0-9]{64})$/
export const searchClients = ['web', 'data-agent', 'mcp', 'cli', 'api']
export const searchArms = ['lexical', 'time', 'graph', 'profile']
const searchOperations = new Map([
  ['search', 'memory-search'], ['overview-search', 'memory-search'], ['global-recall', 'memory-search'],
  ['ordinary-recall', 'ordinary-search'], ['panel-recall', 'engine-search'], ['mcp-recall', 'mcp-library-search']
])
const normalizeOperation = operation => searchOperations.get(operation) ?? operation
const clip = (value, n) => typeof value === 'string' ? value.slice(0, n) : undefined
const missing = error => error.code === 'ENOENT'
const renameRetry = new Int32Array(new SharedArrayBuffer(4))
const lockContention = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'])
const searchTime = row => Date.parse(row.at) || Number(row.id.slice(0, 13)) || 0
const newestFirst = (a, b) => searchTime(b) - searchTime(a) ||
  (b.sequence ?? 0) - (a.sequence ?? 0) || b.id.localeCompare(a.id)
// 仅在进程内传递，查询参数不能冒充服务端的核验决策。
export const historyContext=Symbol('historyContext')

const sourceKey=source=>source.id || source.path

// Wiki 可能选回首篇，读取路线仍为 original。旧记录仅按同层唯一标题回推。
function selectedSources(trace,citations) {
  const sources=new Map()
  const reads=trace?.reads ?? []
  for (const source of [...reads,...citations]) {
    if ((source.wiki_selected || source.route==='directory') && sourceKey(source))
      sources.set(sourceKey(source),source)
  }
  for (const step of trace?.directory ?? []) {
    if (step.step!=='source' || !step.selection) continue
    const matches=reads.filter(read=>read.range===step.range && read.title===step.selection)
    if (matches.length===1 && matches[0].wiki_selected===undefined && sourceKey(matches[0]))
      sources.set(sourceKey(matches[0]),matches[0])
  }
  return sources
}

function finalCitations(row) {
  const all=row.evidence?.citations ?? []
  if (!row.replay?.compact) return all
  return (row.replay.returned?.citation_positions ?? []).map(position=>all[position-1]).filter(Boolean)
}

export function wikiContribution(row) {
  const {evidence,hits=[]}=row
  if (!evidence) return
  const {method,selected,returned}=historySources(row)
  if (method!=='wiki') return
  const cited=new Set(returned.map(sourceKey))
  return [...selected.values()].map(source=>{
    const match=hits.some(hit=>source.id && hit.id ? source.id===hit.id : source.path && source.path===hit.path)
    const comparable=hits.every(hit=>source.id && hit.id || source.path && hit.path)
    const state=match?'overlap':comparable && hits.length===row.total?'added':'unknown'
    return {title:source.title || source.path || source.id,state,cited:cited.has(sourceKey(source))}
  })
}

function historySources(row) {
  const {evidence} = row
  const trace = evidence?.trace
  const citations = evidence?.citations ?? []
  const wiki = trace?.directory?.some(step=>step.step !== 'fallback') ||
    [...(trace?.reads ?? []),...citations].some(source=>source.route === 'directory')
  const sql = trace?.route==='archived_sql' || trace?.decisions?.some(item=>item.verification === 'archived_sql')
  const method = sql ? 'sql' : wiki ? 'wiki' : evidence ? 'verify' :
    row.recall ? 'recall' : 'other'
  const selected=method==='wiki' ? selectedSources(trace,citations) : new Map()
  return {method,selected,returned:finalCitations(row)}
}

export function historySignals(row) {
  const {analysis,recall_run}=row
  const trace=row.evidence?.trace
  const {method,selected,returned}=historySources(row)
  const retry = Boolean(analysis?.weak_retry || recall_run?.lexical?.retry || trace?.queries?.length > 1)
  return {method, retry, citations:row.replay?.compact && !row.replay.returned ? null : returned.length,
    wiki_citations:returned.filter(item=>item.route==='directory' || selected.has(sourceKey(item))).length}
}

const hasHits = row => !row.options?.homepage_sample && (row.total ?? row.hits?.length ?? 0) > 0

function hitSnapshot(row) {
  const { id, at, sequence, query, client, total, status, scope, options, analysis, query_truncated,
    hits, recall, conflicts, recall_run, profile_access, profile_snapshots, unavailable } = row
  return { id, at, sequence, query, client, total:total ?? hits?.length ?? 0, status, scope, options, analysis, query_truncated,
    hits, recall, conflicts, ...(recall_run ? {recall_run} : {}),
    ...(profile_access?.length ? {profile_access} : {}), ...(profile_snapshots?.length ? {profile_snapshots} : {}), unavailable }
}

function replaceHistoryFile(staged, file) {
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(staged, file) }
    catch (error) {
      // Windows 上其他进程短暂打开目标文件时，原子替换可能失败。
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 4) throw error
      Atomics.wait(renameRetry, 0, 0, 5 * (attempt + 1))
    }
  }
}

function removeLockOwner(directory, owner) {
  if (owner) {
    try { fs.unlinkSync(path.join(directory, owner)) }
    catch (error) { if (missing(error)) return; throw error }
  }
  // 竞争者可能已接管或暂时打开目录。空目录仍可由下一次占锁恢复。
  try { fs.rmdirSync(directory) }
  catch (error) { if (!missing(error) && !lockContention.has(error.code)) throw error }
}

function recoverHistoryLock(lock) {
  let owners
  try { owners = fs.readdirSync(lock) }
  catch (error) {
    // Windows 上占锁目录可能正被另一进程重命名或回收。留给外层限时重试。
    if (missing(error) || (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code))) return
    throw error
  }
  if (!owners.length) { removeLockOwner(lock); return }
  const dead = owners.length === 1 && /^owner-([1-9]\d*)-[a-f0-9-]{36}$/.exec(owners[0])
  if (!dead) return
  try { process.kill(Number(dead[1]), 0) }
  catch (error) { if (error.code === 'ESRCH') removeLockOwner(lock, owners[0]) }
}

function withHistoryLock(root, update) {
  fs.mkdirSync(root, { recursive:true, mode:0o700 })
  const lock = path.join(root, '.query.jsonl.lock')
  const candidate = fs.mkdtempSync(lock + '-')
  const owner = 'owner-' + process.pid + '-' + randomUUID()
  let acquired = false
  try {
    // 先在独立目录写好所有权，再整体占锁，避免留下身份不明的锁。
    fs.writeFileSync(path.join(candidate, owner), '', { flag:'wx' })
    const expires = Date.now() + 4000
    while (!acquired) {
      try { fs.renameSync(candidate, lock); acquired = true }
      catch (error) {
        if (!lockContention.has(error.code) || Date.now() >= expires) throw error
        recoverHistoryLock(lock)
        Atomics.wait(renameRetry, 0, 0, 15)
      }
    }
    return update()
  } finally {
    if (acquired) removeLockOwner(lock, owner)
    else {
      const marker = path.join(candidate, owner)
      if (fs.existsSync(marker)) removeLockOwner(candidate, owner)
      else removeLockOwner(candidate)
    }
  }
}

function queryId({ query, operation, scope, options, task_id, profile_snapshots }) {
  // 使用实际检索范围的标识。空间或项目改名不改变检索条件。
  const { kind, workspace_id, project_id, context_id, namespace, library_key } = scope
  const filters = Object.keys(options ?? {}).sort().map(key => [key, options[key]])
    .filter(([, value]) => value !== undefined)
  const key = JSON.stringify([query.trim(), operation, kind, workspace_id, project_id, context_id, namespace, library_key, filters,
    ...(task_id ? [task_id] : []), ...(profile_snapshots?.length ? [profile_snapshots.map(item=>item.key).sort()] : [])])
  return 'query-' + createHash('sha256').update(key).digest('hex')
}

function rowKey(row) {
  return typeof row.query === 'string' && row.query.trim() && row.scope &&
    !row.query_truncated && !row.options?.homepage_sample ? queryId(row) : row.id
}

export function businessSearchSnapshot(result, scope) {
  const stable = hit => hit.id ?? 'business:' + JSON.stringify([hit.level === 'personal' ? 'personal' : scope.workspace_id, hit.path])
  const named = new Map([...(result.hits ?? []), ...(result.profile?.items ?? [])].map(hit => [hit.path, hit]))
  const describe = hit => ({
    id:stable(hit), title:hit.title ?? named.get(hit.path)?.title ?? hit.path, level:hit.level ?? named.get(hit.path)?.level,
    path:hit.path, project_id:hit.source_project_id, context_id:hit.source_context_id, reason:hit.reason,
    match_quality:hit.match_quality,score:hit.score,versions:hit.versions,validity:hit.validity,revision_number:hit.revision_number,revision_id:hit.revision_id,revision_at:hit.revision_at,scoring:hit.scoring,ranking:hit.ranking,
    historical_archive_only:hit.historical_archive_only===true
  })
  return {
    hits:result.hits.map(describe),
    evidence_hits:result.evidence_hits?.map(describe),
    recall:result.recall && Object.fromEntries(searchArms.map(arm => [arm,
      (result.recall[arm] ?? []).map(hit => ({ ...describe({ ...named.get(hit.path), ...hit }), reason:hit.reason,
        ...(hit.graph_edges ? { graph_edges:hit.graph_edges } : {}),
        ...(hit.graph_path ? { graph_path:hit.graph_path.map(path =>
          stable(named.get(path) ?? { path, level:path.startsWith('personal/') ? 'personal' : undefined })) } : {}) }))])),
    conflicts:(result.conflicts ?? []).map(({ concept_key, variants }) => ({
      concept_key, variants:variants.map(hit => ({ ...describe(hit), versions:hit.versions, scope:hit.scope }))
    }))
  }
}

export function ordinarySearchSnapshot(hits, prefix) {
  return hits.map(hit => ({
    id:hit.id && prefix ? prefix + hit.id : undefined,
    title:hit.title ?? hit.text?.replace(/\s+/g, ' ').slice(0, 64),
    level:'ordinary'
  }))
}

export class SearchHistory {
  #snapshot

  constructor(root = memoryDataRoot(), database) {
    this.database = database
    this.root = path.join(root, 'search-history')
    this.#snapshot = path.join(this.root, 'query.jsonl')
    this.profileRoot = path.join(this.root,'profile-snapshots')
  }

  #legacyRows() {
    let files
    try {
      files = fs.readdirSync(this.root, { withFileTypes:true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const rows = []
    for (const file of files) {
      const id = file.name.slice(0, -5)
      if (!file.isFile() || !file.name.endsWith('.json') || !recordId.test(id)) continue
      try { rows.push({ ...JSON.parse(fs.readFileSync(path.join(this.root, file.name), 'utf8')), id }) }
      catch (error) { if (!missing(error)) throw error }
    }
    return rows
  }

  rows(now = Date.now()) {
    if (this.database) return this.database.records('search_history','').map(([, row])=>({ ...row, operation:normalizeOperation(row.operation) }))
      .sort(newestFirst).filter(row=>searchTime(row) >= now - days).slice(0, maximum)
    let text
    try { text = fs.readFileSync(this.#snapshot, 'utf8') }
    catch (error) { if (!missing(error)) throw error }
    const rows = text === undefined ? this.#legacyRows() : text.split(/\r?\n/).filter(Boolean).map(JSON.parse)
    const active = rows.map(row => ({ ...row, operation:normalizeOperation(row.operation) })).sort(newestFirst).filter(row => searchTime(row) >= now - days)
    if (text !== undefined) return active.slice(0, maximum)
    const keys = new Set()
    return active.filter(row => {
      const key = rowKey(row)
      if (keys.has(key)) return false
      keys.add(key)
      return true
    }).slice(0, maximum)
  }

  storeProfile(profile) {
    const text = JSON.stringify(profile)
    const key = createHash('sha256').update(text).digest('hex')
    if (this.database) {
      if (!this.database.readRecord(profileSnapshotKind,'',key)) this.database.writeRecord(profileSnapshotKind,'',key,profile)
    } else {
      fs.mkdirSync(this.profileRoot,{recursive:true})
      const file = path.join(this.profileRoot,key+'.json')
      if (!fs.existsSync(file)) {
        const staged = file+'.'+randomUUID()+'.tmp'
        try {
          fs.writeFileSync(staged,text,{flag:'wx',mode:0o600})
          replaceHistoryFile(staged,file)
        } finally {
          if (fs.existsSync(staged)) fs.unlinkSync(staged)
        }
      }
    }
    return key
  }

  loadProfiles(row) {
    return (row.profile_snapshots ?? []).flatMap(item=>{
      if (!snapshotKey.test(item.key)) return []
      let profile
      if (this.database) profile = this.database.readRecord(profileSnapshotKind,'',item.key)
      else {
        try { profile = JSON.parse(fs.readFileSync(path.join(this.profileRoot,item.key+'.json'),'utf8')) }
        catch (error) { if (!missing(error)) throw error }
      }
      return profile ? [{ ...item,profile }] : []
    })
  }

  pruneProfiles(rows) {
    const keep = new Set(rows.flatMap(row=>[...(row.profile_snapshots ?? []),...(row.last_hit?.profile_snapshots ?? [])])
      .map(item=>item.key))
    if (this.database) {
      for (const key of this.database.recordKeys(profileSnapshotKind,'')) {
        if (!keep.has(key)) this.database.deleteRecord(profileSnapshotKind,'',key)
      }
    } else if (fs.existsSync(this.profileRoot)) {
      for (const file of fs.readdirSync(this.profileRoot)) {
        if (file.endsWith('.json') && snapshotKey.test(file.slice(0,-5)) && !keep.has(file.slice(0,-5))) {
          fs.unlinkSync(path.join(this.profileRoot,file))
        }
      }
    }
  }

  #writeRows(rows, updated) {
    if (this.database) {
      const wanted = new Set(rows.map(row=>row.id))
      for (const key of this.database.recordKeys('search_history','')) {
        if (!wanted.has(key)) this.database.deleteRecord('search_history','',key)
      }
      if (updated && wanted.has(updated.id)) this.database.writeRecord('search_history','',updated.id,updated)
      this.pruneProfiles(rows)
      return
    }
    const staged = this.#snapshot + '.' + randomUUID() + '.tmp'
    const fd = fs.openSync(staged, 'wx', 0o600)
    try {
      try {
        fs.writeFileSync(fd, rows.map(row => JSON.stringify(row) + '\n').join(''), 'utf8')
        fs.fsyncSync(fd)
      } finally { fs.closeSync(fd) }
      replaceHistoryFile(staged, this.#snapshot)
      this.pruneProfiles(rows)
    } finally {
      if (fs.existsSync(staged)) fs.unlinkSync(staged)
    }
  }

  #recordSqlite(row, key, query, now, context) {
    const db = this.database.db
    // 仅把同键或同查询的旧行正文交给 JS，其余行只提供排序和画像引用字段。
    const headers = db.prepare(`SELECT id,at,${sqliteSequence} AS sequence,
      CASE WHEN id=? OR ${sqliteQuery}=? THEN value END AS candidate,
      ${sqliteProfiles} AS profiles,${sqliteLastProfiles} AS lastProfiles
      FROM search_history`).all(key,query).sort(newestFirst)
    const active = headers.filter(item=>searchTime(item) >= now-days).slice(0,maximum)
    let previous
    for (const { candidate } of active) {
      if (candidate === null) continue
      const saved = JSON.parse(candidate)
      saved.operation = normalizeOperation(saved.operation)
      if (saved.id !== key && rowKey(saved) !== key) continue
      previous = saved
      break
    }
    this.#stamp(row,key,previous,active[0],now,context)
    const retained = [row,...active.filter(item=>item.id !== row.id)].sort(newestFirst).slice(0,maximum)
    const kept = new Set(retained.map(item=>item.id))
    for (const { id } of headers) {
      if (!kept.has(id)) this.database.deleteRecord('search_history','',id)
    }
    if (kept.has(row.id)) this.database.writeRecord('search_history','',row.id,row)

    // 快照可能同时被当前结果、上次命中和另一条历史引用。
    const keepProfiles = new Set(retained.flatMap(item=>item === row
      ? [...(row.profile_snapshots ?? []),...(row.last_hit?.profile_snapshots ?? [])]
      : [...JSON.parse(item.profiles ?? '[]'),...JSON.parse(item.lastProfiles ?? '[]')]
    ).map(item=>item.key))
    for (const snapshot of this.database.recordKeys(profileSnapshotKind,'')) {
      if (!keepProfiles.has(snapshot)) this.database.deleteRecord(profileSnapshotKind,'',snapshot)
    }
  }

  #stamp(row, key, previous, latest, now, context) {
    // 同键自主核验延续任务的阅读过程。新运行仍独立签发凭据，不能继承旧命中序号和输入回执。
    if (context?.agentVerification && row.task_id && row.task_id===previous?.task_id &&
        row.client==='data-agent' && previous.client===row.client && previous.replay?.run &&
        Array.isArray(previous.navigation)) {
      row.navigation=previous.navigation
      if(previous.navigation_stats)row.navigation_stats=previous.navigation_stats
    }
    if (!row.total && previous) {
      // 零命中更新本次状态，同时保留首页可回放的上次命中。
      const lastHit = hasHits(previous) ? hitSnapshot(previous) : previous.last_hit
      if (lastHit && searchTime(lastHit) >= now - days) row.last_hit = lastHit
    }
    // 旧编号仍是历史详情和重跑入口。
    row.id = previous?.id ?? key
    row.at = new Date(now).toISOString()
    if (latest && searchTime(latest) === now) row.sequence = (latest.sequence ?? 0) + 1
  }

  withWriteLock(work) {
    return this.database ? this.database.transaction(work) : withHistoryLock(this.root, work)
  }

  remove(id) {
    if (typeof id !== 'string' || !recordId.test(id)) throw new Error('检索历史编号无效')
    return this.withWriteLock(() => {
      const rows = this.rows()
      const remaining = rows.filter(row => row.id !== id)
      if (remaining.length === rows.length) return false
      this.#writeRows(remaining)
      return true
    })
  }

  clear() {
    return this.withWriteLock(() => {
      const count = this.rows().length
      this.#writeRows([])
      return count
    })
  }

  get(id) {
    if (typeof id !== 'string' || !recordId.test(id)) throw new Error('检索历史编号无效')
    return this.rows().find(row => row.id === id) ?? null
  }

  recordNavigation(reference,action,count) {
    const [id,run]=String(reference).split('.')
    if (!run || !['index','reuse','topic','source','tree'].includes(action)) return false
    return this.updateRun(id,row=>{
      if (row.replay?.run!==run) return false
      appendNavigation(row,action,count)
      return true
    })
  }

  saveCompact(record, response, original) {
    if (!record?.id || !record.replay?.run) return false
    return this.updateRun(record.id,row=>{
      if (row.replay?.run!==record.replay.run || row.replay.returned) return false
      row.replay.returned={
        truncated:response.truncated,
        ...(response.verification ? {verification:response.verification} : {}),
        hits:response.hits.map(hit=>({id:hit.id,path:hit.path,revision_id:hit.revision_id})),
        // 精简器可能跳过较长引文继续保留短引文，不能按前 N 条推算。
        citation_positions:(response.evidence?.citations ?? []).map(citation=>
          original.evidence.citations.indexOf(citation)+1).filter(Boolean),
        ...(response.evidence ? {status:response.evidence.status,citations:response.evidence.citations?.length ?? 0,
          answer:Boolean(response.evidence.answer),gap:Boolean(response.evidence.gap),
          candidate_files:response.evidence.candidates?.length,reason:response.evidence.reason} : {})
      }
      return true
    })
  }

  saveEvidence(id, token, evidence, trigger, verification) {
    if (typeof token !== 'string') return false
    return this.updateRun(id,row=>{
      if (row.evidence_request !== token || row.evidence) return false
      row.evidence = evidence
      if (verification) row.verification=verification
      if(row.replay && ['manual','automatic'].includes(trigger)) row.replay.trigger=trigger
      return true
    })
  }

  updateRun(id, change) {
    return this.withWriteLock(() => {
      if (!recordId.test(id)) return false
      const rows = this.database ? null : this.rows()
      const row = this.database?.readRecord('search_history','',id) ?? rows?.find(item=>item.id===id)
      if (!row || searchTime(row) < Date.now()-days || !change(row)) return false
      if (this.database) this.database.writeRecord('search_history','',id,row)
      else this.#writeRows(rows,row)
      return true
    })
  }

  record({ query, client, operation, scope, options, task_id, hits, evidence_hits, recall, recall_run, analysis, conflicts = [], unavailable = [], profile_access=[], profiles=[], evidence_request, context }) {
    if (typeof query !== 'string' || !query.trim()) return
    query = query.trim()
    operation = normalizeOperation(operation)
    const detail = hit => ({
      id:clip(hit.id, 1000), title:clip(hit.title, 500), level:clip(hit.level, 50),
      path:clip(hit.path, 1000), project_id:clip(hit.project_id, 50), context_id:clip(hit.context_id, 50),
      reason:clip(hit.reason, 500),
      ...(Number.isFinite(hit.match_quality) ? {match_quality:hit.match_quality} : {}),
      ...(hit.historical_archive_only===true ? {historical_archive_only:true} : {}),
      ...(Number.isFinite(hit.score) ? {score:hit.score} : {}),
      ...(Array.isArray(hit.versions) && hit.versions.length ? {versions:hit.versions.slice(0,20).map(v=>clip(v,100))} : {}),
      ...(hit.validity ? {validity:{from:clip(hit.validity.from,50),to:clip(hit.validity.to,50)}} : {}),
      ...(hit.scoring ? {scoring:hit.scoring} : {}),
      ...(hit.ranking ? {ranking:hit.ranking} : {}),
      ...(Number.isSafeInteger(hit.revision_number) && hit.revision_number>0 && typeof hit.revision_id==='string'
        ? {revision_number:hit.revision_number,revision_id:clip(hit.revision_id,2000),revision_at:clip(hit.revision_at,50)} : {}),
      ...(Array.isArray(hit.graph_path) && hit.graph_path.length >= 2 && hit.graph_path.length <= 3 &&
        hit.graph_path.every(id => typeof id === 'string' && id.length > 0 && id.length <= 1000)
        ? { graph_path:hit.graph_path,
          ...(Array.isArray(hit.graph_edges) && hit.graph_edges.length===hit.graph_path.length-1 &&
            hit.graph_edges.every(type=>relationTypes.has(type))
            ? { graph_edges:hit.graph_edges } : {}) } : {})
    })
    const row = {
      query:query.slice(0, 2000), ...(query.length > 2000 ? {query_truncated:true} : {}),
      ...(task_id ? {task_id} : {}),
      replay:{trigger:context?.trigger ?? (evidence_request?'requested':'ordinary'),
        ...(Number.isInteger(context?.candidate_count) ? {candidate_count:context.candidate_count} : {}),
        ...(context?.compact || context?.navigation ? {run:randomUUID(),...(context.compact ? {compact:true} : {})} : {})},
      ...(evidence_request ? {evidence_request} : {}),
      client:searchClients.includes(client) ? client : 'api', operation, scope, options, analysis,
      ...(recall_run ? {recall_run} : {}),
      ...(profile_access.length ? {profile_access} : {}),
      total:hits.length, status:unavailable.length ? 'partial' : hits.length ? 'hit' : 'miss',
      hits:hits.slice(0, 100).map(detail),
      ...(evidence_hits ? {evidence_hits:evidence_hits.slice(0,30).map(detail)} : {}),
      recall:recall ? Object.fromEntries(searchArms.map(arm => [arm,
        (recall[arm] ?? []).slice(0, 100).map(hit => ({ ...detail(hit), reason:clip(hit.reason, 500) }))])) : undefined,
      conflicts:conflicts.slice(0, 30).map(({ concept_key, variants }) => ({
        concept_key:clip(concept_key, 160),
        variants:variants.slice(0, 50).map(hit => ({ ...detail(hit),
          scope:clip(hit.scope, 400), versions:hit.versions?.slice(0, 20) }))
      })),
      unavailable:unavailable.slice(0, 30).map(value => clip(value, 200))
    }
    try {
      this.withWriteLock(() => {
        if (profiles.length) row.profile_snapshots = profiles.map(({ name,directory_name,profile })=>({
          name,directory_name,scope:profile.scope,key:this.storeProfile(profile) }))
        const key = queryId({ ...row,query })
        const now = Date.now()
        if (this.database) return this.#recordSqlite(row,key,query,now,context)
        const rows = this.rows(now)
        const previous = rows.find(item => item.id === key || rowKey(item) === key)
        this.#stamp(row,key,previous,rows[0],now,context)
        this.#writeRows([row, ...rows.filter(item => item.id !== row.id)].sort(newestFirst).slice(0, maximum), row)
      })
    } catch (error) {
      const detail = [error.code ?? error.message, error.syscall].filter(Boolean).join(' ')
      process.stderr.write('检索历史保存失败：' + detail + '\n')
    }
    if(context?.compact || context?.navigation) context.record=row
    return row
  }

  recent(rows = this.rows()) {
    const recorded = rows.filter(row => !row.options?.homepage_sample)
    return { total:recorded.length, items:recorded.slice(0, 5).map(row => ({
      id:row.id, query:row.query, client:row.client, total:row.total ?? row.hits?.length ?? 0, at:row.at
    })) }
  }

  latestHit() {
    const now = Date.now()
    let latest = null
    for (const row of this.rows(now)) {
      if (row.options?.homepage_sample) continue
      const hit = hasHits(row) ? row : row.last_hit
      if (hit && searchTime(hit) >= now - days && (!latest || newestFirst(hit, latest) < 0)) {
        // 旧的命中快照没有保存范围和条件。同一历史编号使用同一检索范围和选项。
        latest = { scope:row.scope, options:row.options, ...hit }
      }
    }
    return latest && hitSnapshot(latest)
  }

  latestScoring(id) {
    let latest
    const earliest=Date.now()-days
    for (const row of this.rows()) {
      if (row.options?.homepage_sample) continue
      for (const saved of [row,row.last_hit]) {
        if (!saved || searchTime(saved)<earliest || latest && newestFirst(saved,latest)>=0) continue
        const hit=saved.hits?.find(candidate=>candidate.id===id && candidate.scoring)
        if (hit) latest={id:row.id,query:row.query,scope:row.scope,at:saved.at,scoring:hit.scoring}
      }
    }
    return latest
  }

  recallQueries(limit = 60) {
    const queries = new Set()
    const earliest = Date.now() - days
    for (const row of this.rows().slice(0, maximum)) {
      if (searchTime(row) < earliest) break
      const query = row.query?.trim()
      const total = row.total ?? row.hits?.length ?? 0
      if (!query || row.query_truncated || row.options?.homepage_sample || total <= 0) continue
      queries.add(query)
      if (queries.size === limit) break
    }
    return [...queries]
  }

  list(filters = {}) {
    const from = filters.from ? Date.parse(filters.from) : -Infinity
    const to = filters.to ? Date.parse(filters.to) : Infinity
    if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new Error('请选择有效的检索历史日期范围')
    const keyword = String(filters.query ?? '').trim().toLocaleLowerCase()
    const pageSize = 25
    const page = Math.max(1, Math.min(40, Math.trunc(Number(filters.page) || 1)))
    let total = 0
    const items = []
    const workspaces = new Map()
    const projects = new Map()
    for (const row of this.rows()) {
      const { scope } = row
      if (scope.workspace_id) workspaces.set(scope.workspace_id, scope.workspace ?? scope.workspace_id)
      if (scope.project_id) projects.set(scope.project_id, scope.project ?? scope.project_id)
      const stamp = searchTime(row)
      if (stamp < from || stamp >= to || (keyword && !row.query.toLocaleLowerCase().includes(keyword)) ||
          (filters.client && row.client !== filters.client) ||
          (filters.workspace_id && scope.workspace_id !== filters.workspace_id) ||
          (filters.project_id && scope.project_id !== filters.project_id)) continue
      const signals = historySignals(row)
      if ((filters.method && signals.method !== filters.method) ||
          (filters.verdict && (row.evidence?.status ?? 'unknown') !== filters.verdict) ||
          (filters.zero === '1' && row.total !== 0) ||
          (filters.retry === '1' && !signals.retry)) continue
      const { recall, recall_run, hits, conflicts, unavailable, sequence, last_hit, profile_access, profile_snapshots,
        evidence,evidence_request,evidence_hits,replay,input_reports,...summary } = row
      if (total >= (page - 1) * pageSize && items.length < pageSize) {
        items.push({...summary,signals,...(replay?.compact ? {returned_count:replay.returned?.hits.length ?? null} : {}),...(evidence ? {evidence_status:evidence.status} : {})})
      }
      total++
    }
    const choices = map => [...map].map(([id, name]) => ({ id, name }))
    return { page, pageSize, total, items, workspaces:choices(workspaces), projects:choices(projects) }
  }
}
