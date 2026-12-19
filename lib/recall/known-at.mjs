export function parseKnownAt(value) {
  if (value==null) return
  const match=typeof value==='string' && /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)
  const instant=match && Date.parse(value)
  const day=match && Date.parse(match[1]+'T00:00:00Z')
  if (!match || !Number.isFinite(instant) || !Number.isFinite(day) || new Date(day).toISOString().slice(0,10)!==match[1]) {
    throw new Error('截至已知时间须为包含时区的 ISO 8601 时间')
  }
  return new Date(instant).toISOString()
}

export function historicalEntryReader(database,knownAt) {
  const find=database.db.prepare('SELECT version,kind,changed_at,snapshot FROM memory_revisions WHERE entry_id=? AND context_id=? '+
    'AND julianday(changed_at)<=julianday(?) ORDER BY version DESC LIMIT 1')
  const coverage=database.db.prepare("SELECT count(*) AS revisions, sum(julianday(changed_at) IS NULL) AS unknown FROM memory_revisions WHERE entry_id=? AND context_id=''")
  return (entry,context)=>{
    const known=find.get(entry.id,'',knownAt)
    if (!known) {
      const {revisions,unknown}=coverage.get(entry.id)
      return {unverified:revisions===0 || unknown>0}
    }
    if (known.kind==='superseded') return {}
    const snapshot=JSON.parse(known.snapshot)
    if (context && entry.owner_level==='project') {
      const annotation=find.get(entry.id,context,knownAt)
      if (annotation) {
        const {versions,validity}=JSON.parse(annotation.snapshot)
        Object.assign(snapshot,{versions,validity})
      }
    }
    return {snapshot,revision_number:known.version,revision_at:known.changed_at,
      revision_id:JSON.stringify([entry.record_id,'memory',known.version])}
  }
}

export function knownAtPages(service,scope,pages,knownAt,{includeArchives=pages.some(page=>/^personal\/|^source-archive:/.test(page.path))}={}) {
  const {database}=service
  if (!database) throw new Error('截至已知时间需要 SQLite 记忆库')
  return database.transaction(()=>{
    const read=historicalEntryReader(database,knownAt)
    const previous=database.db.prepare(`SELECT entry_id FROM memory_entries WHERE workspace_id IS ? AND project_id IS ?
      AND owner_level=? AND entry_type='memory' AND status='superseded'
      AND json_extract(attributes,'$.record.superseded_by')=?`)
    const result=[]
    let unverified=0
    const visited=new Set()
    for (const page of pages) {
      if (page.superseded_by) continue
      const workspace=page.path.startsWith('native/') ? scope.workspace_id : undefined
      const id=workspace ? JSON.stringify([workspace,page.path.slice(7)]) :
        page.path.startsWith('personal/') ? page.path.slice(9) : undefined
      const entry=id && database.memory(id)
      if (!entry || entry.status!=='published' || entry.entry_type!=='memory') {
        if (!page.path.startsWith('source-archive:') || !includeArchives) unverified++
        continue
      }
      const chain=[entry]
      for (const node of chain) {
        if (visited.has(node.id)) continue
        visited.add(node.id)
        for (const {entry_id} of previous.all(workspace ?? null,node.project_id,node.owner_level,node.record_id)) {
          if (visited.has(entry_id)) continue
          const source=database.memory(entry_id)
          if (!source || !sameHistoryScope(node,source)) continue
          if (source.context_id!==node.context_id &&
              (!memoryOriginAvailable(service,source) || !memoryOriginAvailable(service,node))) continue
          chain.push(source)
        }
        const {snapshot,unverified:unknown,...revision}=read(node,node.context_id ?? scope.context_id)
        if (!snapshot) { unverified+=Number(Boolean(unknown)); continue }
        if (node.owner_level==='workspace' && scope.project_id && snapshot.target_scope==='selected_projects' &&
            !snapshot.targets.includes(scope.project_id)) continue
        const path=(workspace ? 'native/' : 'personal/')+node.record_id
        result.push({...revision,path,id:'business:'+JSON.stringify([workspace ?? 'personal',path]),
          concept_key:node.record?.concept_key,level:page.level,origin_project_id:node.project_id,
          title:snapshot.title,definition:snapshot.body,scope:snapshot.scope,
          versions:snapshot.versions,validity:snapshot.validity,updated_at:revision.revision_at,
          confirmed_timestamp:revision.revision_at,confirmed_at:revision.revision_at,
          source_context_id:node.context_id,source_ids:snapshot.source_ids,evidence_refs:snapshot.evidence_refs,
          aliases:[],project_profile:false,historical_scope:scope,
          ...(snapshot.archive_id ? {historical_archive_id:snapshot.archive_id} : {})
        })
      }
    }
    if (includeArchives && service.sourceArchive) {
      const archives=knownAtPersonalArchives(database,scope,knownAt)
      result.push(...archives.pages)
      unverified+=archives.unverified
    }
    return {pages:result,unverified}
  },{readOnly:true})
}
import {memoryOriginAvailable,sameHistoryScope} from '../reviews/memory-revision-history.mjs'


export function knownAtPersonalArchives(database,scope,knownAt,permittedIds) {
  const rows=database.db.prepare(`SELECT * FROM source_archives WHERE scope_json IS NULL
    AND (provenance_json IS NULL OR coalesce(json_extract(provenance_json,'$.status'),'published')='published')
    ORDER BY julianday(saved_at) DESC,version DESC`).all()
  const cutoff=Date.parse(knownAt),seenArchives=new Set(),seenKnowledge=new Set(),pages=[]
  let unverified=0
  for (const row of rows) {
    const archiveId='source-archive:'+row.id+':'+row.version
    if (permittedIds && !permittedIds.has(archiveId)) continue
    let archived
    try { archived=Date.parse(parseKnownAt(row.saved_at)) }
    catch { archived=NaN }
    if (!Number.isFinite(archived)) { unverified++; continue }
    if (archived>cutoff || seenArchives.has(row.id) && seenKnowledge.has(row.id)) continue
    const metadata=JSON.parse(row.provenance_json ?? '{}')
    const summary=row.chat_summary===null ? undefined : database.db.prepare(`SELECT version,body,changed_at FROM chat_summary_revisions
      WHERE archive_id=? AND archive_version=? AND julianday(changed_at)<=julianday(?) ORDER BY version DESC LIMIT 1`)
      .get(row.id,row.version,knownAt)
    const published=metadata.kind==='published_wiki' && row.body!==null
    const revisionNumber=summary?.version ?? (published ? Number(row.version.slice(1)) : undefined)
    const body=summary?.body ?? (published ? row.body : '')
    if (row.chat_summary!==null && !summary && database.db.prepare(`SELECT 1 FROM chat_summary_revisions
      WHERE archive_id=? AND archive_version=? AND changed_at IS NULL LIMIT 1`).get(row.id,row.version)) unverified++
    if (revisionNumber ? seenKnowledge.has(row.id) : seenArchives.has(row.id)) continue
    if (revisionNumber) seenKnowledge.add(row.id)
    seenArchives.add(row.id)
    pages.push({id:archiveId,path:archiveId,title:row.title,concept_key:row.id,definition:body,owner_level:'personal',
      scope:revisionNumber?'个人知识':'个人归档',entry_type:revisionNumber?'memory':'source',
      level:revisionNumber?'personal_knowledge':'source',versions:[],aliases:[],source_ids:[],
      confirmed_at:row.saved_at,confirmed_timestamp:row.saved_at,updated_at:summary?.changed_at ?? row.saved_at,
      historical_scope:scope,historical_archive_id:archiveId,
      ...(revisionNumber ? {revision_number:revisionNumber,revision_at:summary?.changed_at ?? row.saved_at,
        revision_id:JSON.stringify([summary ? archiveId : row.id,'memory',revisionNumber])}
        : {historical_archive_only:true})
    })
  }
  return {pages,unverified}
}
