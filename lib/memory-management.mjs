import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const projectKey = /^P[0-9]+$/
const projectTypes = ['product', 'scene']
const defaults = { auto_strengthen: true, auto_forget: true }
const projectSettingsAuthorization = '用户在星云记忆管理中开启项目自动记忆，授权交付后直接入库。'

function nameOf(name, label, limit) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > limit || /[\u0000-\u001f]/.test(name)) {
    throw new Error(label + '无效')
  }
  return name.trim()
}

export class MemoryManagement {
  constructor(service, write) {
    this.service = service
    this.write = write
    this.prefs = path.join(service.root, 'settings', 'memory-behavior.json')
  }

  createWorkspace(input) {
    const database = this.service.database
    if (database && !database.db.isTransaction) return database.transaction(()=>this.createWorkspace(input))
    const name = nameOf(input.name, '空间名称', 80)
    const spaces = this.service.workspaces()
    const existing = spaces.find(space => space.name === name)
    if (existing) {
      if (existing.storage !== 'native') throw new Error('空间名称已被兼容空间使用')
      return existing
    }
    const used = new Set(spaces.map(space => space.workspace_id))
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 34)
    let workspace_id = slug ? 'company-' + slug : 'company-' + randomUUID().slice(0, 12)
    if (used.has(workspace_id)) workspace_id = 'company-' + randomUUID()
    return { ...this.service.createWorkspace({ name, workspace_id, storage: 'native' }), storage: 'native' }
  }

  renameWorkspace({ workspace_id, name }) {
    this.nativeState(workspace_id)
    name = nameOf(name, '空间名称', 80)
    if (this.service.workspaces().some(space => space.workspace_id !== workspace_id && space.name === name)) {
      throw new Error('空间名称已被使用')
    }
    return this.service.rename({ workspace_id, name })
  }

  nativeState(workspace_id, { metadataOnly = false } = {}) {
    const space = this.service.workspace(workspace_id)
    if (space.storage !== 'native') throw new Error('请选择原生工作空间')
    return metadataOnly ? this.service.native.metadata(workspace_id) : this.service.native.load(workspace_id)
  }

  projects(workspace_id) {
    const state = this.nativeState(workspace_id,{metadataOnly:true})
    const projects = new Map(Object.entries(state.projects ?? {}).map(([project_id, entry]) => [
      project_id, { project_id, name: entry.name, contexts: 0, context_ids: [] }
    ]))
    for (const binding of this.service.projects(workspace_id)) {
      const { project_id, name, connection, context_id } = binding
      if (!projects.has(project_id)) projects.set(project_id, { project_id, name, contexts: 0, context_ids: [] })
      const item = projects.get(project_id)
      item.context_ids.push(context_id)
      if (connection === 'data-agent') item.contexts += 1
    }
    const items = [...projects.values()].map(item => ({
      ...item, project_type: state.types[item.project_id] ?? 'unclassified',
      auto_memory: state.policies[item.project_id]?.enabled === true
    }))
    items.sort((a, b) => a.name.localeCompare(b.name) || a.project_id.localeCompare(b.project_id))
    return { items }
  }

  boundDirectories({ workspace_id, project_id }) {
    const space = this.service.workspace(workspace_id)
    this.nativeState(workspace_id)
    return this.service.bindings(workspace_id)
      .filter(item => item.owner === 'data-agent' && item.project_id === project_id)
      .map(item => {
        const status = this.service.bindingStatus(space, item)
        return { context_id:item.context_id, work_directory:item.work_directory,
          name:path.win32.basename(item.work_directory),
          device_name:status.startsWith('local_') ? os.hostname() : item.device_name, status }
      })
  }

  bindingList({workspace_id,project_id}) {
    const rows = this.service.projects(workspace_id)
    if (!project_id) return rows
    const details = this.boundDirectories({workspace_id,project_id})
    return rows.filter(row=>row.project_id===project_id).map(row=>{
      const detail = details.find(item=>item.context_id===row.context_id)
      return detail ? {...row,...detail,project_name:row.name} : row
    })
  }

  createProject(input, reserved = []) {
    const database = this.service.database
    if (database && !database.db.isTransaction) return database.transaction(()=>this.createProject(input,reserved))
    const { workspace_id, project_type, auto_memory = true } = input
    const name = nameOf(input.name, '项目名称', 120)
    if (!projectTypes.includes(project_type)) throw new Error('请选择产品或场景')
    if (typeof auto_memory !== 'boolean') throw new Error('自动记忆设置无效')
    const existing = this.projects(workspace_id).items.find(item => item.name === name)
    if (existing) {
      if (existing.project_type !== project_type) throw new Error('同名项目已经使用其他项目类型')
      if (input.auto_memory === true && !existing.auto_memory) throw new Error('同名项目已存在，请在项目设置中开启自动记忆')
      return { project_id: existing.project_id, name, project_type, auto_memory:existing.auto_memory }
    }
    const ids = [...reserved]
    for (const space of this.service.workspaces()) {
      if (space.workspace_id === 'default') continue
      ids.push(...this.service.bindings(space.workspace_id).map(binding => binding.project_id))
      if (space.storage === 'native') ids.push(...Object.keys(this.nativeState(space.workspace_id).projects ?? {}))
    }
    let highest = 0n
    for (const id of ids) {
      if (typeof id !== 'string' || !projectKey.test(id)) continue
      const number = BigInt(id.slice(1))
      if (number > highest) highest = number
    }
    const project_id = 'P' + String(highest + 1n).padStart(6, '0')
    const state = this.nativeState(workspace_id)
    state.projects ??= {}
    state.projects[project_id] = { name }
    state.types[project_id] = project_type
    if (auto_memory) this.service.native.authorize(state, project_id,
      '在星域新建项目时启用自动记忆，授权交付核验后直接入库。')
    this.service.native.save(workspace_id, state)
    return { project_id, name, project_type, auto_memory }
  }

  renameProject({ workspace_id, project_id, name, auto_memory, project_type }) {
    const database = this.service.database
    if (database && !database.db.isTransaction) return database.transaction(()=>
      this.renameProject({ workspace_id,project_id,name,auto_memory,project_type }))
    const state = this.nativeState(workspace_id)
    const { items } = this.projects(workspace_id)
    const project = items.find(item => item.project_id === project_id)
    if (!project) throw new Error('项目不属于当前空间')
    name = nameOf(name === undefined ? project.name : name, '项目名称', 120)
    if (auto_memory !== undefined && typeof auto_memory !== 'boolean') throw new Error('自动记忆设置无效')
    if (items.some(item => item.project_id !== project_id && item.name === name)) throw new Error('空间内已有同名项目')
    const typeChanged = project_type !== undefined && project_type !== project.project_type
    if (project_type !== undefined) this.service.native.setProjectType(state,project_id,project_type)
    const renamed = project.name !== name
    const policyChanged = auto_memory !== undefined && auto_memory !== project.auto_memory
    if (renamed) {
      state.projects ??= {}
      state.projects[project_id] = { ...state.projects[project_id], name }
    }
    if (policyChanged) {
      if (auto_memory) this.service.native.authorize(state, project_id, projectSettingsAuthorization)
      else this.service.native.revoke(state, project_id)
    }
    if (renamed || policyChanged || typeChanged) this.service.native.save(workspace_id, state)
    return { ...project, name, project_type:project_type ?? project.project_type, auto_memory:auto_memory ?? project.auto_memory }
  }

  updateProject(input) {
    const {name,project_type,context_id,settings} = input
    if (input.auto_memory !== undefined) throw new Error('请使用 settings.automatic_memory 设置项目开关')
    if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        Object.keys(settings).length!==1 || typeof settings.automatic_memory!=='boolean')) {
      throw new Error('项目自动记忆设置无效')
    }
    if (name === undefined && project_type === undefined && settings === undefined) throw new Error('缺少项目变更内容')
    if (project_type !== undefined && (!context_id || !this.service.resolve(input).native)) {
      throw new Error('更改项目类型须使用已绑定的原生目录')
    }
    return this.renameProject({...input,auto_memory:settings?.automatic_memory})
  }

  automatic({workspace_id,project_id}) {
    const project = this.projects(workspace_id).items.find(row=>row.project_id===project_id)
    if (!project) throw new Error('项目不属于当前空间')
    return {enabled:project.auto_memory}
  }

  setAutomatic({ workspace_id, project_id, enabled }) {
    const database = this.service.database
    if (database && !database.db.isTransaction) return database.transaction(()=>this.setAutomatic({workspace_id,project_id,enabled}))
    if (typeof enabled !== 'boolean') throw new Error('自动记忆设置无效')
    const { items } = this.projects(workspace_id)
    if (!items.some(item => item.project_id === project_id)) throw new Error('项目不属于当前空间')
    const state = this.nativeState(workspace_id)
    const policy = enabled ? this.service.native.authorize(state,project_id,projectSettingsAuthorization)
      : this.service.native.revoke(state,project_id)
    this.service.native.save(workspace_id,state)
    return policy
  }

  storedBehavior() {
    if (this.service.database) return this.service.database.readRecord('settings','','memory-behavior') ?? { ...defaults }
    if (!fs.existsSync(this.prefs)) return { ...defaults }
    if (!fs.lstatSync(this.prefs).isFile()) throw new Error('记忆开关文件不能重定向')
    const value = JSON.parse(fs.readFileSync(this.prefs, 'utf8'))
    if (typeof value.auto_strengthen !== 'boolean' || typeof value.auto_forget !== 'boolean') {
      throw new Error('记忆开关记录格式无效')
    }
    return value
  }

  behavior() {
    const { auto_strengthen, auto_forget } = this.storedBehavior()
    return { auto_strengthen, auto_forget }
  }

  setBehavior({ auto_strengthen, auto_forget }) {
    if ([auto_strengthen, auto_forget].some(value => typeof value !== 'boolean')) throw new Error('记忆开关须为布尔值')
    const previous = this.storedBehavior()
    const values = { auto_strengthen, auto_forget }
    const paused = Number.isFinite(previous.auto_forget_paused_at)
      ? previous.auto_forget_paused_at
      : previous.auto_forget ? Date.now() : (fs.statSync(this.prefs, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())
    const settings = auto_forget ? values : { ...values, auto_forget_paused_at:paused }
    if (this.service.database) this.service.database.writeRecord('settings','','memory-behavior',settings)
    else this.write(this.prefs, settings, true)
    return values
  }
}
