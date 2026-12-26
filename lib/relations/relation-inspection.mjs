import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { deliverySourceId } from '../storage/source-archive.mjs'
import { MemoryRelations, references, relationTypes } from './memory-relations.mjs'

import { retrievalAnnotations } from '../profiles/profile-storage.mjs'

const sourceId = /^(?:S[0-9]{6}|[DW][0-9a-f]{32})$/
const sourceVersion = /^v[0-9]{3,6}$/
const hash = value => createHash('sha256').update(value).digest('hex')
const digest = value => hash(JSON.stringify(canonical(value)))
export function relationCandidateId({ from,to,type,revisions,existing }, action) {
  const identity = [from,to,type,revisions,existing]
  if (action) identity.push(action)
  return digest(identity)
}
const pairKey = (a, b) => JSON.stringify([a, b].sort())
const businessId = (workspace, record) =>
  'business:' + JSON.stringify([workspace ?? 'personal', (workspace ? 'native/' : 'personal/') + record])
const archiveKey = (id, version = 'v001') => 'source-archive:' + id + ':' + version
const plainText = value => typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : ''
const stringList = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item) : []
const sameScope = (a, b) => a.workspace_id === b.workspace_id && a.project_id === b.project_id
const active = node => node.status === 'published'
const metadata = value => JSON.parse(value ?? '{}') ?? {}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

function group(map, key, item) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(item)
}

function memoryNode(row) {
  const { retrieval_annotations, ...attributes } = metadata(row.attributes)
  const record = attributes.record ?? {}
  const id = row.entry_type === 'profile' ? row.entry_id : businessId(row.workspace_id, row.record_id)
  const scope = { workspace_id:row.workspace_id, project_id:row.project_id, context_id:row.context_id }
  const task = row.workspace_id && record.task_id && (row.owner_level === 'project' || record.submission_source === 'workspace_import')
  const delivery = task ? archiveKey(deliverySourceId(scope, record.task_id, record.delivery_kind)) : null
  const history = row.status === 'superseded' &&
    (!['pending','rejected','superseded'].includes(record.status) || Boolean(record.confirmed_at) ||
      // Older/imported memories may carry the superseded state only in SQLite.
      (record.status === 'superseded' && record.submission_source !== 'workspace_import'))
  return { id, entry_id:row.entry_id, record_id:row.record_id, entry_type:row.entry_type, updated_at:row.updated_at, title:row.title, body:row.body,
    ...scope, status:row.status, visible:active(row) || history, delivery, record, attributes,
    scope:record.scope ?? attributes.scope ?? null,
    versions:record.versions ?? attributes.versions ?? stringList([record.version ?? attributes.version]),
    archive_id:record.archive_id ?? attributes.archive_id ?? null,
    level:row.entry_type === 'profile' ? 'personal' : { personal:'personal', workspace:'company', project:'project' }[row.owner_level],
    revision:digest([id, row.entry_id, row.record_id, row.entry_type, row.owner_level, scope,
      row.title, row.body, row.status, attributes, delivery]) }
}

function archiveNodes(db, accepted, bounded, personalWiki=false) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='source_archives'").get()) return []
  const files = new Map()
  const scopedArchive = bounded ? `
    WHERE CASE WHEN json_valid(a.scope_json) THEN json_extract(a.scope_json,'$.workspace_id') END=?
      AND CASE WHEN json_valid(a.scope_json) THEN json_extract(a.scope_json,'$.project_id') END=?
      AND (CASE WHEN json_valid(a.scope_json) THEN json_extract(a.scope_json,'$.context_id') END IS NULL
        OR CASE WHEN json_valid(a.scope_json) THEN json_extract(a.scope_json,'$.context_id') END=?)
  ` : personalWiki ? " WHERE a.scope_json IS NULL AND a.id NOT LIKE 'D%' AND CASE WHEN json_valid(a.provenance_json) THEN json_extract(a.provenance_json,'$.kind') END='published_wiki'" : ''
  const archiveScope = bounded ?? []
  const fileSql = scopedArchive ? 'SELECT f.archive_id,f.version,f.file_index,f.name,f.size,f.sha256 FROM source_files f'+
    ' JOIN source_archives a ON a.id=f.archive_id AND a.version=f.version'+scopedArchive+' ORDER BY f.file_index'
    : 'SELECT archive_id,version,file_index,name,size,sha256 FROM source_files ORDER BY file_index'
  for (const file of db.prepare(fileSql).iterate(...archiveScope)) {
    const { archive_id, version, ...registration } = file
    group(files, archiveKey(archive_id, version), registration)
  }
  return db.prepare('SELECT a.* FROM source_archives a'+scopedArchive+' ORDER BY a.id,a.version').all(...archiveScope).map(row => {
    const id = archiveKey(row.id, row.version)
    let scope = {}, provenance = {}, invalid = false
    try {
      scope = metadata(row.scope_json)
      provenance = metadata(row.provenance_json)
      if (typeof scope !== 'object' || Array.isArray(scope) || typeof provenance !== 'object' ||
          Array.isArray(provenance) || (scope.project_id && !scope.workspace_id)) invalid = true
    } catch { invalid = true }
    const registration = files.get(id) ?? []
    const scopeId = key => typeof scope[key] === 'string' && scope[key] ? scope[key] : null
    const workspace_id = scopeId('workspace_id'), project_id = scopeId('project_id'), context_id = scopeId('context_id')
    if (['workspace_id','project_id','context_id'].some(key => scope[key] != null && !scopeId(key))) invalid = true
    const body = row.chat_summary ?? row.body ?? ''
    const visible = !invalid && (!row.id.startsWith('D') || !workspace_id || (accepted.get(id) ?? []).some(node =>
      node.workspace_id === workspace_id && node.project_id === project_id && node.context_id === context_id))
    return { id, updated_at:row.updated_at, title:row.title, body, workspace_id, project_id, context_id, status:visible ? 'published' : 'hidden',
      scope, versions:[row.version], archive_id:id,
      visible, rawId:row.id, version:row.version, files:registration, provenance, invalid,
      level:!workspace_id && (provenance.kind === 'published_wiki' || row.chat_summary !== null) ? 'personal' : 'source',
      revision:digest([id, row.title, row.body, row.chat_summary, row.body_format, row.saved_at,
        scope, provenance, registration, visible]) }
  })
}

function actualPath(file, kind) {
  const stat = fs.lstatSync(file)
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value
  if (!stat[kind]() || normalize(fs.realpathSync(file)) !== normalize(path.resolve(file))) {
    throw new Error('归档路径无效或被重定向')
  }
  return stat
}

function originalFingerprint(file) {
  const stat = actualPath(file, 'isFile')
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const open = fs.fstatSync(descriptor)
    if (!open.isFile() || open.ino !== stat.ino || open.dev !== stat.dev) throw new Error('归档原件路径发生变化')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(128 * 1024)
    let size = 0
    for (let read; (read = fs.readSync(descriptor, buffer)) > 0;) {
      size += read
      hash.update(buffer.subarray(0, read))
    }
    return { size, sha256:hash.digest('hex') }
  } finally { fs.closeSync(descriptor) }
}

function inspectOriginals(node, root, checkFiles, report) {
  const { rawId, version, files, invalid } = node
  if (invalid || !sourceId.test(rawId) || !sourceVersion.test(version) || (!files.length && !node.body) ||
      files.some((file, index) => file.file_index !== index || index >= 500 || !plainText(file.name) || /[\u0000-\u001f\u007f]/.test(file.name) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256))) {
    report('original-invalid', node, [node.id], '原件的版本、范围或文件登记无效')
    return
  }
  if (!checkFiles || !files.length) return
  const base = path.resolve(root, 'sources')
  const source = path.join(base, rawId)
  const directory = path.join(source, version)
  try {
    for (const location of [base, source, directory]) actualPath(location, 'isDirectory')
  } catch (error) {
    const missing = error.code === 'ENOENT'
    report(missing ? 'original-missing' : 'original-invalid', node, [node.id],
      missing ? '归档有文件登记，原件目录缺失' : '归档原件目录不可读取或被重定向')
    return
  }
  for (const file of files) {
    const index = file.file_index
    const identity = [node.id, index]
    try {
      const actual = originalFingerprint(path.join(directory, String(index)))
      if (actual.size !== file.size || actual.sha256 !== file.sha256) {
        report('original-hash', node, [node.id], '文件 #' + index + ' 的字节数或 SHA-256 与登记不符', { identity })
      }
    } catch (error) {
      const missing = error.code === 'ENOENT'
      report(missing ? 'original-missing' : 'original-invalid', node, [node.id],
        '登记的文件 #' + index + (missing ? ' 缺失' : ' 不可读取或被重定向'), { identity })
    }
  }
  const registered = new Set(files.map(file => String(file.file_index)))
  try {
    if (fs.readdirSync(directory).some(name => !registered.has(name))) {
      report('original-invalid', node, [node.id], '原件目录包含未登记文件')
    }
  } catch (error) {
    const missing = error.code === 'ENOENT'
    report(missing ? 'original-missing' : 'original-invalid', node, [node.id],
      missing ? '检查时原件目录已缺失' : '无法读取原件目录清单')
  }
}

function sourceLinks(node, nodes) {
  const { record = {}, attributes = {}, provenance = {} } = node
  const result = new Map()
  for (const target of [...stringList(attributes.reference_ids), ...stringList(record.reference_ids),
    ...stringList(provenance.references), ...references(node.body)]) result.set(target, 'reference')
  for (const target of [...stringList(record.source_ids), ...stringList(record.sources), ...stringList(record.supplementary_sources),
    ...stringList(attributes.source_ids), ...stringList([record.archive_id, attributes.archive_id])]) result.set(target, 'source')
  if (node.delivery && record.reference_original !== false &&
      (nodes.has(node.delivery) || record.reference_original === true || record.submission_source === 'workspace_import' ||
        Boolean(record.source_sha256))) result.set(node.delivery, 'source')
  return result
}

function applyAnnotationRevisions(db, nodes, bounded) {
  const annotations = new Map()
  const prefix = bounded ? bounded[1]+'_'+bounded[2]+'/' : ''
  for (const row of retrievalAnnotations(db,bounded?.[0])) {
    if (!row.context_ref.startsWith(prefix)) continue
    const { project_profile_disabled, ...annotation } = row.retrieval
    if (typeof annotation.path !== 'string' || !annotation.path.startsWith('native/')) continue
    const node = nodes.get(businessId(row.workspace_id, annotation.path.slice(7)))
    if (!node?.project_id) continue
    const separator = row.context_ref.lastIndexOf('/')
    const context = row.context_ref.slice(0, separator)
    const scopeMatches = node.context_id === null ? context.startsWith(node.project_id + '_') :
      context === node.project_id + '_' + node.context_id
    if (!scopeMatches || row.context_ref.slice(separator + 1) !== hash(annotation.path)) continue
    group(annotations, node.id, [row.context_ref, annotation])
  }
  for (const [id, records] of annotations) {
    const node = nodes.get(id)
    node.revision = digest([node.revision, records])
    // Versions and validity on a scope annotation may apply to a particular page revision.
    // Avoid a strong comparison until applicability can be established for both entries.
    node.annotatedVersionScope = records.some(([, annotation]) =>
      Boolean(annotation.versions?.length || annotation.validity))
  }
}

function conceptApplicability(node) {
  const { record = {}, attributes = {} } = node
  return [node.context_id, plainText(record.scope ?? attributes.scope), record.target_scope ?? null,
    Array.isArray(record.targets) ? [...record.targets].sort() : null]
}

// Only compare current records with the same declared applicability.
export function comparableDefinitions(a,b) {
  const key=node=>plainText(node.record?.concept_key ?? node.attributes?.concept_key)
  return a.status==='published' && b.status==='published' && a.entry_type==='memory' && b.entry_type==='memory' &&
    a.workspace_id===b.workspace_id && a.project_id===b.project_id && key(a) && key(a)===key(b) &&
    Boolean(conceptApplicability(a)[1]) && digest(conceptApplicability(a))===digest(conceptApplicability(b)) &&
    !a.annotatedVersionScope && !b.annotatedVersionScope && digest(conceptVersion(a))===digest(conceptVersion(b)) &&
    plainText(a.body)!==plainText(b.body)
}

function conceptVersion(node) {
  const { record = {}, attributes = {} } = node
  const validity = record.validity ?? attributes.validity
  return [record.version ?? attributes.version ?? null, record.versions ?? attributes.versions ?? [],
    validity?.from ?? record.effective_from ?? attributes.effective_from ?? null,
    validity?.to ?? record.effective_to ?? attributes.effective_to ?? null,
    record.effective_validity ?? attributes.effective_validity ?? null]
}

// AI 在个人或空间层比较本层的正式记忆。只读取该层正文，不混入画像、项目或其他空间。
export function inspectUpperRelations(db,workspace) {
  const level=workspace ? 'workspace' : 'personal'
  const rows=db.prepare("SELECT * FROM memory_entries WHERE owner_level=? AND workspace_id IS ? AND entry_type='memory' AND status='published' ORDER BY entry_id").all(level,workspace || null)
  const nodes=new Map(rows.map(row=>{const node=memoryNode(row);return [node.id,node]}))
  if (!workspace) {
    for (const node of archiveNodes(db,new Map(),null,true)) if (node.visible) nodes.set(node.id,node)
  }
  return {nodes,candidates:[]}
}

export function inspectRelations(db, root, { workspaceId, projectId, contextId, changes, checkFiles = true } = {}) {
  const bounded = contextId===undefined ? null : [workspaceId,projectId,contextId]
  const where = bounded ? " WHERE workspace_id=? AND project_id=? AND (context_id IS NULL OR context_id=?) AND owner_level='project'" : ''
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='catalog_entries'").get() ?
    'catalog_entries' : 'memory_entries'
  const memory = db.prepare('SELECT * FROM '+table+where+' ORDER BY entry_id').all(...(bounded ?? [])).map(memoryNode)
  const accepted = new Map()
  for (const node of memory) {
    if (node.delivery && node.record.status === 'confirmed' &&
        (node.record.level === 'project' || node.record.submission_source === 'workspace_import')) {
      group(accepted, node.delivery, node)
    }
  }
  const archives = archiveNodes(db, accepted, bounded)
  const byId = new Map([...memory, ...archives].map(node => [node.id, node]))
  const byEntry = new Map(memory.map(node => [node.entry_id, node]))
  const byRecord = new Map()
  for (const node of memory) group(byRecord, node.record_id, node)
  const inScope = node => node && (workspaceId === undefined || node.workspace_id === workspaceId) &&
    (projectId === undefined || node.project_id === projectId)
  const visible = node => inScope(node) && node.visible
  const nodes = new Map([...byId].filter(([, node]) => visible(node)))
  applyAnnotationRevisions(db, nodes, bounded)
  const nativeProjects = new Map(db.prepare(
    "SELECT w.workspace_id, s.value FROM workspaces w JOIN workspace_state s USING (workspace_id) WHERE w.storage = 'native'"
  ).all().map(row => [row.workspace_id, Object.keys(metadata(row.value).projects ?? {})]))
  const projectCandidate = node => Boolean(node.workspace_id && node.project_id &&
    nativeProjects.get(node.workspace_id)?.includes(node.project_id))
  const changedArchives = new Set(changes?.archives ?? [])
  const changed = changes && new Set(changedArchives)
  for (const entry of changes?.entries ?? []) {
    changed.add(entry)
    const node = byEntry.get(entry)
    if (node) changed.add(node.id)
    else {
      changed.add(businessId(null, entry))
      try {
        const pair = JSON.parse(entry)
        if (Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string')) {
          changed.add(businessId(...pair))
        }
      } catch { /* A personal SQLite entry ID need not be JSON. */ }
    }
  }
  const links = new Map()
  for (const node of nodes.values()) {
    const targets = sourceLinks(node, byId)
    links.set(node.id, targets)
    if (!node.entry_id) continue
    const bound = [...targets.keys()].filter(id => {
      const archive = byId.get(id)
      return archive?.rawId && archive.visible && sameScope(node, archive)
    }).sort()
    if (bound.length) node.revision = digest([node.revision, bound.map(id => [id, byId.get(id).revision])])
    if (!bound.includes(node.archive_id)) {
      node.archive_id = targets.get(node.delivery) === 'source' && bound.includes(node.delivery) ? node.delivery : null
    }
    if (changed && bound.some(id => changedArchives.has(id))) changed.add(node.id)
  }
  const touched = ids => !changed || ids.some(id => changed.has(id))
  const issues = new Map()
  const candidates = new Map()
  const stored = new Map()
  const declared = new Set()
  const identifier = node => plainText(node.record?.concept_key ?? node.attributes?.concept_key)
  const resolve = (node, target) => byId.get(target) ?? byEntry.get(target) ??
    (byRecord.get(target) ?? []).find(other => other.workspace_id === node.workspace_id) ?? byRecord.get(target)?.[0]

  function report(kind, scope, entries, evidence, { identity = entries, affected = entries } = {}) {
    if (!touched(affected)) return
    const { workspace_id = null, project_id = null } = scope ?? {}
    const id = digest([kind, workspace_id, project_id, identity])
    issues.set(id, { id, kind, workspace_id, project_id, entries, evidence })
  }

  function candidate(from, to, type, evidence) {
    if (!projectCandidate(from) || !sameScope(from, to) || !touched([from.id, to.id]) ||
        (from.context_id && to.context_id && from.context_id !== to.context_id)) return
    if (type !== 'update' && from.id > to.id) [from, to] = [to, from]
    const pair = pairKey(from.id, to.id)
    const edges = stored.get(pair) ?? []
    if (edges.length > 1 || (type === 'related' && declared.has(pair))) return
    const existing = edges[0] ?? null
    if (existing && !existing.automatic && existing.type === type && (type !== 'update' || existing.from === from.id)) return
    if (type === 'related' && existing && !existing.automatic) return
    const revisions = { from:from.revision, to:to.revision }
    const id = relationCandidateId({ from:from.id,to:to.id,type,revisions,existing })
    candidates.set(id, { id, from:from.id, to:to.id, type, workspace_id:from.workspace_id, project_id:from.project_id,
      revisions, existing, evidence })
  }

  for (const row of db.prepare('SELECT value FROM memory_relations ORDER BY position').iterate()) {
    const edge = JSON.parse(row.value)
    group(stored, pairKey(edge.from, edge.to), edge)
  }
  for (const [key, edges] of stored) {
    const endpoints = JSON.parse(key)
    const known = endpoints.map(id => byId.get(id))
    const exposed = known.filter(node => visible(node))
    if (!exposed.length && (workspaceId !== undefined || projectId !== undefined || known.some(Boolean))) continue
    const scope = exposed[0]
    const options = { identity:endpoints, affected:endpoints }
    const redacted = exposed.map(node => node.id)
    const crossProject = known.every(node=>node?.level==='project') &&
      known[0].workspace_id===known[1].workspace_id && known[0].project_id!==known[1].project_id
    const inaccessible = known.some(node => node && !(crossProject ? node.visible : visible(node))) ||
      (known.every(Boolean) && known[0].workspace_id !== known[1].workspace_id)
    const entries = inaccessible || crossProject && exposed.length!==2 ? redacted : endpoints
    if (edges.length > 1) report('edge-duplicate', scope, entries,
      '同一端点对登记了 ' + edges.length + ' 条关系', options)
    if (endpoints[0] === endpoints[1] || edges.some(edge => !relationTypes.has(edge.type))) {
      report('edge-invalid', scope, entries, '关系类型无效或两个端点相同', options)
    }
    if (inaccessible) report('edge-inaccessible', scope, redacted, '登记关系含不可访问端点', options)
    else if (!known.every(Boolean)) report('edge-dangling', scope, entries, '登记关系的端点已缺失', options)
  }

  const superseded = new Map()
  for (const node of nodes.values()) {
    if (node.rawId) inspectOriginals(node, root, checkFiles && touched([node.id]), report)
    for (const [target, type] of links.get(node.id)) {
      const other = resolve(node, target)
      const otherId = other?.id ?? target
      const options = { identity:[node.id, otherId], affected:[node.id, otherId] }
      if (!other) report(type + '-missing', node, [node.id], '明确引用的目标不存在', options)
      else if (!(type==='reference' && node.level==='project' && other.level==='project' ? other.visible : visible(other)) ||
          node.workspace_id !== other.workspace_id || (other.rawId && !sameScope(node, other))) {
        report(type + '-inaccessible', node, [node.id], '明确引用的目标存在，但当前范围无法访问', options)
      } else if (node.id === other.id) {
        report(type + '-invalid', node, [node.id], '明确引用的目标与来源相同', options)
      } else {
        declared.add(pairKey(node.id, other.id))
        if (type === 'source' && other.rawId && (other.id === node.delivery || other.id === node.archive_id) &&
            node.record?.source_sha256 && other.files[0]?.sha256 !== node.record.source_sha256) {
          report('source-hash', node, [node.id, other.id], '原件登记的 SHA-256 与条目的来源校验值不符', options)
        }
      }
    }
    const next = node.record?.superseded_by ?? node.attributes?.superseded_by
    if (node.status !== 'superseded' && next === undefined) continue
    const other = typeof next === 'string' && next ? resolve(node, next) : null
    const options = { identity:[node.id, next ?? null], affected:[node.id, other?.id ?? next] }
    if (!other) report('superseded-missing', node, [node.id], '已替代条目缺少可解析的后续版本', options)
    else if (!visible(other) || !sameScope(node, other) || node.context_id !== other.context_id) {
      report('superseded-inaccessible', node, [node.id], '后续版本不在可访问的同一记忆范围', options)
    } else superseded.set(node.id, other.id)
  }

  for (const archive of archives.filter(node => node.invalid)) {
    if (workspaceId === undefined && projectId === undefined) inspectOriginals(archive, root, false, report)
  }

  const valid = new Map()
  for (const [start] of superseded) {
    const seen = new Map()
    let current = start
    while (superseded.has(current) && !valid.has(current) && !seen.has(current)) {
      seen.set(current, seen.size)
      current = superseded.get(current)
    }
    if (seen.has(current)) {
      const cycle = [...seen.keys()].slice(seen.get(current)).sort()
      report('superseded-cycle', nodes.get(current), cycle, '替代链形成环，无法确认先后顺序')
    }
    const verified = !seen.has(current) && (valid.get(current) ?? active(nodes.get(current)))
    for (const previous of seen.keys()) valid.set(previous, verified)
  }
  for (const [old, next] of superseded) {
    if (valid.get(old)) candidate(nodes.get(old), nodes.get(next), 'update', '原条目的 superseded_by 明确指向当前后续版本')
  }

  const concepts = new Map()
  const scopes = new Map()
  for (const node of nodes.values()) {
    if (!active(node) || node.rawId && node.level === 'source') continue
    const key = [node.workspace_id, node.project_id]
    if (changed) group(scopes, JSON.stringify(key), node)
    const concept = identifier(node)
    if (concept) group(concepts, JSON.stringify([...key, concept]), node)
  }
  const classified = new Set()
  for (const items of concepts.values()) {
    for (const [index, from] of items.entries()) {
      for (const to of items.slice(index + 1)) {
        if (!touched([from.id, to.id])) continue
        const ends = [from.id, to.id].sort()
        classified.add(pairKey(from.id, to.id))
        const applicability = conceptApplicability(from)
        if (digest(applicability) !== digest(conceptApplicability(to))) {
          report('same-identifier-scope-conflict', from, ends, '概念标识相同，适用范围或上下文不同')
          continue
        }
        if (!applicability[1] || from.annotatedVersionScope || to.annotatedVersionScope ||
            digest(conceptVersion(from)) !== digest(conceptVersion(to))) continue
        const body = plainText(from.body)
        const comparison = plainText(to.body)
        if (!body || !comparison) continue
        if (body === comparison) candidate(from, to, 'same', '概念标识、适用范围、版本及正文一致')
        else candidate(from, to, 'difference', '概念标识、适用范围及版本一致，正文不同')
      }
    }
  }

  const relations = new MemoryRelations(root)
  for (const items of scopes.values()) {
    if (items.length < 2 || !projectCandidate(items[0]) || (changed && !items.some(node => changed.has(node.id)))) continue
    const entries = items.map(node => ({ ...node, workspace_id:node.workspace_id ?? undefined,
      text:node.body, concept_key:identifier(node), scope:conceptApplicability(node)[1] }))
    for (const from of entries) {
      for (const suggestion of relations.suggestions(entries, from.id, [])) {
        if (suggestion.type === 'related' && !classified.has(pairKey(from.id, suggestion.id))) {
          candidate(nodes.get(from.id), nodes.get(suggestion.id), 'related', suggestion.reason)
        }
      }
    }
  }
  return { nodes, issues:[...issues.values()].sort((a, b) => a.id.localeCompare(b.id)),
    candidates:[...candidates.values()].sort((a, b) => a.id.localeCompare(b.id)) }
}
