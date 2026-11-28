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

function knowledgeUsage(work, id) {
  const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'artifacts', 'orchestrator', 'knowledge-usage.md')
  if (!record) return null
  if (!record.stat.isFile()) throw new Error('任务知识使用索引不可读')
  const text = fs.readFileSync(record.file, 'utf8')
  const section = text.match(/^##\s+已发布知识的使用\s*$([\s\S]*?)(?=^#{1,2}\s|$(?![\s\S]))/m)?.[1] ?? ''
  const counts = { adopted:0, partial:0, unresolved:0 }
  const dispositions = new Map([['采用','adopted'], ['部分采用','partial'], ['待核实','unresolved']])
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const columns = line.trim().split(/(?<!\\)\|/).slice(1)
    const key = dispositions.get(columns[5]?.replace(/[*_`]/g, '').trim())
    if (key) counts[key]++
  }
  return counts
}

function latestTask(work) {
  const root = metadataPath(work, '.data-agent', 'analysis-runs')
  if (!root) return null
  if (!root.stat.isDirectory()) throw new Error('任务目录不可读')
  let latest = null
  for (const entry of fs.readdirSync(root.file, { withFileTypes:true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue
    const id = entry.name
    const record = metadataPath(work, '.data-agent', 'analysis-runs', id, 'state.json')
    if (!record?.stat.isFile() || (latest && record.stat.mtimeMs <= latest.at)) continue
    const state = JSON.parse(fs.readFileSync(record.file, 'utf8'))
    if (state.task_id !== id || typeof state.status !== 'string') continue
    latest = { id, status:state.status, at:record.stat.mtimeMs }
  }
  return latest
}

export function homepageSummary(service) {
  const connections = { workspaces:0, products:0, scenes:0, unclassified:0, boundProjects:0, directories:0 }
  const memory = { pending:0, latest:null }
  let task = null
  let taskDirectory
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
      if (!space.data_agent_root) continue
      service.assertPlatformOwner(id, space.data_agent_root)
      const bindings = service.bindings(id).filter(binding => {
        if (binding.owner !== 'data-agent') return false
        try { service.verifyBinding(space, binding); return true }
        catch { return false }
      })
      if (!bindings.length) continue
      connections.boundProjects += new Set(bindings.map(binding => binding.project_id)).size
      connections.directories += bindings.length
      const state = service.native.load(id)
      const projectName = key => state.projects?.[key]?.name ?? key
      for (const binding of bindings) {
        try {
          const work = fs.realpathSync(binding.work_directory)
          if (path.relative(binding.work_directory, work)) throw new Error('业务目录已重定向')
          const candidate = latestTask(work)
          if (candidate && (!task || candidate.at > task.at)) {
            task = { ...candidate, project:projectName(binding.project_id), workspace:space.name }
            taskDirectory = work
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
  if (task) {
    task.knowledge = null
    try { task.knowledge = knowledgeUsage(taskDirectory, task.id) }
    catch { task.knowledgeUnavailable = true }
  }
  return { connections, task, memory, recall:service.searchHistory.latest(), partial }
}
