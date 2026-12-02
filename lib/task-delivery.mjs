import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { typedReviewId } from './review-resources.mjs'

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

export function calculations(work) {
  const dir = metadataPath(work, '.data-agent', 'calculations')
  if (!dir?.stat.isDirectory()) return []
  const tasks = []
  for (const entry of fs.readdirSync(dir.file, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) continue
    const record = metadataPath(work, '.data-agent', 'calculations', entry.name, 'result.md')
    if (!record?.stat.isFile()) continue
    const matches = [...(textRecord(record) ?? '').matchAll(/^-\s*状态\s*[：:]\s*([^\r\n]+)/gm)]
    tasks.push({kind:'calculation', id:entry.name, status:matches.length === 1 ? matches[0][1].trim() : '未记录',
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
  service.verifyBinding(service.workspace(workspace), binding)
  const work = fs.realpathSync(binding.work_directory)
  if (path.relative(binding.work_directory, work)) throw new Error('业务目录已重定向')
  const container = kind === 'formal' ? 'analysis-runs' : 'calculations'
  const base = [container, id]
  const locate = (...suffix) => metadataPath(work, '.data-agent', ...base, ...suffix)
  if (!locate()?.stat.isDirectory()) throw new Error('任务不存在')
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
          const ref = relative.join('/')
          files.push({group:'交付物',ref,readable:true})
          delivered.set(ref, relative)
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
  add('原始记录', receiptRef)
  const receipt = json(receiptRef)
  for (const item of Array.isArray(receipt?.items) ? receipt.items : []) {
    for (const ref of Array.isArray(item?.evidence_refs) ? item.evidence_refs : []) indexed('原始证据',ref)
  }
  const usage = files.find(f => f.ref.endsWith('knowledge-usage.md') && f.readable)
  if (usage) {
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
    const record = delivered.has(file.ref) ? metadataPath(work, ...delivered.get(file.ref)) : locate(...file.ref.split('/'))
    if (!record?.stat.isFile() || record.stat.size > maxPreview) throw new Error('证据不可读取')
    return {name:path.basename(record.file), data:fs.readFileSync(record.file).toString('base64')}
  }
  let outcomes = null
  if (Array.isArray(receipt?.outcomes)) outcomes = receipt.outcomes.filter(r=>typeof r?.candidate==='string').map(r=>({
    candidate:r.candidate, status:r.status, memoryId:r.memory_id, reviewId:r.review_candidate_id ? typedReviewId('conflict',{
      workspace_id:workspace, project_id:project, context_id:context, id:r.review_candidate_id
    }) : undefined
  }))
  if (!outcomes && receipt) {
    const rows = new Map()
    for (const item of Array.isArray(receipt.items) ? receipt.items : []) {
      if (typeof item?.concept_key === 'string') rows.set(item.concept_key, {candidate:item.concept_key,status:null})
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
  return {kind,files,outcomes,receiptStatus:receipt?.status ?? null}
}
