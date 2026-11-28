import fs from 'node:fs'
import path from 'node:path'

// 只读取约定位置，拒绝重定向到业务目录之外的目录或文件。
function metadataPath(root, ...parts) {
  const file = path.join(root, ...parts)
  try {
    const real = fs.realpathSync(file)
    const relative = path.relative(root, real)
    if (relative !== path.join(...parts)) throw new Error('任务元数据路径已重定向')
    return { file, stat:fs.lstatSync(file) }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function memoryReference(source, workspaceId) {
  const link = source.match(/[?&]memory=([^&\s)]+)/)?.[1]
  if (link) {
    try {
      const id = decodeURIComponent(link)
      if (/^(?:business:|source-archive:|ordinary:)/.test(id) && id.length <= 1000) return id
    } catch { /* 忽略格式无效的链接，继续检查索引引用 */ }
  }
  const native = source.match(/(?<![\w/\\])(?:native|personal)\/[a-f0-9-]{36}(?![\w/])/i)?.[0]
  if (native) {
    const workspace = native.startsWith('personal/') ? 'personal' : workspaceId
    return 'business:' + JSON.stringify([workspace, native])
  }
  return source.match(/\bsource-archive:[A-Za-z0-9_-]+:v\d{3}\b/)?.[0]
}

function knowledgeUsage(work, id, workspaceId) {
  const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'artifacts', 'orchestrator', 'knowledge-usage.md')
  if (!record) return null
  if (!record.stat.isFile()) throw new Error('任务知识使用索引不可读')
  const text = fs.readFileSync(record.file, 'utf8')
  const section = text.match(/^##\s+已发布知识的使用\s*$([\s\S]*?)(?=^#{1,2}\s|$(?![\s\S]))/m)?.[1] ?? ''
  const counts = { adopted:0, partial:0, unresolved:0, items:[] }
  const dispositions = new Map([['采用','adopted'], ['部分采用','partial'], ['待核实','unresolved']])
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const columns = line.trim().split(/(?<!\\)\|/).slice(1)
    const key = dispositions.get(columns[5]?.replace(/[*_`]/g, '').trim())
    if (!key) continue
    counts[key]++
    const source = columns[0]?.trim().split(/<br\s*\/?\s*>/i)[0] ?? ''
    const name = source.match(/\[([^\]]+)\]\(/)?.[1] ?? source.match(/`([^`]+)`/)?.[1] ?? source
    const title = name.replace(/\\\|/g, '|').trim().split(/[/\\]/).at(-1).slice(0, 160)
    const memoryId = memoryReference(source, workspaceId)
    counts.items.push({ title:title || '知识记录', disposition:key, ...(memoryId ? { memoryId } : {}) })
  }
  return { at:record.stat.mtimeMs, counts }
}

function readTasks(work) {
  const root = metadataPath(work, '.data-agent', 'analysis-runs')
  if (!root) return []
  if (!root.stat.isDirectory()) throw new Error('任务目录不可读')
  const tasks = []
  for (const entry of fs.readdirSync(root.file, { withFileTypes:true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue
    const id = entry.name
    const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'state.json')
    if (!record?.stat.isFile()) continue
    const state = JSON.parse(fs.readFileSync(record.file, 'utf8'))
    if (state.task_id !== id || typeof state.status !== 'string') continue
    tasks.push({ id, status:state.status, at:record.stat.mtimeMs })
  }
  return tasks
}

const inProgress = new Set(['planned', 'running', 'reviewed', 'blocked', 'paused'])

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
      let bindings = []
      if (space.data_agent_root) {
        service.assertPlatformOwner(id, space.data_agent_root)
        bindings = service.bindings(id).filter(binding => {
          if (binding.owner !== 'data-agent') return false
          try { service.verifyBinding(space, binding); return true }
          catch { return false }
        })
      }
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
          for (const candidate of readTasks(work)) {
            const key = JSON.stringify([id, binding.project_id, binding.context_id, candidate.id])
            tasks.push({ ...candidate, key, project:projectName(binding.project_id), workspace:space.name, workspaceId:id,
              active:inProgress.has(candidate.status), work })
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
  const selected = tasks.find(task => task.key === selectedTask) ?? tasks[0]
  const publicTask = ({ work, workspaceId, ...summary }) => summary
  const task = selected ? { ...publicTask(selected), knowledge:null } : null
  const usage = []
  for (const candidate of tasks) {
    try {
      const record = knowledgeUsage(candidate.work, candidate.id, candidate.workspaceId)
      if (candidate === selected) task.knowledge = record?.counts ?? null
      if (record?.counts.items.length) usage.push({ candidate, ...record })
    } catch {
      if (candidate === selected) task.knowledgeUnavailable = true
      partial = true
    }
  }
  const memoryUsage = usage.sort((a, b) => b.at - a.at || a.candidate.key.localeCompare(b.candidate.key))
    .flatMap(({ candidate, counts }) => counts.items.map(item => ({
      project:candidate.project, taskId:candidate.id, ...item
    })))
  projectLinks.sort((a, b) => Number(Boolean(b.directory)) - Number(Boolean(a.directory)))
  return { connections, projectLinks, task, tasks:tasks.map(publicTask), memory,
    memoryUsage, recalls:service.searchHistory.recent(), partial }
}
