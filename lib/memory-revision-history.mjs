import { memoryBaseline } from './memory-revisions.mjs'

const noMemory = () => new Error('找不到这条正式记忆')
const noRevision = () => new Error('找不到这条记忆的修订')
const withoutBody = ({ body, ...fields }) => fields

export function visibleEntry(service, id) {
  let key
  try { key = JSON.parse(id.slice('business:'.length)) }
  catch { throw noMemory() }
  if (!Array.isArray(key) || key.length !== 2 || key.some(value=>typeof value !== 'string')) throw noMemory()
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

function predecessorRows(database, anchor) {
  if (!anchor.workspace_id) return [anchor]
  const find = database.db.prepare(`SELECT entry_id FROM memory_entries
    WHERE workspace_id=? AND owner_level=? AND project_id IS ? AND context_id IS ?
      AND entry_type='memory' AND status='superseded'
      AND json_extract(attributes,'$.record.status')='confirmed'
      AND json_extract(attributes,'$.record.superseded_by')=? ORDER BY entry_id`)
  const chain = [anchor]
  const visited = new Set([anchor.id])
  for (const row of chain) {
    for (const { entry_id } of find.all(row.workspace_id,row.owner_level,row.project_id,row.context_id,row.record_id)) {
      if (visited.has(entry_id)) continue
      visited.add(entry_id)
      chain.push(database.memory(entry_id))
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
  if (anchor.source_kind === 'chat_summary') {
    const history = service.sourceArchive.summaryRevisions(anchor.source_id,anchor.version)
    return history.map((row,index)=>({ ...row, entry:id, track:'memory', reason:null, current:index === 0,
      snapshot:{ title:anchor.title, scope:'聊天总结', archive_id:id } }))
  }
  if (anchor.level !== 'personal_knowledge' || anchor.source_status !== 'published') return []
  return archiveEntries.filter(row=>row.source_id === anchor.source_id &&
    row.level === 'personal_knowledge' && row.source_status === 'published').reverse().map(row=>({
    entry:row.source_id, track:'memory', version:Number(row.version.slice(1)), kind:'published',
    changed_at:row.updated_at ?? row.confirmed_at ?? null, reason:null,
    current:row.id === id,
    snapshot:{ title:row.title, scope:'个人知识', versions:[], validity:null,
      source_ids:row.reference_ids ?? [], archive_id:row.id },
  }))
}

function storedHistory(database, anchor) {
  return predecessorRows(database,anchor).flatMap(row=>{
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
    entry:id, track:'profile', version:revisions.length-index, current:index === 0,
    kind:index === revisions.length-1 ? 'published' : 'updated', changed_at:row.at, reason:null,
    snapshot:{title:row.title,body:row.text,target_scope:row.target_scope,targets:row.targets},
  }))
}

export function readMemoryHistory(service,{id,entry,track,version}) {
  if (typeof id !== 'string' || !id || id.length > 1000) throw noMemory()
  if (!service.database) return {supported:false,revisions:[]}
  const archive = id.startsWith('source-archive:')
  const anchor = id.startsWith('business:') ? visibleEntry(service,id) : null
  const rows = archive ? archiveHistory(service,id) : anchor ? storedHistory(service.database,anchor) : authoredHistory(service,id)
  if (version === undefined && entry === undefined && track === undefined) {
    return {supported:!!rows.length,revisions:rows.map(row=>({...row,snapshot:withoutBody(row.snapshot)}))}
  }
  if (!/^[1-9]\d{0,8}$/.test(String(version)) || !['memory','context','profile'].includes(track)) throw noRevision()
  const picked = rows.find(row=>row.version === Number(version) && row.entry === entry && row.track === track)
  if (!picked) throw noRevision()
  const full = row=>{
    if (row.track === 'profile') return row
    if (archive) {
      const document = service.sourceArchive.document(row.snapshot.archive_id)
      if (row.entry !== row.snapshot.archive_id) {
        return { ...row,snapshot:{ ...row.snapshot,body:document.text,files:document.files } }
      }
      const {id:archiveId,version:archiveVersion} = service.sourceArchive.manifest(row.snapshot.archive_id)
      const [summary] = service.sourceArchive.summaryRevisions(archiveId,archiveVersion,row.version)
      if (!summary) throw noRevision()
      return { ...row,snapshot:{ ...row.snapshot,body:summary.body,files:document.files } }
    }
    const key = anchor.workspace_id ? JSON.stringify([anchor.workspace_id,row.entry]) : anchor.id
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
