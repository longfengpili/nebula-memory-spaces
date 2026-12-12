import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { readArchivedCaptureReceipt, readCaptureReceipt } from './capture-receipts.mjs'
import { typedReviewId } from '../reviews/review-resources.mjs'

export function metadataPath(root, ...parts) {
  const file = path.join(root, ...parts)
  try {
    const real = fs.realpathSync(file)
    if (path.relative(root, real) !== path.join(...parts)) throw new Error('任务记录路径已重定向')
    return { file, stat:fs.lstatSync(file) }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const maxPreview = 8 * 1024 * 1024
const supported = /\.(?:md|sql|txt|json|html?|pdf|csv|png|jpe?g|xlsx|docx|pptx)$/i
function textRecord(record) {
  if (!record?.stat.isFile() || record.stat.size > maxPreview) return null
  return fs.readFileSync(record.file, 'utf8')
}

export function receiptStatuses(receipt) {
  if (Array.isArray(receipt?.outcomes) && receipt.outcomes.length) {
    return [...new Set(receipt.outcomes.map(row=>row.current_status ?? row.status ?? 'unknown'))]
  }
  return [receipt?.status ?? (receipt?.receipt_id && receipt.outcomes?.length === 0 ? 'none' : 'unknown')]
}

export function localCapture(work, kind, id) {
  const base = kind === 'calculation' ? ['calculations',id] : ['analysis-runs',id,'artifacts','orchestrator']
  try { return JSON.parse(textRecord(metadataPath(work,'.data-agent',...base,'memory-capture.json'))) } catch { return null }
}

export function calculations(work) {
  const dir = metadataPath(work, '.data-agent', 'calculations')
  if (!dir?.stat.isDirectory()) return []
  const tasks = []
  for (const entry of fs.readdirSync(dir.file, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) continue
    const record = metadataPath(work, '.data-agent', 'calculations', entry.name, 'result.md')
    if (!record?.stat.isFile()) continue
    const content = textRecord(record) ?? ''
    const request = content.match(/^-\s*请求(?:与交付类型)?\s*[：:]\s*([^\r\n]+)/m)?.[1] ?? content.match(/^#\s+([^\r\n]+)/m)?.[1]
    const matches = [...content.matchAll(/^-\s*状态\s*[：:]\s*([^\r\n]+)/gm)]
    tasks.push({kind:'calculation', request:request?.trim().slice(0,500), id:entry.name, status:matches.length === 1 ? matches[0][1].trim() : '未记录',
      at:record.stat.mtimeMs, registeredAt:null})
  }
  return tasks
}

export function deliveryDetail(service, key, evidence) {
  const parts = JSON.parse(key)
  if (!Array.isArray(parts) || ![4,5].includes(parts.length)) throw new Error('任务编号无效')
  const [workspace, project, context, id, kind = 'formal'] = parts
  if (!['formal','calculation'].includes(kind) || typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('任务编号无效')
  const binding = service.bindings(workspace).find(b => b.owner === 'data-agent' && b.project_id === project && b.context_id === context)
  if (!binding) throw new Error('任务绑定不存在')
  const space=service.workspace(workspace)
  service.bindingPlatform(space,binding)
  const scope = {workspace_id:workspace,project_id:project,context_id:context}
  let work
  try {
    service.verifyBinding(space,binding)
    work = fs.realpathSync(binding.work_directory)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const container = kind === 'formal' ? 'analysis-runs' : 'calculations'
  const base = [container, id]
  const locate = (...suffix) => work ? metadataPath(work, '.data-agent', ...base, ...suffix) : null
  const taskIsPresent=locate()?.stat.isDirectory()
  const archivedReceipt=taskIsPresent ? null : readArchivedCaptureReceipt(service,scope,kind,id)
  if (!taskIsPresent && !archivedReceipt) throw new Error('任务不存在')
  const files = []
  const delivered = new Map()
  const add = (group, ref) => {
    if (typeof ref !== 'string' || !supported.test(ref)) return
    const parts = ref.replaceAll('\\','/').split('/')
    if (parts.some(s => !s || s === '.' || s === '..' || /[<>:"|?*\x00-\x1f]/.test(s))) return
    if (files.some(f => f.group === group && f.ref === parts.join('/'))) return
    let record
    try { record = locate(...parts) } catch { return }
    if (record?.stat.isFile()) files.push({group,ref:parts.join('/'),readable:record.stat.size <= maxPreview})
  }
  const indexed = (group, ref) => {
    const prefix = base.join('/') + '/'
    const normalized = typeof ref === 'string' && ref.replaceAll('\\','/')
    if (normalized && normalized.startsWith(prefix)) add(group, normalized.slice(prefix.length))
  }
  const receiptRef = kind === 'formal' ? 'artifacts/orchestrator/memory-capture.json' : 'memory-capture.json'
  const json = ref => {
    try { return JSON.parse(textRecord(locate(...ref.split('/')))) } catch { return null }
  }
  if (kind === 'formal') {
    const state = json('state.json')
    if (state?.task_id === id) {
      for (const [ref, hash] of Object.entries(state.report ?? {})) {
        indexed('报告稿', ref)
        const relative = ['reports', path.basename(work), id, '报告.md']
        let report
        try { report = metadataPath(work, ...relative) } catch { continue }
        if (report?.stat.isFile() && report.stat.size <= maxPreview &&
            createHash('sha256').update(fs.readFileSync(report.file)).digest('hex') === hash) {
          const destination = relative.join('/')
          files.push({group:'交付物',ref:destination,readable:true})
          delivered.set(destination, {parts:relative,hash,source:ref.replaceAll('\\','/')})
        }
      }
      for (const ref of Object.keys(state.report_review?.fingerprints ?? {})) {
        if (ref.replaceAll('\\','/').startsWith(base.join('/') + '/reviews/')) indexed('审核证据', ref)
      }
    }
    add('原始记录', 'state.json')
    add('原始记录', 'artifacts/orchestrator/knowledge-usage.md')
  } else {
    add('交付物','result.md')
    add('审核证据','review.md')
    add('原始记录','knowledge-usage.md')
  }
  const local = json(receiptRef)
  let authoritative = archivedReceipt
  let receiptUnavailable = false
  if (service.database && taskIsPresent) {
    try { authoritative = readCaptureReceipt(service,{...scope,kind,task_id:id}) }
    catch { receiptUnavailable = true }
  }
  const receipt = authoritative ?? (local?.receipt_id ? null : local)
  if (!local?.receipt_id || authoritative) add('原始记录', receiptRef)
  const signedFiles = new Map()
  const archived = authoritative ? service.sourceArchive.deliveryDocument(scope,id,kind) : {}
  const prefix = base.join('/') + '/'
  for (const row of authoritative?.task_summary.evidence ?? []) {
    const full = row.ref?.replaceAll('\\','/')
    if (!full?.startsWith(prefix) || !/^[a-f\d]{64}$/.test(row.sha256)) continue
    const ref = full.slice(prefix.length)
    const archive = archived.files?.find(item=>item.name.replaceAll('\\','/') === full && item.sha256 === row.sha256)
    signedFiles.set(ref,{hash:row.sha256,archive})
    indexed('原始证据',full)
    if (!files.some(file=>file.ref === ref && file.group === '原始证据')) {
      files.push({group:'原始证据',ref,readable:!!archive && archive.size <= maxPreview,
        issue:archive ? '超过预览大小' : '签发原件当前不可读取'})
    } else if (archive?.size <= maxPreview) {
      files.find(file=>file.ref === ref && file.group === '原始证据').readable = true
    }
  }
  for (const item of !authoritative && Array.isArray(local?.items) ? local.items : []) {
    for (const ref of Array.isArray(item?.evidence_refs) ? item.evidence_refs : []) indexed('原始证据',ref)
  }
  const usage = files.find(f => f.ref.endsWith('knowledge-usage.md') && f.readable)
  if (usage && !authoritative) {
    const source = textRecord(locate(...usage.ref.split('/'))) ?? ''
    for (const line of source.split(/\r?\n/)) {
      const column = line.trim().split(/(?<!\\)\|/)[7]
      if (!column) continue
      for (const match of column.matchAll(/\[[^\]]*\]\(([^)]+)\)|`([^`]+)`|^\s*([^<>`[\]|]+?)\s*$/g)) {
        const ref = (match[1] ?? match[2] ?? match[3]).trim().replaceAll('\\','/')
        if (ref.startsWith(base.join('/') + '/')) indexed('原始证据',ref)
        else if (/^(?:artifacts|reviews|planning|handoffs)\//.test(ref)) add('原始证据',ref)
      }
    }
  }
  if (evidence != null) {
    const file = files.find(f => f.ref === evidence && f.readable)
    if (!file) throw new Error('证据不可读取')
    const release = delivered.get(file.ref)
    const signed = signedFiles.get(file.ref)
    const expected = signed?.hash ?? (release && authoritative ?
      authoritative.task_summary?.evidence?.find(row=>row.ref?.replaceAll('\\','/')===release.source)?.sha256 ?? release.hash : release?.hash)
    let bytes
    if (signed?.archive) {
      const item = service.sourceArchive.file(archived.archive_id,String(signed.archive.index))
      if (item.size > maxPreview) throw new Error('归档原件超过预览大小')
      bytes = fs.readFileSync(item.path)
    } else {
      const record = release ? metadataPath(work, ...release.parts) : locate(...file.ref.split('/'))
      if (!record?.stat.isFile() || record.stat.size > maxPreview) throw new Error('证据不可读取')
      bytes = fs.readFileSync(record.file)
    }
    if (expected && createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('当前文件与星域签发版本不同，无法展示签发原文')
    return {name:path.basename(file.ref), data:bytes.toString('base64')}
  }
  let outcomes = null
  if (Array.isArray(receipt?.outcomes)) outcomes = receipt.outcomes.filter(r=>typeof r?.candidate==='string').map(r=>({
    candidate:r.candidate, status:r.status, currentStatus:r.current_status,
    action:r.action, reason:r.reason, outcomeId:r.outcome_id,
    issuedMemoryId:r.memory_id, memoryVersion:r.memory_version, targetRevision:r.target_revision, targetId:r.target_id, currentVersion:r.current_version,
    currentAt:r.current_at, reviewedAt:r.reviewed_at, reviewReason:r.review_reason, reviewDecision:r.review_decision,
    memoryId:r.current_memory_id ?? (r.current_status && ['unavailable','rejected','superseded'].includes(r.current_status) ? null : r.memory_id), reviewId:r.review_candidate_id ? typedReviewId('conflict',{
      workspace_id:workspace, project_id:project, context_id:context, id:r.review_candidate_id
    }) : undefined
  }))
  if (!outcomes && receipt) {
    const rows = new Map()
    for (const item of Array.isArray(receipt.items) ? receipt.items : []) {
      if (typeof item?.concept_key === 'string') rows.set(item.concept_key, {candidate:item.concept_key,status:null})
    }
    // 旧回执只有批次计数。仅在计数覆盖全部具名候选时还原逐条结果。
    const count = rows.size
    if (count > 0 && count === receipt.items.length && receipt.status === 'published' &&
        receipt.published === count && Number.isInteger(receipt.added) && receipt.added >= 0 &&
        receipt.added <= count && receipt.existing === count - receipt.added &&
        !receipt.pending_conflicts?.length) {
      for (const row of rows.values()) {
        row.status = 'published'
        if (receipt.added === count) row.added = true
      }
    }
    for (const item of Array.isArray(receipt.reused) ? receipt.reused : []) {
      if (typeof item?.candidate === 'string') rows.set(item.candidate,{candidate:item.candidate,status:'reused',memoryId:item.memory_id})
    }
    for (const item of Array.isArray(receipt.pending_conflicts) ? receipt.pending_conflicts : []) {
      if (typeof item?.concept_key === 'string' && item.id) rows.set(item.concept_key,{candidate:item.concept_key,status:'conflict_pending',
        reviewId:typedReviewId('conflict',{workspace_id:workspace,project_id:project,context_id:context,id:item.id})})
    }
    if (rows.size || receipt.status === 'none') outcomes = [...rows.values()]
  }
  return {kind,files,outcomes,receiptStatus:receipt?.status ?? null, receiptStatuses:receiptStatuses(receipt),
    receiptSource:authoritative ? 'nebula' : receiptUnavailable || local?.receipt_id ? 'unavailable' : 'local',
    taskSummary:authoritative?.task_summary ?? null, receiptId:authoritative?.receipt_id ?? null, issuedAt:authoritative?.issued_at ?? null}
}
