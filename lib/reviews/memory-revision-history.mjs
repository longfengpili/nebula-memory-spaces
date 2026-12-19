import { memoryBaseline } from './memory-revisions.mjs'

const noMemory = () => new Error('找不到这条正式记忆')
const noRevision = () => new Error('找不到这条记忆的修订')
const withoutBody = ({ body, ...fields }) => fields

function businessPath(id) {
  if (typeof id !== 'string' || !id.startsWith('business:')) return
  try {
    const key = JSON.parse(id.slice('business:'.length))
    if (Array.isArray(key) && key.length === 2 && key.every(value=>typeof value === 'string')) return key
  } catch { /* 旧数据可能缺少可解析的条目标识 */ }
}

export function memoryReference({workspace_id,record_id}) {
  return 'business:' + JSON.stringify(workspace_id ? [workspace_id,'native/'+record_id] : ['personal','personal/'+record_id])
}

export function sameHistoryScope(left,right) {
  return left.entry_type==='memory' && right.entry_type==='memory' && left.owner_level===right.owner_level &&
    left.workspace_id===right.workspace_id && left.project_id===right.project_id &&
    (left.owner_level==='project' || left.context_id===right.context_id)
}

export function memoryOriginAvailable(service,{workspace_id,project_id,context_id}) {
  if (!workspace_id || !project_id || !context_id) return false
  const metadata=service.native.metadata(workspace_id)
  if (!Object.hasOwn(metadata.projects ?? {},project_id)) return false
  if (metadata.team_contexts?.[context_id]?.project_id===project_id) return true
  return service.projects(workspace_id).some(row=>row.project_id===project_id &&
    row.context_id===context_id && row.connection==='data-agent')
}

function eligibleLink(service,source,target) {
  return earlierPublication(service.database,source) && sameHistoryScope(source,target) && (source.context_id===target.context_id ||
    memoryOriginAvailable(service,source) && memoryOriginAvailable(service,target))
}

function earlierPublication(database,row) {
  return row.record?.status==='confirmed' || Boolean(database.db.prepare(`SELECT 1 FROM memory_revisions
    WHERE entry_id=? AND context_id='' AND kind<>'superseded' LIMIT 1`).get(row.id))
}

export function currentHistoryMemory(service,original,canRead=()=>true) {
  const read=recordId=>service.database.memory(original.workspace_id ? JSON.stringify([original.workspace_id,recordId]) : recordId)
  const seen=new Set()
  let row=original
  while (row?.entry_type==='memory' && !seen.has(row.id) && canRead(row)) {
    if (row.status==='published') return row
    if (row.status!=='superseded' || !row.record?.superseded_by) return
    seen.add(row.id)
    const next=read(row.record.superseded_by)
    if (!next || !eligibleLink(service,row,next)) return
    row=next
  }
}

// 调用者先核验条目可见性。这里只读取当前编号和时间，不读历史正文。
export function memoryRevisionInfo(database,id,{pending=false,entryId} = {}) {
  if (!database || !id) return
  const db = database.db
  const [workspace,path] = businessPath(id) ?? []
  const key = entryId ?? (path?.startsWith('native/') ? JSON.stringify([workspace,path.slice(7)])
    : workspace === 'personal' && path?.startsWith('personal/') ? path.slice(9) : undefined)
  if (key !== undefined) {
    const row = db.prepare(`SELECT entry.record_id, entry.status, revision.version, revision.changed_at,
      json_extract(entry.attributes,'$.record.versions') AS business_versions
      FROM memory_entries entry LEFT JOIN memory_revisions revision
        ON revision.entry_id=entry.entry_id AND revision.context_id=''
      WHERE entry.entry_id=? AND entry.entry_type='memory' AND entry.status IN ('published','superseded')
      ORDER BY revision.version DESC LIMIT 1`).get(key)
    if (!row) return
    const version = row.version ?? 1
    const waiting = pending && row.status === 'published' && db.prepare(`SELECT 1 FROM manual_memory_revision_reviews
      WHERE entry_id=? AND status='pending'`).get(key)
    const businessVersions = JSON.parse(row.business_versions ?? '[]')
    return {revision_number:version,revision_id:JSON.stringify([row.record_id,'memory',version]),revision_at:row.changed_at,
      ...(Array.isArray(businessVersions) && businessVersions.length ? {business_versions:businessVersions} : {}),
      ...(waiting ? {pending_revision_number:version+1} : {})}
  }
  const archive = /^source-archive:(.+):(v\d+)$/.exec(id)
  if (archive) {
    const [,source,version] = archive
    const row = db.prepare(`SELECT chat_summary IS NOT NULL AS summary, updated_at,
      json_extract(provenance_json,'$.kind') AS kind, json_extract(provenance_json,'$.status') AS status
      FROM source_archives WHERE id=? AND version=?`).get(source,version)
    if (row?.summary) {
      const current = db.prepare(`SELECT version,changed_at FROM chat_summary_revisions
        WHERE archive_id=? AND archive_version=? ORDER BY version DESC LIMIT 1`).get(source,version)
      const number = current?.version ?? 1
      return {revision_number:number,revision_id:JSON.stringify([id,'memory',number]),revision_at:current?.changed_at ?? null}
    }
    if (row?.kind==='published_wiki' && row.status==='published') {
      const number = Number(version.slice(1))
      return {revision_number:number,revision_id:JSON.stringify([source,'memory',number]),revision_at:row.updated_at}
    }
    return
  }
  const profile = db.prepare(`SELECT updated_at, 1+(SELECT count(*) FROM personal_profile_revisions WHERE profile_id=entry_id) AS version
    FROM authored_profiles WHERE entry_id=? AND status='published'`).get(id)
  return profile && {revision_number:profile.version,revision_id:JSON.stringify([id,'profile',profile.version]),revision_at:profile.updated_at}
}

export function visibleEntry(service, id) {
  const key = businessPath(id)
  if (!key) throw noMemory()
  const [workspace, path] = key
  if (workspace === 'personal' && path.startsWith('personal/')) {
    const row = service.database.memory(path.slice('personal/'.length))
    if (row?.owner_level === 'personal' && row.entry_type === 'memory' && row.status === 'published') return row
    throw noMemory()
  }
  if (!path.startsWith('native/') || service.workspace(workspace).storage !== 'native') return null
  const row = service.database.memory(JSON.stringify([workspace,path.slice('native/'.length)]))
  if (row?.status !== 'published' || row.entry_type !== 'memory' ||
      !service.native.overviewPages(workspace).some(page=>page.path === path)) throw noMemory()
  return row
}

function visibleHistoryAnchor(service,id,entry) {
  if (!entry) return visibleEntry(service,id)
  try { return visibleEntry(service,id) }
  catch (failure) {
    const [workspace,path] = businessPath(id) ?? []
    const key=path==='native/'+entry ? JSON.stringify([workspace,entry]) :
      workspace==='personal' && path==='personal/'+entry ? entry : undefined
    const original=key && service.database.memory(key)
    if (!original || memoryReference(original)!==id) throw failure
    const current=currentHistoryMemory(service,original)
    if (!current) throw failure
    return visibleEntry(service,memoryReference(current))
  }
}

function predecessorRows(service, anchor) {
  const database=service.database
  const find = database.db.prepare(`SELECT entry_id FROM memory_entries
    WHERE workspace_id IS ? AND owner_level=? AND project_id IS ?
      AND entry_type='memory' AND status='superseded'
      AND json_extract(attributes,'$.record.superseded_by')=? ORDER BY entry_id`)
  const chain = [anchor]
  const visited = new Set([anchor.id])
  for (const row of chain) {
    for (const { entry_id } of find.all(row.workspace_id,row.owner_level,row.project_id,row.record_id)) {
      if (visited.has(entry_id)) continue
      const source=database.memory(entry_id)
      if (!eligibleLink(service,source,row)) continue
      visited.add(entry_id)
      chain.push(source)
    }
  }
  return chain
}

function predecessor(rows, item) {
  const previous = rows.filter(row=>row.entry === item.entry && row.track === item.track && row.version < item.version)
    .reduce((latest,row)=>!latest || row.version > latest.version ? row : latest,undefined)
  if (previous || item.track !== 'memory' || item.version !== 1) return previous
  const linked = [...new Set(rows.filter(row=>row.track === 'memory' && row.snapshot.superseded_by === item.entry)
    .map(row=>row.entry))]
  return linked.length === 1 ? rows.find(row=>row.entry === linked[0] && row.track === 'memory') : undefined
}

function archiveFiles(service, snapshot) {
  try {
    if (!snapshot.archive_id) return []
    service.assertArchiveVisible(snapshot.archive_id)
    return service.sourceArchive.manifest(snapshot.archive_id).files
  } catch { return [] }
}

function archiveHistory(service, id) {
  const archiveEntries = service.sourceArchive.entries()
  const anchor = archiveEntries.find(row=>row.id === id)
  if (!anchor) return []
  service.assertArchiveVisible(id)
  let summaries=[]
  if (anchor.source_kind === 'chat_summary') {
    const history = service.sourceArchive.summaryRevisions(anchor.source_id,anchor.version)
    summaries=history.map((row,index)=>({ ...row, entry:id, track:'memory', reason:null, current:index === 0,
      snapshot:{ title:anchor.title, scope:'聊天总结', archive_id:id } }))
  }
  if (anchor.level !== 'personal_knowledge' || anchor.source_status !== 'published') return summaries
  const published=archiveEntries.filter(row=>row.source_id === anchor.source_id &&
    row.level === 'personal_knowledge' && row.source_status === 'published').reverse().map(row=>({
    entry:row.source_id, track:'memory', version:Number(row.version.slice(1)), kind:'published',
    changed_at:service.sourceArchive.manifest(row.id).saved_at ?? null, reason:null,
    current:!summaries.length && row.id === id,
    snapshot:{ title:row.title, scope:'个人知识', versions:[], validity:null,
      source_ids:row.reference_ids ?? [], archive_id:row.id },
  }))
  return [...summaries,...published].sort((left,right)=>(Date.parse(right.changed_at)||0)-(Date.parse(left.changed_at)||0))
}

function storedHistory(service, anchor) {
  const database=service.database
  return predecessorRows(service,anchor).flatMap(row=>{
    const load = (context,track)=>{
      const history = database.memoryRevisions(row.id,context,{bodies:false})
      if (!history.length && track === 'memory') {
        const baseline = memoryBaseline(row)
        history.push({ ...baseline,snapshot:withoutBody(baseline.snapshot) })
      }
      const latest = history.at(-1)?.version
      return history.reverse().map(item=>({
        ...item, entry:row.record_id, track,
        current:row.id === anchor.id && track === 'memory' && item.version === latest,
      }))
    }
    return [...load('','memory'), ...(row.context_id ? load(row.context_id,'context') : [])]
      .sort((a,b)=>(Date.parse(b.changed_at) || 0)-(Date.parse(a.changed_at) || 0))
  })
}

function authoredHistory(service, id) {
  const profile = service.database.memory(id)
  if (profile?.entry_type !== 'profile' || profile.status !== 'published' ||
      (profile.owner_level !== 'personal' && !profile.authored)) return []
  const {revisions} = service.authoredProfileRevisions(id)
  return revisions.map((row,index)=>({
    entry:id, track:'profile', version:row.revision_number, current:index === 0,
    kind:index === revisions.length-1 ? 'published' : 'updated', changed_at:row.at, reason:null,
    snapshot:{title:row.title,body:row.text,enabled:row.enabled,target_scope:row.target_scope,targets:row.targets},
  }))
}

export function readMemoryHistory(service,{id,entry,track,version}) {
  if (typeof id !== 'string' || !id || id.length > 1000) throw noMemory()
  if (!service.database) return {supported:false,revisions:[]}
  const archive = id.startsWith('source-archive:')
  const anchor = id.startsWith('business:') ? visibleHistoryAnchor(service,id,entry) : null
  const rows = archive ? archiveHistory(service,id) : anchor ? storedHistory(service,anchor) : authoredHistory(service,id)
  if (version === undefined && entry === undefined && track === undefined) {
    return {supported:!!rows.length,revisions:rows.map(row=>({...row,snapshot:withoutBody(row.snapshot)}))}
  }
  if (!/^[1-9]\d{0,8}$/.test(String(version)) || !['memory','context','profile'].includes(track)) throw noRevision()
  const picked = rows.find(row=>row.version === Number(version) && row.entry === entry && row.track === track)
  if (!picked) throw noRevision()
  const full = row=>{
    if (row.track === 'profile') return row
    if (archive) {
      service.assertArchiveVisible(row.snapshot.archive_id)
      const {id:archiveId,version:archiveVersion,files}=service.sourceArchive.manifest(row.snapshot.archive_id)
      if (row.entry !== row.snapshot.archive_id) {
        const archived=service.sourceArchive.databaseRow(archiveId,archiveVersion)
        if (archived?.body==null) throw noRevision()
        return { ...row,snapshot:{ ...row.snapshot,body:archived.body,files } }
      }
      const [summary] = service.sourceArchive.summaryRevisions(archiveId,archiveVersion,row.version)
      if (!summary) throw noRevision()
      return { ...row,snapshot:{ ...row.snapshot,body:summary.body,files } }
    }
    const key = anchor.workspace_id ? JSON.stringify([anchor.workspace_id,row.entry]) : row.entry
    const current = service.database.memory(key)
    const context = row.track === 'context' ? current.context_id : ''
    const snapshot = row.kind === 'baseline'
      ? service.database.memoryRevisions(key,context,{version:row.version})[0]?.snapshot ?? memoryBaseline(current).snapshot
      : service.database.memoryRevisions(key,context,{version:row.version})[0]?.snapshot
    if (!snapshot) throw noRevision()
    return { ...row,snapshot:{ ...snapshot,files:archiveFiles(service,snapshot) } }
  }
  const previous = predecessor(rows,picked)
  return { revision:full(picked), previous:previous ? full(previous) : null }
}
