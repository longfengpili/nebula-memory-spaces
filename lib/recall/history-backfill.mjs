import {deliverySourceId} from '../storage/source-archive.mjs'
import {verifyDeliveryEvidence} from '../delivery/delivery-evidence.mjs'
import {parseKnownAt} from './known-at.mjs'
import {recordRelationChanges} from '../relations/relation-history.mjs'

function verifiedTime(value) {
  try {
    const normalized=parseKnownAt(value)
    return normalized && Date.parse(normalized)<=Date.now() ? normalized : null
  } catch { return null }
}

export function backfillHistoricalDates(db,{apply=false,readArchiveFile=()=>null}={}) {
  const outcomes=db.prepare(`SELECT c.workspace_id,c.project_id,c.context_id,c.kind,c.task_id,
    json_extract(c.result,'$.issued_at') AS issued_at,
    json_extract(c.result,'$.task_summary') AS summary,
    json_extract(o.value,'$.memory_id') AS id,
    json_extract(o.value,'$.memory_version') AS version
    FROM capture_receipts c,json_each(c.result,'$.outcomes') o
    WHERE json_extract(o.value,'$.status')='published' AND json_type(o.value,'$.memory_version')='integer'`).all()
  const archived=db.prepare(`SELECT f.file_index,f.sha256 FROM source_archives a JOIN source_files f ON f.archive_id=a.id AND f.version=a.version
    WHERE a.id=? AND a.version='v001' AND f.name=? AND length(f.sha256)=64
    AND json_extract(a.scope_json,'$.workspace_id')=? AND json_extract(a.scope_json,'$.project_id')=?
    AND json_extract(a.scope_json,'$.context_id')=?`)
  const edition=db.prepare(`SELECT r.changed_at,r.kind FROM memory_revisions r JOIN memory_entries m ON m.entry_id=r.entry_id
    WHERE m.entry_id=? AND m.workspace_id=? AND m.project_id=? AND m.context_id=? AND r.context_id='' AND r.version=?`)
  const verified=new Map(),contradictions=new Set()
  const proofCache=new Map()
  function approved(row) {
    const archiveId=deliverySourceId(row,row.task_id,row.kind)
    if (proofCache.has(archiveId)) return proofCache.get(archiveId)
    let valid=false
    try {
      const task_summary=JSON.parse(row.summary ?? 'null')
      if (!task_summary || !Array.isArray(task_summary.deliverables) || !Array.isArray(task_summary.evidence)) return false
      const originals=[...new Set([task_summary.review_ref,...task_summary.deliverables])].map(ref=>{
        const entries=task_summary.evidence.filter(item=>item.ref===ref)
        const file=archived.get(archiveId,ref,row.workspace_id,row.project_id,row.context_id)
        if (entries.length!==1 || !file || entries[0].sha256!==file.sha256) throw new Error('缺少已核验的交付原件')
        const bytes=readArchiveFile('source-archive:'+archiveId+':v001',file)
        if (!Buffer.isBuffer(bytes)) throw new Error('交付原件当前不可读')
        return {ref,base64:bytes.toString('base64')}
      })
      verifyDeliveryEvidence(row,{kind:row.kind,task_id:row.task_id,task_summary,items:[],originals})
      valid=true
    } catch { /* 缺少可靠的正式记录继续保持未知 */ }
    proofCache.set(archiveId,valid)
    return valid
  }
  for (const row of outcomes) {
    const match=/^business:\["([^"]+)","native\/([\w-]+)"\]$/.exec(row.id ?? '')
    const time=verifiedTime(row.issued_at)
    if (!match || match[1]!==row.workspace_id || !time) continue
    const current=edition.get(JSON.stringify([row.workspace_id,match[2]]),row.workspace_id,row.project_id,row.context_id,row.version)
    if (!current || current.changed_at!=null || current.kind!=='published' || !approved(row)) continue
    const key=JSON.stringify([JSON.stringify([row.workspace_id,match[2]]),row.version])
    if (verified.has(key) && verified.get(key)!==time) contradictions.add(key)
    verified.set(key,time)
  }
  for (const key of contradictions) verified.delete(key)
  const relations=db.prepare('SELECT value FROM memory_relations ORDER BY position').all().map(row=>JSON.parse(row.value))
  const has=db.prepare('SELECT 1 FROM memory_relation_events WHERE pair=? LIMIT 1')
  const grouped=new Map()
  for (const edge of relations) {
    const key=JSON.stringify([edge.from,edge.to].sort())
    const time=verifiedTime(edge.confirmed_at)
    if (!edge.automatic && time && !has.get(key)) {
      grouped.set(key,grouped.has(key) ? null : {edge,time})
    }
  }
  const edges=[...grouped.values()].filter(Boolean)
  if (apply) {
    db.exec('SAVEPOINT history_backfill')
    try {
      const write=db.prepare("UPDATE memory_revisions SET changed_at=? WHERE entry_id=? AND context_id='' AND version=? AND changed_at IS NULL")
      for (const [key,at] of verified) write.run(at,...JSON.parse(key))
      for (const {edge,time} of edges) recordRelationChanges(db,[],[edge],time)
      db.exec('RELEASE history_backfill')
    } catch (error) {
      db.exec('ROLLBACK TO history_backfill; RELEASE history_backfill')
      throw error
    }
  }
  return {memory_revisions:verified.size,relations:edges.length,memory_conflicts:contradictions.size,applied:apply}
}
