import fs from 'node:fs'
import path from 'node:path'

import { listCaptureReceipts } from '../delivery/capture-receipts.mjs'
import { calculations, localCapture, metadataPath, receiptStatuses } from '../delivery/task-delivery.mjs'

function memoryReference(source, workspaceId) {
  const link = source.match(/[?&]memory=([^&\s)]+)/)?.[1]
  if (link) {
    try {
      const id = decodeURIComponent(link)
      if (/^(?:business:|source-archive:|ordinary:)/.test(id) && id.length <= 1000) return id
    } catch { /* 忽略格式无效的链接，继续检查索引引用 */ }
  }
  const resource = source.match(/business:\[\s*"[^"\n]+",\s*"[^"\n]+"\]|ordinary:[\w-]+/)?.[0]
  if (resource) return resource
  const native = source.match(/(?<![\w/\\])(?:native|personal)\/[a-f0-9-]{36}(?![\w/])/i)?.[0]
  if (native) {
    const workspace = native.startsWith('personal/') ? 'personal' : workspaceId
    return 'business:' + JSON.stringify([workspace, native])
  }
  return source.match(/\bsource-archive:[A-Za-z0-9_-]+:v\d{3}\b/)?.[0]
}

function knowledgeUsage(work, id, workspaceId, kind) {
  const record = kind === 'calculation' ? metadataPath(work, '.data-agent', 'calculations', id, 'knowledge-usage.md')
    : metadataPath(work, '.data-agent', 'analysis-runs', id, 'artifacts', 'orchestrator', 'knowledge-usage.md')
  if (!record) return null
  if (!record.stat.isFile()) throw new Error('任务知识使用索引不可读')
  const text = fs.readFileSync(record.file, 'utf8')
  const section = text.match(/^##\s+已发布知识的使用\s*$([\s\S]*?)(?=^#{1,2}\s|$(?![\s\S]))/m)?.[1] ?? ''
  const counts = { adopted:0, partial:0, unresolved:0, items:[] }
  const dispositions = new Map([['采用','adopted'], ['部分采用','partial'], ['待核实','unresolved'], ['未采用','unused']])
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const columns = line.trim().split(/(?<!\\)\|/).slice(1)
    const key = dispositions.get(columns[5]?.replace(/[*_`]/g, '').trim())
    if (!key) continue
    counts[key] = (counts[key] ?? 0) + 1
    const source = columns[0]?.trim().split(/<br\s*\/?\s*>/i)[0] ?? ''
    const name = source.match(/\[([^\]]+)\]\(/)?.[1] ?? source.match(/`([^`]+)`/)?.[1] ?? source
    const title = name.replace(/\\\|/g, '|').trim().split(/[/\\]/).at(-1).slice(0, 160)
    const memoryId = memoryReference(source, workspaceId)
    const revision = columns[0]?.match(/(?:\brevision\b|使用时版本)\s*[：:=]\s*`?([^\s<>`|，；;]+)/i)?.[1]
    counts.items.push({ ...(revision ? {revision} : {}), title:title || '知识记录', disposition:key, ...(memoryId ? { memoryId } : {}) })
  }
  if (!counts.items.length && !/无适用共享知识/.test(section.replace(/^.*待填写.*$/gm,''))) return null
  return { at:record.stat.mtimeMs, counts }
}

export function taskRegistrationTime(work, id) {
  if (typeof id !== 'string' || !/^T[0-9]{3,12}$/.test(id)) return null
  const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'planning', 'task-registration.json')
  if (!record?.stat.isFile()) return null
  const registration = JSON.parse(fs.readFileSync(record.file, 'utf8'))
  const at = Date.parse(registration?.started_at)
  return registration?.task_id === id && Number.isFinite(at) ? at : null
}

function readTasks(work) {
  const root = metadataPath(work, '.data-agent', 'analysis-runs')
  if (!root) return []
  if (!root.stat.isDirectory()) throw new Error('任务目录不可读')
  const tasks = []
  for (const entry of fs.readdirSync(root.file, { withFileTypes:true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue
    const id = entry.name
    const registeredAt = taskRegistrationTime(work, id)
    const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'state.json')
    if (!record?.stat.isFile()) {
      if (registeredAt !== null) tasks.push({id, status:'planning', at:registeredAt, registeredAt})
      continue
    }
    const state = JSON.parse(fs.readFileSync(record.file, 'utf8'))
    if (state.task_id !== id || typeof state.status !== 'string') continue
    let request
    try {
      const contract = metadataPath(work,'.data-agent','analysis-runs',id,'task-contract.md')
      if (contract?.stat.isFile() && contract.stat.size <= 1024*1024) {
        const json = fs.readFileSync(contract.file,'utf8').match(/```json\s*\r?\n([\s\S]*?)\r?\n```/)?.[1]
        if (json) request = JSON.parse(json).analysis_goal
      }
    } catch { /* 历史契约允许缺少结构化目标。 */ }
    tasks.push({ id, request:typeof request === 'string' ? request.slice(0,500) : undefined, status:state.status, at:record.stat.mtimeMs, registeredAt })
  }
  return tasks
}

const inProgress = new Set(['planning', 'planned', 'running', 'reviewed', 'blocked', 'paused'])

function taskTimeline({ work, id, at, active, registeredAt }, now) {
  const root = ['.data-agent', 'analysis-runs', id]
  const contract = metadataPath(work, ...root, 'task-contract.md')
  const log = metadataPath(work, ...root, 'agent-events.jsonl')
  let firstEvent = null
  let finishEvent = null
  if (log?.stat.isFile()) {
    for (const line of fs.readFileSync(log.file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      let event
      try { event = JSON.parse(line.trim()) }
      catch { continue }
      if (event?.task_id !== id) continue
      const stamp = Date.parse(event.timestamp)
      if (!Number.isFinite(stamp)) continue
      if (event.action === 'run_finish') {
        if (finishEvent === null || stamp > finishEvent) finishEvent = stamp
      } else if (firstEvent === null || stamp < firstEvent) firstEvent = stamp
    }
  }
  const finishedAt = active ? now : finishEvent ?? at
  const finishSource = finishEvent !== null ? 'event' : 'state'
  if (registeredAt !== null && registeredAt <= finishedAt) {
    return { startedAt:registeredAt, startSource:'registration', finishedAt, finishSource }
  }
  if (firstEvent !== null && firstEvent >= finishedAt) firstEvent = null
  const contractAt = contract?.stat.isFile() && contract.stat.mtimeMs <= finishedAt ? contract.stat.mtimeMs : null
  const useContract = contractAt !== null && (firstEvent === null || contractAt <= firstEvent)
  return {
    startedAt:useContract ? contractAt : firstEvent,
    startSource:useContract ? 'contract' : firstEvent === null ? null : 'event',
    finishedAt, finishSource
  }
}

function directoryRecallRows(rows) {
  const directories = new Map()
  for (const row of rows) {
    if (row.options?.homepage_sample) continue
    const { workspace_id, project_id, context_id } = row.scope ?? {}
    const at = Date.parse(row.at)
    if (!workspace_id || !project_id || !context_id || !Number.isFinite(at)) continue
    const key = JSON.stringify([workspace_id, project_id, context_id])
    if (!directories.has(key)) directories.set(key, [])
    directories.get(key).push({ row, at })
  }
  return directories
}

function recallsDuringTask(directoryRows, directoryKey, timeline) {
  if (!directoryRows || timeline?.startedAt == null || timeline.startedAt > timeline.finishedAt) return null
  return (directoryRows.get(directoryKey) ?? [])
    .filter(({ at }) => at >= timeline.startedAt && at <= timeline.finishedAt)
    .map(({ row }) => row)
}

export function homepageSummary(service, selectedTask) {
  const connections = { workspaces:0, products:0, scenes:0, unclassified:0, boundProjects:0, directories:0 }
  const memory = { pending:0, latest:null }
  const tasks = []
  const projectLinks = []
  let partial = false
  for (const entry of service.workspaces()) {
    if (entry.storage !== 'native') continue
    const id = entry.workspace_id
    try {
      const space = service.workspace(id)
      const { items:projects } = service.management.projects(id)
      connections.workspaces++
      for (const project of projects) {
        if (project.project_type === 'product') connections.products++
        else if (project.project_type === 'scene') connections.scenes++
        else connections.unclassified++
      }
      const bindings = service.bindings(id).filter(binding => {
        if (binding.owner !== 'data-agent') return false
        try { service.verifyBinding(space, binding); return true }
        catch { return false }
      })
      for (const project of projects) {
        const projectName = project.name ?? project.project_id
        const directories = bindings.filter(binding => binding.project_id === project.project_id)
        if (!directories.length) projectLinks.push({ project:projectName, directory:null })
        for (const binding of directories) {
          projectLinks.push({ project:projectName, directory:path.basename(binding.work_directory) })
        }
      }
      if (!bindings.length) continue
      connections.boundProjects += new Set(bindings.map(binding => binding.project_id)).size
      connections.directories += bindings.length
      const state = service.native.load(id)
      const projectName = key => state.projects?.[key]?.name ?? key
      for (const binding of bindings) {
        try {
          const work = fs.realpathSync(binding.work_directory)
          if (path.relative(binding.work_directory, work)) throw new Error('业务目录已重定向')
          const candidates = [...readTasks(work), ...calculations(work)]
          const profileScope = {workspace_id:id,project_id:binding.project_id,context_id:binding.context_id}
          let receipts = new Map()
          let unavailable = false
          if (service.database && candidates.length) {
            try { receipts = listCaptureReceipts(service,profileScope,candidates.map(task=>({kind:task.kind ?? 'formal',task_id:task.id}))) }
            catch { unavailable = true }
          }
          for (const candidate of candidates) {
            candidate.kind ??= 'formal'
            const signed = receipts.get(JSON.stringify([candidate.kind,candidate.id]))
            const local = signed ? null : localCapture(work,candidate.kind,candidate.id)
            candidate.captureStatuses = !signed && (local?.receipt_id || unavailable && !local) ? ['unavailable'] : receiptStatuses(signed ?? local)
            if (signed) {
              candidate.request = signed.task_summary?.request ?? candidate.request
              candidate.signedUsage = signed.task_summary?.memory_usage ?? null
              candidate.issuedAt = signed.issued_at
            }
            const parts = [id, binding.project_id, binding.context_id, candidate.id]
            if (candidate.kind === 'calculation') parts.push(candidate.kind)
            const key = JSON.stringify(parts)
            tasks.push({ ...candidate, key, project:projectName(binding.project_id), workspace:space.name, workspaceId:id, profileScope,
              active:inProgress.has(candidate.status), directory:path.basename(work), work,
              directoryKey:JSON.stringify([id, binding.project_id, binding.context_id]) })
          }
        } catch { partial = true }
      }
      for (const row of state.items) {
        if (!bindings.some(binding => binding.project_id === row.project_id && binding.context_id === row.context_id)) continue
        if (row.status === 'pending') memory.pending++
        if (row.status === 'confirmed' && row.task_id && row.publication_mode && row.confirmed_at &&
            (!memory.latest || row.confirmed_at > memory.latest.at)) {
          memory.latest = { title:row.title, project:projectName(row.project_id), at:row.confirmed_at }
        }
      }
    } catch { partial = true }
  }
  tasks.sort((a, b) => Number(b.active) - Number(a.active) || b.at - a.at || a.key.localeCompare(b.key))
  const filtered = tasks.find(task => task.key === selectedTask)
  const selected = filtered ?? tasks[0]
  const publicTask = ({ work, workspaceId, directoryKey, registeredAt, profileScope, signedUsage, ...summary }) => summary
  let selectedKnowledge = null
  let knowledgeUnavailable = false
  let directoryRows = null
  let filteredRecall = null
  const now = Date.now()
  let recent = null
  try {
    const historyRows = filtered || tasks.some(task => !task.active) ? service.searchHistory.rows() : undefined
    if (historyRows) directoryRows = directoryRecallRows(historyRows)
    recent = service.searchHistory.recent(historyRows)
  } catch { partial = true }
  const usage = []
  for (const candidate of tasks) {
    if (!candidate.active) {
      candidate.recallCount = null
      candidate.usageCount = null
    }
    if (candidate.kind === 'formal' && (!candidate.active || candidate === filtered)) {
      try {
        const timeline = taskTimeline(candidate, now)
        const rows = candidate.registeredAt !== null
          ? directoryRows && (directoryRows.get(candidate.directoryKey) ?? [])
            .filter(({ row }) => row.task_id === candidate.id).map(({ row }) => row)
          : recallsDuringTask(directoryRows, candidate.directoryKey, timeline)?.filter(row => !row.task_id) ?? null
        if (candidate === filtered) filteredRecall = rows
        const searches = rows?.filter(row => row.client === 'data-agent' && row.operation === 'memory-search')
        candidate.recallCount = searches?.length ?? null
        const hits = searches?.map(row => row.total ?? row.hits?.length)
        candidate.hitCount = hits?.every(n=>Number.isSafeInteger(n) && n >= 0) ? hits.reduce((a,b)=>a+b,0) : null
        if (!candidate.active) {
          Object.assign(candidate, timeline)
        }
      } catch { partial = true }
    }
    try {
      let record
      if (Object.hasOwn(candidate,'signedUsage')) {
        const items = candidate.signedUsage?.map(row=>({
          title:row.memory_id ?? '身份未记录', memoryId:row.memory_id, disposition:row.disposition, revision:row.revision
        }))
        if (items) record = {at:Date.parse(candidate.issuedAt),counts:{items,
          adopted:items.filter(item=>item.disposition === 'adopted').length,
          partial:items.filter(item=>item.disposition === 'partial').length,unresolved:0}}
      } else record = knowledgeUsage(candidate.work, candidate.id, candidate.workspaceId, candidate.kind)
      if (candidate === selected) selectedKnowledge = record?.counts ?? null
      if (!candidate.active && record) candidate.usageCount = record.counts.adopted + record.counts.partial
      if (record?.counts.items.length && (!filtered || candidate === filtered)) usage.push({ candidate, ...record })
    } catch {
      if (candidate === selected) knowledgeUnavailable = true
      partial = true
    }
  }
  const task = selected ? { ...publicTask(selected), knowledge:selectedKnowledge,
    ...(knowledgeUnavailable ? { knowledgeUnavailable } : {}) } : null
  const memoryUsage = usage.sort((a, b) => b.at - a.at || a.candidate.key.localeCompare(b.candidate.key))
    .flatMap(({ candidate, counts }) => counts.items.map(item => ({
      project:candidate.project, taskId:candidate.id, taskKey:candidate.key, ...item
    })))
  const taskFilter = filtered ? { key:filtered.key, id:filtered.id, project:filtered.project,
    profileScope:filtered.profileScope,
    ...(filtered.registeredAt !== null ? { recallMode:'task' } : {}),
    recallAvailable:filteredRecall !== null } : null
  const recalls = filtered ? { total:filteredRecall?.length ?? 0,
    items:(filteredRecall ?? []).map(row => ({
      id:row.id, query:row.query, client:row.client, total:row.total ?? row.hits?.length ?? 0, at:row.at
    })) } : recent ?? {total:0,items:[]}
  projectLinks.sort((a, b) => Number(Boolean(b.directory)) - Number(Boolean(a.directory)))
  return { connections, projectLinks, task, taskFilter, tasks:tasks.map(publicTask), memory, memoryUsage, recalls,
    searchHistoryTotal:recent?.total ?? null, partial }
}
