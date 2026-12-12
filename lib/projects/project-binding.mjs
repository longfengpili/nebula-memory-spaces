import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readable, readJson, writeJson, realDirectory, samePath } from './project-files.mjs'

export const WORKSPACE = /^[a-z0-9][a-z0-9_-]{0,47}$/
export const PROJECT = /^P[0-9]+$/
export const CONTEXT = /^C[0-9]+$/
export const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
export const scopeKey = ({ project_id, context_id }) => project_id + ':' + context_id

// Existing registrations without an index keep their original platform-local index.
function bindingIndex(platform, index) {
  const location = index ?? path.join(platform, 'project-index.json')
  if (!readable(location) || !path.isAbsolute(location) || !fs.lstatSync(location).isFile() ||
      !samePath(fs.realpathSync(location), path.resolve(location))) throw new Error('登记索引须为本机绝对路径的普通文件')
  return path.resolve(location)
}

const defaultIndex = () => process.env.NEBULA_DATA_AGENT_INDEX ?? path.join(
  process.env.DATA_AGENT_HOME || path.join(os.homedir(), '.data-agent'), 'project-index.json')
const legacyIndex = (platform, registration) => !registration.data_agent_index ||
  samePath(registration.data_agent_index, path.join(platform, 'project-index.json'))

function readProjectIndex(indexPath) {
  const index = readJson(indexPath)
  if (![1,2].includes(index?.schema_version) || !Array.isArray(index.projects)) throw new Error('项目登记索引无效')
  return index
}

function selectedBinding(record, target) {
  const matches = value => value && ['workspace_id','project_id','context_id','port'].every(key=>value[key] === target[key])
  if (record?.schema_version === 1) {
    if (target && !matches({ ...record.nebula, project_id:record.project_id, context_id:record.context_id })) throw new Error('注册目标与本地绑定不匹配')
    return record
  }
  if (record?.schema_version !== 2) throw new Error('项目记忆绑定格式无效')
  // Only registration supplies an exact target. Readers can only use the promoted active connection.
  const selected = target ? [record.active,record.pending].find(matches) : record.active
  if (!selected) throw new Error(target ? '没有匹配的本地注册目标' : '项目没有已生效的星域绑定')
  const { project_id,context_id,workspace_id,port } = selected
  return { project_id,context_id,nebula:{ workspace_id,port } }
}

function bindingFor(indexPath, work, target) {
  const records = path.join(work, '.data-agent')
  const index = readProjectIndex(indexPath)
  const matching = index.projects.filter(entry => typeof entry?.work_directory === 'string' &&
    path.isAbsolute(entry.work_directory) && samePath(path.resolve(entry.work_directory), work))
  if (matching.length !== 1 || !samePath(realDirectory(records), records)) throw new Error('业务目录未登记或登记冲突')
  let localId
  if (index.schema_version === 1) {
    const recorded = matching[0].project_path
    if (typeof recorded !== 'string' || !path.isAbsolute(recorded) || !samePath(path.resolve(recorded), records)) {
      throw new Error('业务目录未登记或登记冲突')
    }
  } else {
    const file = path.join(records, 'project.json')
    if (!fs.lstatSync(file, { throwIfNoEntry:false })?.isFile()) throw new Error('项目身份文件缺失或已重定向')
    const marker = readJson(file)
    localId = matching[0].local_project_id
    if (typeof localId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(localId) ||
        marker?.schema_version !== 1 || marker.local_project_id !== localId || !readable(marker.name) ||
        index.projects.filter(entry=>entry?.local_project_id === localId).length !== 1) throw new Error('项目身份与本机索引不一致')
  }
  const file = path.join(records, 'memory-binding.json')
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new Error('缺少有效的项目记忆绑定')
  const binding = selectedBinding(readJson(file), target)
  if (typeof binding.project_id !== 'string' || !PROJECT.test(binding.project_id) ||
      typeof binding.context_id !== 'string' || !CONTEXT.test(binding.context_id)) throw new Error('项目记忆绑定格式无效')
  const identity = { project_id: binding.project_id, context_id: binding.context_id }
  Object.defineProperty(identity, 'localId', { value:localId })
  if (Object.hasOwn(binding, 'nebula')) {
    const connection = binding.nebula
    if (!connection || typeof connection.workspace_id !== 'string' || !WORKSPACE.test(connection.workspace_id) ||
        WINDOWS_DEVICE.test(connection.workspace_id) || connection.workspace_id === 'default' ||
        !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) {
      throw new Error('data-agent 的记忆星域绑定格式无效')
    }
    Object.defineProperty(identity, 'connection', { value: connection })
  }
  return identity
}

export function validateBindingIndex(platform, index) {
  readProjectIndex(bindingIndex(platform, index))
}

export class ProjectBindings {
  constructor(store) {
    this.store = store
  }

  assertPlatformOwner(id, platform, storage = this.store.workspace(id).storage) {
    const real = realDirectory(platform)
    if (!samePath(real, platform) || (storage !== 'native' && this.store.workspaces().some(space => {
      if (space.workspace_id === id || space.storage === 'native') return false
      const other = this.store.workspace(space.workspace_id).data_agent_root
      return other && samePath(other, real)
    }))) throw new Error('该 data-agent 知识库已归属其他空间或目录已重定向')
  }

  bindingRecords(id) {
    this.store.workspace(id)
    return this.store.configRecords('bindings', id).map(([, row])=>row)
  }

  bindings(id) {
    return this.bindingRecords(id).filter(row=>!row.revoked)
  }

  revoke({ workspace_id, project_id, context_id }) {
    const database = this.store.database
    if (database && !database.db.isTransaction) {
      return database.transaction(()=>this.revoke({workspace_id,project_id,context_id}))
    }
    if (this.store.workspace(workspace_id).storage !== 'native' ||
        !PROJECT.test(project_id ?? '') || !CONTEXT.test(context_id ?? '')) {
      throw new Error('请选择原生工作空间及有效的业务目录绑定')
    }
    const key = project_id+'_'+context_id
    const binding = this.store.configRecord('bindings', key, workspace_id)
    if (!binding || binding.owner !== 'data-agent' ||
        (binding.device_id && binding.device_id !== this.deviceId())) {
      throw new Error('找不到该本机业务目录的绑定')
    }
    if (binding.revoked) return { changed:false }
    // Keep the identity reserved so a subsequent binding cannot inherit its history.
    const {work_directory,owner,device_id} = binding
    this.store.saveConfigRecord('bindings',key,{project_id,context_id,work_directory,owner,device_id,revoked:true},
      {owner:workspace_id,replace:true})
    return { changed:true }
  }

  revoked({workspace_id,project_id,context_id,work_directory}) {
    if (this.store.workspace(workspace_id).storage !== 'native' ||
        !PROJECT.test(project_id ?? '') || !CONTEXT.test(context_id ?? '') ||
        typeof work_directory !== 'string' || !path.isAbsolute(work_directory)) return false
    const row = this.store.configRecord('bindings',project_id+'_'+context_id,workspace_id)
    return Boolean(row?.revoked && (!row.device_id || row.device_id === this.deviceId()) &&
      samePath(row.work_directory, path.resolve(work_directory)))
  }

  bind({ workspace_id, work_directory }, { dataAgent = false, index, target } = {}) {
    const space = this.store.workspace(workspace_id)
    if (space.storage === 'native' && !dataAgent) throw new Error('原生项目绑定由 data-agent 发起')
    if (!space.data_agent_root) throw new Error('此工作空间尚未配置 data-agent 知识库')
    this.assertPlatformOwner(workspace_id, space.data_agent_root)
    const work = realDirectory(work_directory)
    const indexPath = bindingIndex(space.data_agent_root, index)
    const current = bindingFor(indexPath, work, target)
    if ((current.connection || dataAgent) && current.connection?.workspace_id !== workspace_id) {
      throw new Error('data-agent 绑定的工作空间不匹配')
    }
    const bindingKey = current.project_id + '_' + current.context_id
    const registered = { ...current, ...(current.localId && { local_project_id:current.localId }), work_directory: work, ...(dataAgent ? { owner: 'data-agent', data_agent_index:indexPath, data_agent_port:current.connection.port } : {}) }
    const existing = this.bindings(workspace_id).find(item =>
      scopeKey(item) === scopeKey(current) || samePath(item.work_directory, work))
    if (existing) {
      if (scopeKey(existing) === scopeKey(current) && samePath(existing.work_directory, work)) {
        if (existing.local_project_id && existing.local_project_id !== current.localId) throw new Error('目录已绑定其他本机项目身份')
        if (existing.data_agent_index && !samePath(existing.data_agent_index, indexPath) && !(current.localId && legacyIndex(space.data_agent_root, existing))) throw new Error('绑定已登记其他 data-agent 索引')
        if (dataAgent && !isDeepStrictEqual(registered, existing)) this.store.saveConfigRecord('bindings', bindingKey, registered, { owner:workspace_id, replace:true })
        return current
      }
      throw new Error('项目或工作目录已有其他绑定')
    }
    this.store.saveConfigRecord('bindings', bindingKey, registered, { owner:workspace_id })
    return current
  }

  deviceId(create = false) {
    if (create && !fs.existsSync(this.store.deviceFile)) {
      try { writeJson(this.store.deviceFile, { id:randomUUID() }) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    if (!fs.existsSync(this.store.deviceFile)) return undefined
    if (!fs.lstatSync(this.store.deviceFile).isFile()) throw new Error('设备标识文件须为普通文件')
    const { id } = readJson(this.store.deviceFile)
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
      throw new Error('本机设备标识无效')
    }
    return id
  }

  bindingPlatform(space, registration) {
    if (space.storage !== 'native') return space.data_agent_root
    if (!registration.device_id) throw new Error('此绑定设备未登记，请通过 data-agent 核验后登记本机')
    if (registration.device_id !== this.deviceId()) throw new Error('该目录绑定在其他电脑')
    return registration.data_agent_root
  }

  registrationIndex(space, registration) {
    const platform = this.bindingPlatform(space, registration)
    if (legacyIndex(platform, registration)) {
      const candidate = defaultIndex()
      if (fs.existsSync(candidate)) {
        const index = bindingIndex(platform, candidate)
        // The user's v2 index is authoritative even if an old directory was restored without its marker.
        if (readProjectIndex(index).schema_version === 2 ||
            fs.existsSync(path.join(registration.work_directory, '.data-agent', 'project.json'))) return index
      }
    }
    return bindingIndex(platform, registration.data_agent_index)
  }

  bindingStatus(space, registration) {
    if (!registration.device_id) return 'unknown_device'
    if (registration.device_id !== this.deviceId()) return 'other_device'
    try { this.verifyBinding(space, registration); return 'local_valid' }
    catch { return 'local_invalid' }
  }

  registerNative(space, platform, work, project, { reattach_platform, claim_device, indexPath }) {
    const { workspace_id } = space
    this.assertPlatformOwner(workspace_id, platform, 'native')
    const rows = this.bindings(workspace_id)
    const device_id = this.deviceId(true)
    const current = this.store.configRecord('bindings', project.project_id+'_'+project.context_id, workspace_id)
    if (current?.revoked) throw new Error('此上下文绑定已在星域撤销，请分配新编号')
    if (current?.local_project_id && current.local_project_id !== project.localId) throw new Error('目录已绑定其他本机项目身份')
    if (current?.data_agent_index && !samePath(current.data_agent_index, indexPath) &&
        !(project.localId && legacyIndex(platform, current)) &&
        (!reattach_platform || this.bindingStatus(space, current) === 'local_valid')) {
      throw new Error('绑定已登记其他 data-agent 索引，请核对原登记后确认更新')
    }
    if (claim_device && !current) throw new Error('没有可登记到本机的旧目录绑定')
    if (current && current.device_id && current.device_id !== device_id) {
      throw new Error('原绑定属于其他电脑，请通过 data-agent 为本机分配新编号')
    }
    if (current && !samePath(current.work_directory, work)) {
      throw new Error('原编号已登记其他目录，请通过 data-agent 为本机目录分配新编号')
    }
    if (current && !current.device_id && !claim_device) {
      throw new Error('此绑定设备未登记；确认原路径是本机目录后可登记本机')
    }
    const local = rows.filter(item => item.device_id === device_id)
    if (local.some(item => scopeKey(item) !== scopeKey(project) && samePath(item.work_directory, work))) {
      throw new Error('业务目录已绑定其他项目或上下文')
    }
    const previous = local.filter(item => !samePath(item.data_agent_root, platform))
    const changingPlatform = previous.includes(current) ||
      (previous.length > 0 && !local.some(item => samePath(item.data_agent_root, platform)))
    if (changingPlatform) {
      if (!reattach_platform) throw new Error('本机已有其他 data-agent 路径，更新路径须确认')
      if (previous.some(item => this.bindingStatus(space, item) === 'local_valid')) {
        throw new Error('本机旧平台还有有效绑定，请先核对旧平台')
      }
    }
    if (this.store.workspaces().some(other => other.workspace_id !== workspace_id && other.storage === 'native' &&
      this.bindings(other.workspace_id).some(item => item.project_id === project.project_id &&
        item.device_id === device_id && samePath(item.data_agent_root, platform)))) {
      throw new Error('同一 data-agent 项目已归属其他公司空间')
    }
    const record = { ...project, ...(project.localId && { local_project_id:project.localId }), work_directory:work, owner:'data-agent', device_id,
      device_name:os.hostname(), data_agent_root:platform, data_agent_index:indexPath, data_agent_port:project.connection.port }
    if (!isDeepStrictEqual(current, record)) {
      this.store.saveConfigRecord('bindings', project.project_id+'_'+project.context_id, record,
        { owner:workspace_id, replace:Boolean(current) })
    }
    return { workspace_id, ...project }
  }

  registerDataAgent({ data_agent_root, data_agent_index, work_directory, storage, target, reattach_platform = false, claim_device = false }) {
    if (this.store.database && !this.store.database.db.isTransaction) return this.store.database.transaction(()=>
      this.registerDataAgent({ data_agent_root,data_agent_index,work_directory,storage,target,reattach_platform,claim_device }))
    const platform = realDirectory(data_agent_root)
    const work = realDirectory(work_directory)
    const indexPath = bindingIndex(platform, data_agent_index)
    const project = bindingFor(indexPath, work, target)
    const workspace_id = project.connection?.workspace_id
    if (!workspace_id) throw new Error('请先在 data-agent 中配置记忆星域绑定')
    const space = this.store.workspace(workspace_id)
    if (storage === 'native' && space.storage !== 'native') {
      throw new Error('请使用 create --native 创建星云原生工作空间')
    }
    if (space.storage === 'native') {
      return this.registerNative(space, platform, work, project, { reattach_platform, claim_device, indexPath })
    }
    const replacing = space.data_agent_root && !samePath(space.data_agent_root, platform)
    if (replacing) throw new Error('工作空间已有其他 data-agent 路径')
    this.assertPlatformOwner(workspace_id, platform)
    const collision = this.bindings(workspace_id).find(item =>
      (scopeKey(item) === scopeKey(project)) !== samePath(item.work_directory, work))
    if (collision) throw new Error('项目或工作目录已有其他绑定')
    if (!space.data_agent_root) this.store.attach({ workspace_id, data_agent_root:platform, data_agent_index:indexPath })
    return { workspace_id, ...this.bind({ workspace_id, work_directory:work }, { dataAgent:true, index:indexPath, target }) }
  }

  verifyBinding(space, registration) {
    const platform = this.bindingPlatform(space, registration)
    if (!platform) throw new Error('此设备尚未配置 data-agent 路径')
    this.assertPlatformOwner(space.workspace_id, platform, space.storage)
    const indexPath = this.registrationIndex(space, registration)
    const actual = bindingFor(indexPath, registration.work_directory)
    if (registration.local_project_id && registration.local_project_id !== actual.localId) throw new Error('目录已绑定其他本机项目身份')
    if (legacyIndex(platform, registration) && !samePath(indexPath, path.join(platform, 'project-index.json')) && !actual.localId) {
      throw new Error('迁移后的本机索引缺少可核验的项目身份')
    }
    if (scopeKey(actual) !== scopeKey(registration)) throw new Error('项目绑定已变化，须核对归属')
    if (registration.data_agent_port && actual.connection?.port !== registration.data_agent_port) throw new Error('data-agent 绑定端口已变化或撤回')
    if ((registration.owner === 'data-agent' || actual.connection) &&
        actual.connection?.workspace_id !== space.workspace_id) {
      throw new Error('data-agent 绑定已变更或撤回')
    }
    return actual
  }
}
