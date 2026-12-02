import fs from 'node:fs'
import os from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { captureDelivery } from './capture-receipts.mjs'
import { MemoryDatabase, memoryDatabaseFile } from './memory-database.mjs'
import { memoryDataRoot, personalProfileDirectory } from './storage-paths.mjs'
import { legacyProfileRevision, mergeBusinessProfiles, profileId, profileRevision, profileSourceSnapshot, priorProfileSelections, ProfileSelections } from './profile-selections.mjs'
import { SourceArchive, deliverySourceId } from './source-archive.mjs'
import { PromotionRecommendations } from './promotion-recommendations.mjs'
import { ProfileRecommendations } from './profile-recommendations.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { NativeMemory } from './native-memory.mjs'
import { MemoryManagement } from './memory-management.mjs'
import { OrdinaryDiagram } from './ordinary-diagram.mjs'
import { buildLexicalIndex } from './project-lexical.mjs'
import { effectiveValidity, normalizeValidity, personalReference, projectRecallIntent, recallProject, recallTier, recallExcerpt, searchLexical } from './project-recall.mjs'
import { MemoryRelations, latestSourceAnchors } from './memory-relations.mjs'
import { SearchHistory, businessSearchSnapshot } from './search-history.mjs'
import { taskRegistrationTime } from './homepage-summary.mjs'
import { describeRecallRun, readRecallSettings } from './recall-settings.mjs'
import { querySummary, understandQuery, weakQueryVariants } from './retrieval-query.mjs'
import { classifications, openShared, selected, sharedPages } from './memory-scopes.mjs'

const WORKSPACE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const PROJECT = /^P[0-9]+$/
const CONTEXT = /^C[0-9]+$/
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
const readable = value => typeof value === 'string' && Boolean(value.trim())
const strings = value => Array.isArray(value) && value.every(readable)
const readDirectory = (dir, options) => {
  try { return fs.readdirSync(dir, options) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const realDirectory = location => {
  if (!readable(location) || !path.isAbsolute(location)) throw new Error('目录须使用绝对路径')
  const resolved = fs.realpathSync(location)
  if (!fs.statSync(resolved).isDirectory()) throw new Error('目标不是目录')
  return resolved
}
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value
const samePath = (a, b) => pathKey(a) === pathKey(b)
const localRef = value => readable(value) && !/^[a-z]:|^[/\\]/i.test(value) &&
  !value.split(/[/\\]/).includes('..')
const scopeKey = ({ project_id, context_id }) => project_id + ':' + context_id
const includePersonal = (input, native) => input.include_personal == null ? native === true : selected(input.include_personal)
const sha256 = text => createHash('sha256').update(text).digest('hex')
const revision = Symbol('confirmed revision')
function nativePageRevision({ task_id: _task, superseded_by: _superseded, ...page }) {
  return sha256(JSON.stringify(page))
}

function describeConflicts(pages, concepts) {
  const groups = new Map([...concepts].map(key => [key, []]))
  for (const page of pages) groups.get(page.concept_key)?.push(page)
  return [...groups].flatMap(([concept_key, variants]) => {
    const distinct = new Set(variants.map(page => JSON.stringify([page.scope, page.definition])))
    return distinct.size <= 1 ? [] : [{ concept_key, variants: variants.map(({ path, title, level, versions, scope }) =>
      ({ path, title, level, versions, scope })) }]
  })
}

function projectProfile(pages, { limit = 3, longTermOnly = false } = {}) {
  pages = pages.filter(page => !page.superseded_by)
  const candidates = pages.filter(page => page.project_profile && !page.versions.length)
  const conflictPages = longTermOnly ? pages.filter(page => !page.versions.length) : pages
  const conflicts = describeConflicts(conflictPages, new Set(candidates.map(page => page.concept_key)))
  const seen = new Set(conflicts.map(item => item.concept_key))
  const items = candidates.sort((a, b) => a.concept_key.localeCompare(b.concept_key) || a.path.localeCompare(b.path))
    .filter(page => {
      if (seen.has(page.concept_key)) return false
      seen.add(page.concept_key)
      return true
    }).slice(0, limit)
  return { items, conflicts }
}

function writeJson(file, value, replace = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  try {
    if (replace) fs.renameSync(temporary, file)
    else fs.linkSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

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

function markdownPage(text, relative, projectId) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end < 0) throw new Error('记忆页缺少属性：' + relative)
  const attrs = Object.create(null)
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue
    const match = /^([a-z_]+):\s*(.*)$/i.exec(line)
    if (!match || Object.hasOwn(attrs, match[1])) throw new Error('记忆页属性有误：' + relative)
    const [, key, value] = match
    attrs[key] = /^[\["]/.test(value) || value === 'true' || value === 'false' ? JSON.parse(value) : value
  }
  if (attrs.status !== 'confirmed') return null
  const { concept_key, scope, confirmed_at, confirmation_ref, context_ids,
    source_ids = [], evidence_refs = [], aliases = [], versions = [], project_profile = false } = attrs
  const start = lines.indexOf('## 口径', end + 1)
  const finish = lines.findIndex((line, i) => i > start && /^## /.test(line))
  const definition = start < 0 ? '' : lines.slice(start + 1, finish < 0 ? undefined : finish).join('\n').trim()
  if (attrs.type !== 'project_memory' || attrs.project_id !== projectId || !strings(context_ids) ||
      !context_ids.length || !context_ids.every(id => CONTEXT.test(id)) ||
      ![concept_key, scope, definition].every(readable) || !/^\d{4}-\d{2}-\d{2}$/.test(confirmed_at) ||
      !localRef(confirmation_ref) || !strings(source_ids) || !strings(evidence_refs) ||
      (!source_ids.length && !evidence_refs.length) || !evidence_refs.every(localRef) ||
      !strings(aliases) || !strings(versions) || typeof project_profile !== 'boolean') {
    throw new Error('已确认记忆的范围或证据属性无效：' + relative)
  }
  const title = lines.slice(end + 1).find(line => line.startsWith('# '))?.slice(2) ?? concept_key
  const page = { path: relative, title, concept_key, scope, confirmed_at, confirmation_ref, context_ids,
    source_ids, evidence_refs, aliases, versions, project_profile, definition }
  Object.defineProperty(page, revision, { value: sha256(text) })
  return page
}

class ProjectCatalog {
  constructor() {
    this.cache = new Map()
  }

  load(platform, projectId) {
    const project = path.join(platform, 'knowledge', 'memory', projectId)
    const entries = readDirectory(project, { withFileTypes: true })
    if (!entries.length) {
      this.cache.delete(project)
      return []
    }
    if (!samePath(realDirectory(project), project)) throw new Error('项目记忆目录不能重定向')
    const files = entries.filter(file => file.isFile() && /\.md$/i.test(file.name) &&
      !['index.md', 'inbox.md', 'readme.md'].includes(file.name.toLowerCase()))
      .map(file => file.name).sort()
    const previous = this.cache.get(project) ?? new Map()
    const next = new Map()
    for (const name of files) {
      const file = path.join(project, name)
      const stat = fs.lstatSync(file, { bigint: true })
      if (!stat.isFile()) throw new Error('项目记忆页不可重定向')
      const fingerprint = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      const cached = previous.get(name)
      if (cached?.fingerprint === fingerprint) {
        next.set(name, cached)
        continue
      }
      const relative = 'knowledge/memory/' + projectId + '/' + name
      next.set(name, { fingerprint, page: markdownPage(fs.readFileSync(file, 'utf8'), relative, projectId) })
    }
    const unchanged = next.size === previous.size && [...next].every(([name, entry]) => previous.get(name) === entry)
    if (!unchanged) this.cache.set(project, next)
    return [...next.values()].map(entry => entry.page).filter(Boolean)
  }
}

class ProjectAnnotations {
  constructor(root, database) {
    this.root = root
    this.database = database
    this.cache = new Map()
  }

  directory({ workspace_id, project_id, context_id = '' }) {
    return path.join(this.root, 'metadata', workspace_id, project_id + '_' + context_id)
  }

  apply(scope, pages) {
    const dir = this.directory(scope)
    const prefix = scope.project_id + '_' + (scope.context_id ?? '') + '/'
    const persisted = this.database?.records('context_annotations',scope.workspace_id)
      .filter(([name])=>name.startsWith(prefix))
      .map(([name, data])=>[name.slice(prefix.length)+'.json',data])
    const files = persisted?.map(([name])=>({ name, isFile:()=>true })) ?? readDirectory(dir, { withFileTypes:true })
    if (!files.length) {
      this.cache.delete(dir)
      return pages
    }
    const previous = this.cache.get(dir) ?? new Map()
    const stored = new Map(persisted)
    const next = new Map()
    const entries = new Map()
    for (const file of files.filter(entry => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name))) {
      const full = path.join(dir, file.name)
      const data = stored.get(file.name)
      const stat = data ? null : fs.lstatSync(full, { bigint:true })
      if (stat && !stat.isFile()) throw new Error('记忆标记不能重定向')
      const fingerprint = data ? sha256(JSON.stringify(data)) : [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      const cached = previous.get(file.name)
      const record = cached?.fingerprint === fingerprint ? cached : { fingerprint, data:data ?? readJson(full) }
      next.set(file.name, record)
      if (sha256(record.data.path) + '.json' !== file.name) throw new Error('记忆标记路径不匹配')
      entries.set(record.data.path, record)
    }
    this.cache.set(dir, next)
    return pages.map(page => {
      const record = entries.get(page.path)
      if (!record || record.data.revision !== page[revision]) return page
      if (record.base !== page) {
        const { aliases, versions, project_profile, selected_revision, validity, confirmation_ref, profile_changed_at } = record.data
        const enabled = project_profile && (selected_revision ?? record.data.revision) === page[revision]
        record.base = page
        record.page = { ...page, aliases:aliases ?? page.aliases, versions:versions ?? page.versions, project_profile:enabled, ...(validity ? { validity } : {}),
          ...(enabled && confirmation_ref ? { profile_selection:{ confirmation_ref, changed_at:profile_changed_at } } : {}) }
        Object.defineProperty(record.page, revision, { value: page[revision] })
      }
      return record.page
    })
  }

  write(scope, name, record) {
    if (this.database) return this.database.writeRecord('context_annotations',scope.workspace_id,
      scope.project_id+'_'+(scope.context_id ?? '')+'/'+name.slice(0,-5),record)
    return writeJson(path.join(this.directory(scope),name),record,true)
  }

  set(scope, page, input) {
    const aliases = input.aliases ?? page.aliases
    const versions = input.versions ?? page.versions
    const directory = this.directory(scope)
    const name = sha256(page.path) + '.json'
    const persisted = this.cache.get(directory)?.get(name)?.data
    const previous = persisted ?? (page.project_profile ? {project_profile:true,revision:page[revision],
      selected_snapshot:profileSourceSnapshot({...page,source:{revision:page[revision]}})} : undefined)
    const project_profile = input.project_profile ?? previous?.project_profile ?? page.project_profile
    if (!strings(aliases) || !strings(versions) || typeof project_profile !== 'boolean') throw new Error('记忆标记无效')
    const evidence = input.confirmation_ref
      ? { confirmation_ref:input.confirmation_ref, profile_changed_at:new Date().toISOString() }
      : previous?.project_profile === project_profile
        ? { confirmation_ref:previous.confirmation_ref, profile_changed_at:previous.profile_changed_at } : {}
    const validity = input.validity === undefined
      ? (previous?.revision === page[revision] ? previous?.validity : undefined)
      : normalizeValidity(input.validity)
    const selected_revision = input.project_profile === true ? page[revision]
      : previous?.selected_revision ?? (previous?.project_profile ? previous.revision : undefined)
    const selected_snapshot = input.project_profile === true
      ? profileSourceSnapshot({...page,versions,validity,source:{revision:selected_revision}},
        evidence.profile_changed_at ?? new Date().toISOString())
      : previous?.selected_snapshot
    this.write(scope,name,{ path:page.path,revision:page[revision],aliases,versions,project_profile,validity,
      selected_revision,selected_snapshot,...evidence,
      profile_history:input.project_profile !== undefined && previous && (previous.project_profile || previous.selected_snapshot)
        ? priorProfileSelections(previous) : previous?.profile_history })
    return { path:page.path, aliases, versions, project_profile, validity }
  }
}

export const matchesUpdate = (after, value) => !after || Date.parse(value ?? '') >= Date.parse(after)

export const profileQueryLayers = {
  personal:['personal'], workspace:['personal','workspace'], project:['personal','workspace','project']
}

export class ProjectMemory {
  constructor(root = memoryDataRoot(), { deviceFile = process.env.NEBULA_DEVICE_FILE ||
    path.join(os.homedir(), '.nebula-memory-device.json') } = {}) {
    this.root = path.resolve(root)
    this.deviceFile = path.resolve(deviceFile)
    this.database = fs.existsSync(memoryDatabaseFile(this.root)) ? MemoryDatabase.open(this.root) : undefined
    if (this.database?.relationMaintenance) {
      this.database.relationMaintenance.aiBindingAllowed = (workspaceId,binding)=>
        this.bindingStatus(this.workspace(workspaceId),binding)==='local_valid'
    }
    this.catalog = new ProjectCatalog()
    this.native = new NativeMemory(this.root, writeJson, this.database)
    this.sourceArchive = new SourceArchive(this.root, this.database?.db)
    this.relations = new MemoryRelations(this.root, this.database)
    this.searchHistory = new SearchHistory(this.root, this.database)
    this.relationSources = new Map()
    this.management = new MemoryManagement(this, writeJson)
    this.ordinaryDiagram = new OrdinaryDiagram(this.root)
    this.indexes = new Map()
    this.annotations = new ProjectAnnotations(this.root,this.database)
    this.profileSelections = new ProfileSelections(this.root, writeJson, this.database)
    if (this.database) {
      this.profileRecommendations = new ProfileRecommendations(this)
      this.promotionRecommendations = new PromotionRecommendations(this)
    }
  }

  configRecord(kind, key, owner='') {
    if (this.database) return this.database.readRecord(kind, owner, key)
    const file = path.join(this.root, kind, owner, key+'.json')
    return fs.existsSync(file) ? readJson(file) : undefined
  }

  saveConfigRecord(kind, key, value, { owner='', replace=false } = {}) {
    if (this.database) return this.database.writeRecord(kind, owner, key, value, replace)
    return writeJson(path.join(this.root, kind, owner, key+'.json'), value, replace)
  }

  configRecords(kind, owner='') {
    if (this.database) return this.database.records(kind, owner)
    return readDirectory(path.join(this.root, kind, owner)).filter(file=>file.endsWith('.json')).sort()
      .map(file=>[file.slice(0,-5), this.configRecord(kind, file.slice(0,-5), owner)])
  }

  workspace(id) {
    if (typeof id !== 'string' || !WORKSPACE.test(id) || WINDOWS_DEVICE.test(id)) throw new Error('工作空间 ID 无效')
    if (id === 'default') return { workspace_id: id, name: '默认空间' }
    const data = this.configRecord('workspaces', id)
    if (!data) throw new Error('工作空间未登记：' + id)
    if (data.schema_version !== 1 || data.workspace_id !== id || !readable(data.name)) throw new Error('工作空间配置无效')
    if (this.database) return data
    const attachment = this.configRecord('attachments', id)
    if (attachment) {
      if (data.data_agent_root) throw new Error('工作空间有重复的知识库配置')
      data.data_agent_root = attachment.data_agent_root
    }
    const label = this.configRecord('names', id)
    if (label) {
      const { name } = label
      if (!readable(name)) throw new Error('工作空间名称无效')
      data.name = name
    }
    return data
  }

  workspaces() {
    return ['default', ...this.configRecords('workspaces').map(([id])=>id)]
      .map(id => {
        const { workspace_id, name, storage } = this.workspace(id)
        return { workspace_id, name, ...(storage ? { storage } : {}) }
      })
  }

  createWorkspace({ workspace_id, name, data_agent_root, storage }) {
    if (storage !== undefined && storage !== 'native') throw new Error('不支持的业务记忆存储模式')
    if (typeof workspace_id !== 'string' || !WORKSPACE.test(workspace_id) ||
        WINDOWS_DEVICE.test(workspace_id) || workspace_id === 'default') throw new Error('工作空间 ID 无效或已保留')
    if (!readable(name) || name.trim().length > 80) throw new Error('工作空间名称须为 1 至 80 字')
    const platform = data_agent_root ? realDirectory(data_agent_root) : undefined
    if (platform) {
      readProjectIndex(bindingIndex(platform))
      this.assertPlatformOwner(workspace_id, platform, storage ?? 'legacy')
    }
    const config = { schema_version: 1, workspace_id, name: name.trim(), data_agent_root: platform, storage }
    if (this.database) {
      this.database.transaction(()=>{
        this.database.registerWorkspace(workspace_id)
        this.saveConfigRecord('workspaces', workspace_id, config)
      })
    } else this.saveConfigRecord('workspaces', workspace_id, config)
    return { workspace_id, name: config.name }
  }

  rename({ workspace_id, name }) {
    this.workspace(workspace_id)
    if (workspace_id === 'default') throw new Error('默认兼容空间使用固定名称')
    if (!readable(name) || name.trim().length > 80) throw new Error('工作空间名称须为 1 至 80 字')
    this.saveConfigRecord('names', workspace_id, { name:name.trim() }, { replace:true })
    return { workspace_id, name: name.trim() }
  }

  attach({ workspace_id, data_agent_root, data_agent_index }) {
    const space = this.workspace(workspace_id)
    if (workspace_id === 'default') throw new Error('请先创建一个命名工作空间')
    const platform = realDirectory(data_agent_root)
    if (space.data_agent_root) {
      if (samePath(space.data_agent_root, platform)) return { workspace_id, name: space.name }
      throw new Error('工作空间已经绑定其他知识库')
    }
    readProjectIndex(bindingIndex(platform, data_agent_index))
    this.assertPlatformOwner(workspace_id, platform)
    this.saveConfigRecord('attachments', workspace_id, { data_agent_root:platform })
    return { workspace_id, name: space.name }
  }

  assertPlatformOwner(id, platform, storage = this.workspace(id).storage) {
    const real = realDirectory(platform)
    if (!samePath(real, platform) || (storage !== 'native' && this.workspaces().some(space => {
      if (space.workspace_id === id || space.storage === 'native') return false
      const other = this.workspace(space.workspace_id).data_agent_root
      return other && samePath(other, real)
    }))) throw new Error('该 data-agent 知识库已归属其他空间或目录已重定向')
  }

  bindings(id) {
    this.workspace(id)
    return this.configRecords('bindings', id).map(([, row])=>row)
  }

  bind({ workspace_id, work_directory }, { dataAgent = false, index, target } = {}) {
    const space = this.workspace(workspace_id)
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
        if (dataAgent && !isDeepStrictEqual(registered, existing)) this.saveConfigRecord('bindings', bindingKey, registered, { owner:workspace_id, replace:true })
        return current
      }
      throw new Error('项目或工作目录已有其他绑定')
    }
    this.saveConfigRecord('bindings', bindingKey, registered, { owner:workspace_id })
    return current
  }

  deviceId(create = false) {
    if (create && !fs.existsSync(this.deviceFile)) {
      try { writeJson(this.deviceFile, { id:randomUUID() }) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    if (!fs.existsSync(this.deviceFile)) return undefined
    if (!fs.lstatSync(this.deviceFile).isFile()) throw new Error('设备标识文件须为普通文件')
    const { id } = readJson(this.deviceFile)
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
    const current = rows.find(item => scopeKey(item) === scopeKey(project))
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
    if (this.workspaces().some(other => other.workspace_id !== workspace_id && other.storage === 'native' &&
      this.bindings(other.workspace_id).some(item => item.project_id === project.project_id &&
        item.device_id === device_id && samePath(item.data_agent_root, platform)))) {
      throw new Error('同一 data-agent 项目已归属其他公司空间')
    }
    const record = { ...project, ...(project.localId && { local_project_id:project.localId }), work_directory:work, owner:'data-agent', device_id,
      device_name:os.hostname(), data_agent_root:platform, data_agent_index:indexPath, data_agent_port:project.connection.port }
    if (!isDeepStrictEqual(current, record)) {
      this.saveConfigRecord('bindings', project.project_id+'_'+project.context_id, record,
        { owner:workspace_id, replace:Boolean(current) })
    }
    return { workspace_id, ...project }
  }

  registerDataAgent({ data_agent_root, data_agent_index, work_directory, storage, target, reattach_platform = false, claim_device = false }) {
    if (this.database && !this.database.db.isTransaction) return this.database.transaction(()=>
      this.registerDataAgent({ data_agent_root,data_agent_index,work_directory,storage,target,reattach_platform,claim_device }))
    const platform = realDirectory(data_agent_root)
    const work = realDirectory(work_directory)
    const indexPath = bindingIndex(platform, data_agent_index)
    const project = bindingFor(indexPath, work, target)
    const workspace_id = project.connection?.workspace_id
    if (!workspace_id) throw new Error('请先在 data-agent 中配置记忆星域绑定')
    const space = this.workspace(workspace_id)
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
    if (!space.data_agent_root) this.attach({ workspace_id, data_agent_root:platform, data_agent_index:indexPath })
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

  projects(id) {
    const space = this.workspace(id)
    const native = space.storage === 'native' ? this.native.metadata(id) : null
    const { projects, links } = native
      ? { projects: new Map(Object.entries(native.types)), links: native.links }
      : classifications(space.data_agent_root, id)
    return this.bindings(id).map(item => {
      const { project_id, context_id, work_directory } = item
      let connection
      if (native) {
        const status = this.bindingStatus(space, item)
        connection = { local_valid:'data-agent', local_invalid:'needs_review' }[status] ?? status
      } else {
        try { this.verifyBinding(space, item); connection = item.owner === 'data-agent' ? 'data-agent' : 'legacy' }
        catch { connection = 'needs_review' }
      }
      const related_project_ids = links.flatMap(link =>
        link.product_id === project_id ? [link.scene_id] : link.scene_id === project_id ? [link.product_id] : [])
      const directory_name = path.basename(work_directory)
      const name = native?.projects?.[project_id]?.name ?? directory_name
      return { project_id, context_id, name, directory_name, connection,
        project_type: projects.get(project_id) ?? 'unclassified', related_project_ids }
    })
  }

  resolve({ workspace_id, project_id, context_id, work_directory }, { projectWide = false } = {}) {
    const space = this.workspace(workspace_id)
    let bindings = this.bindings(workspace_id)
    if (work_directory) {
      const work = realDirectory(work_directory)
      const device = space.storage === 'native' ? this.deviceId() : undefined
      bindings = bindings.filter(item => samePath(item.work_directory, work) &&
        (space.storage !== 'native' || item.device_id && item.device_id === device))
    } else if (!PROJECT.test(project_id ?? '') || !CONTEXT.test(context_id ?? '')) {
      throw new Error('须提供已绑定的业务目录，或同时指定项目和上下文')
    }
    const matching = bindings.filter(item =>
      (!project_id || item.project_id === project_id) && (!context_id || item.context_id === context_id))
    if (matching.length !== 1) throw new Error('工作空间内缺少唯一的项目绑定')
    const picked = matching[0]
    const actual = this.verifyBinding(space, picked)
    const platform = this.bindingPlatform(space, picked)
    const scope = { workspace_id, ...actual }
    const native = space.storage === 'native'
    const pages = native ? this.native.projectPages(scope, { projectWide }) : this.catalog.load(platform, actual.project_id)
      .filter(page => page.context_ids.includes(actual.context_id))
    if (native) for (const page of pages) Object.defineProperty(page, revision, { value:nativePageRevision(page) })
    const annotated = this.annotations.apply(scope, pages)
    const profilePages = native && projectWide
      ? annotated.filter(page => page.context_ids.includes(scope.context_id)) : annotated
    return { scope, pages:annotated, profilePages, platform, native,
      work_directory:picked.work_directory, directory_name:path.basename(picked.work_directory) }
  }

  personalKnowledge(ids) {
    return this.sourceArchive.entries().filter(entry => entry.level === 'personal_knowledge' && (!ids || ids.has(entry.id))).map(entry => {
      const document = this.sourceArchive.document(entry.id)
      return { ...entry, path:entry.id, concept_key:entry.source_id, aliases:[], versions:[],
        source_ids:entry.reference_ids, scope:'个人知识', definition:this.database || document.primary_name ||
          document.source_kind === 'chat_summary' ? document.text : '',
        file_names:document.files.map(file => path.posix.basename(file.name.replaceAll('\\', '/'))) }
    })
  }

  layered(input, resolved) {
    const { scope, pages, platform } = resolved
    const personal = includePersonal(input, resolved.native)
    const archives = resolved.native && personal ? this.personalKnowledge() : []
    if (!selected(input.layered)) return {
      pages:resolved.native && personal ? [...pages, ...this.native.personalPages(), ...archives] : pages, review:[]
    }
    const bindings = this.bindings(scope.workspace_id)
    const space = this.workspace(scope.workspace_id)
    const valid = []
    for (const registration of bindings) {
      try { valid.push(this.verifyBinding(space, registration)) } catch { /* 已撤回的绑定跳过 */ }
    }
    if (resolved.native) {
      const shared = this.native.sharedPages(scope, personal, valid)
      return { pages: [...pages, ...shared.pages, ...archives], review: shared.review }
    }
    const { links } = classifications(platform, scope.workspace_id)
    const registeredProjects = new Map()
    for (const item of valid) {
      if (!registeredProjects.has(item.project_id)) registeredProjects.set(item.project_id, new Set())
      registeredProjects.get(item.project_id).add(item.context_id)
    }
    const scenePages = []
    for (const link of links.filter(item => item.product_id === scope.project_id)) {
      const exposed = new Map(link.exposures.filter(item => item.product_context_id === scope.context_id)
        .map(item => ['knowledge/' + item.path, item]))
      if (!exposed.size) continue
      const contexts = new Set(valid.filter(item => item.project_id === link.scene_id).map(item => item.context_id))
      if (!contexts.size) continue
      for (const page of this.catalog.load(platform, link.scene_id)) {
        const entry = exposed.get(page.path)
        if (entry?.revision === page[revision] && Array.isArray(entry.scene_context_ids) &&
            page.context_ids.some(id => contexts.has(id) && entry.scene_context_ids.includes(id))) {
          scenePages.push({ ...page, level: 'linked_scene', origin_project_id: link.scene_id })
        }
      }
    }
    const shared = sharedPages(platform, this.root, scope, selected(input.include_personal), registeredProjects)
    return { pages: [...pages.map(page => ({ ...page, level: 'project', origin_project_id: scope.project_id })),
      ...scenePages, ...shared.pages], review: shared.review }
  }

  workflow(action, input, beforeSave) {
    const { scope, native } = this.resolve(input)
    if (!native) throw new Error('请连接使用星云原生存储的工作空间')
    const projects = this.projects(scope.workspace_id).filter(project => project.connection === 'data-agent')
    const run = () => this.native.run(action, scope, input, projects, beforeSave)
    if (action === 'capture' && input.receipt_version !== undefined) {
      return captureDelivery(this, scope, input, run)
    }
    return run()
  }

  searchActivityFile(workspace_id) {
    return path.join(this.root, 'workspace-search-activity', workspace_id + '.json')
  }

  recordSpaceSearch(workspace_id) {
    // 单独记录界面活动时间，词法索引和正式记忆原文无需写入。
    const last_search_at = new Date().toISOString()
    try { this.saveConfigRecord('workspace-search-activity', workspace_id, { last_search_at }, { replace:true }) }
    catch (error) { process.stderr.write('星图最近检索时间写入失败：' + (error.code ?? error.message) + '\n') }
  }

  saveProjectSearch(input, result, resolved, client, operation) {
    const { scope, directory_name } = resolved
    const mode = result.recall ? 'hybrid' : 'lexical'
    const intent = mode === 'hybrid' ? projectRecallIntent(input) : { version:input.version?.trim() }
    const workspace = this.workspace(scope.workspace_id)
    let project
    if (scope.project_id) {
      try { project = this.projects(scope.workspace_id).find(item => item.project_id === scope.project_id)?.name }
      catch { project = scope.project_id }
    }
    const profile_access = result.profile_access ?? this.profileAccess(scope,result.hits)
    this.searchHistory.record({
      profile_access, profiles:this.captureApplicableProfiles(profile_access),
      client, operation, query:input.query, analysis:result.query_analysis, recall_run:result.recall_run, ...businessSearchSnapshot(result, scope),
      task_id:operation === 'search' ? input.task_id : undefined,
      scope:{ ...scope, workspace:workspace.name, project, directory:directory_name,
        kind:scope.context_id ? 'directory' : scope.project_id ? 'project' : 'workspace' },
      options:{ mode, version:intent.version || undefined, recent:intent.recent || undefined, as_of:intent.as_of,
        updated_after:input.updated_after || undefined,
        top_k:Math.max(1, Math.min(30, Math.trunc(Number(input.top_k) || 5))),
        layered:selected(input.layered), include_personal:includePersonal(input, resolved.native),
        compare_directories:operation === 'overview-search' && selected(input.compare_directories) }
    })
  }

  search(input, client = 'api') {
    const resolved = this.resolve(input, { projectWide:true })
    if (input.task_id !== undefined &&
        (client !== 'data-agent' || taskRegistrationTime(resolved.work_directory, input.task_id) === null)) {
      throw new Error('任务尚未在当前业务目录登记，或检索来源无效')
    }
    const result = this.searchPages(input, resolved, this.layered(input, resolved))
    this.recordSpaceSearch(resolved.scope.workspace_id)
    this.saveProjectSearch(input, result, resolved, client, 'search')
    return result
  }

  importProjectKnowledge(input) {
    const { workspace_id, project_id } = input
    if (this.workspace(workspace_id).storage !== 'native' || !PROJECT.test(project_id ?? '')) {
      throw new Error('请选择已登记的原生工作空间和项目')
    }
    const scope = { workspace_id, project_id, context_id:null }
    return this.native.importProject(scope, input,
      taskId => this.sourceArchive.saveKnowledgeOriginal(scope, taskId, input.original))
  }

  workspaceCandidateScope({ workspace_id, project_id, context_id }) {
    if (project_id || context_id || this.workspace(workspace_id).storage !== 'native') {
      throw new Error('请选择原生工作空间，空间候选无需指定项目上下文')
    }
    return { workspace_id, project_id:null, context_id:null }
  }

  importWorkspaceCandidate(input) {
    const scope = this.workspaceCandidateScope(input)
    return this.native.importWorkspaceCandidate(scope, input,
      taskId => this.sourceArchive.saveKnowledgeOriginal(scope, taskId, input.original))
  }

  workspaceCandidates(input) {
    const scope = this.workspaceCandidateScope(input)
    return this.native.run('candidates', scope, input, [])
  }

  memoryReviewQueue({ workspace_id,project_id,kind,status='pending' }) {
    if (!['pending','review_failed','confirmed','rejected','superseded'].includes(status)) throw new Error('审核状态无效')
    if (project_id && !workspace_id) throw new Error('按项目筛选时请选择空间')
    const workspaces = workspace_id ? [this.workspace(workspace_id)] :
      this.workspaces().filter(workspace => workspace.storage === 'native')
    const items = workspaces.flatMap(workspace => [
      ...(['profile','promotion'].includes(kind) ? [] : this.memoryReviewItems(workspace,project_id,status)),
      ...(!kind || kind==='promotion' ? this.promotionRecommendations?.reviews(workspace,project_id,status) ?? [] : []),
      ...(this.profileRecommendations?.reviews(workspace,project_id,status) ?? [])
    ])
    if (!workspace_id && this.profileRecommendations) items.push(...this.profileRecommendations.reviews(null,null,status))
    const stamp = item => item.conflict_resolved_at ?? item.review_decided_at ?? item.superseded_at ?? item.confirmed_at ?? item.created_at ?? ''
    items.sort((a,b)=>stamp(b).localeCompare(stamp(a)) || a.id.localeCompare(b.id))
    return {items}
  }

  memoryReviewItems({workspace_id,name,storage},project_id,status) {
    if (storage !== 'native') throw new Error('请选择原生工作空间')
    const state = this.native.load(workspace_id)
    const contexts = this.projects(workspace_id).filter(item=>item.connection==='data-agent')
    if (project_id && !Object.hasOwn(state.projects ?? {},project_id) && !contexts.some(item=>item.project_id===project_id)) {
      throw new Error('请选择空间内已登记的项目')
    }
    const inProject = item => !project_id || item.project_id === project_id ||
      item.level === 'company' && (item.target_scope === 'all_projects' ||
        item.target_scope === 'all_products' && state.types?.[project_id] === 'product' || item.targets?.includes(project_id))
    const disposition = item => item.superseded_by ? 'superseded' : item.status
    const candidates = status === 'pending' ? [
      ...this.workspaceCandidates({workspace_id}).items,
      ...contexts.filter(item=>!project_id || item.project_id===project_id)
        .flatMap(({project_id,context_id})=>this.native.run('candidates',{workspace_id,project_id,context_id},{},contexts).items)
    ] : state.items
    const sourceItems = new Map(state.items.map(item=>[item.id,item]))
    return candidates.filter(item=>item.submission_source!=='inspection_promotion' && ['project','company'].includes(item.level) && disposition(item)===status && inProject(item))
      .map(item=>({
        ...item, workspace_id, workspace_name:name, review_state:status,
        project_name:state.projects?.[item.project_id]?.name,
        ...(item.level === 'company' ? {
          target_project_names:(item.targets ?? []).map(id=>state.projects?.[id]?.name ?? id),
          source_memories:(item.sources ?? []).flatMap(id=>{
            const source=sourceItems.get(id)
            return source ? [{id:'business:' + JSON.stringify([workspace_id,'native/' + id]),title:source.title}] : []
          })
        } : {}),
        directory_name:contexts.find(context=>context.project_id===item.project_id && context.context_id===item.context_id)?.directory_name
      }))
  }

  memoryReviewDecision({workspace_id,id,decision,evidence_ref}) {
    this.workspaceCandidateScope({workspace_id})
    const item = this.native.load(workspace_id).items.find(row=>row.id===id && row.level==='company')
    if (!item) throw new Error('找不到当前空间的空间候选')
    const input = {workspace_id,id,decision,evidence_ref}
    if (item.submission_source === 'workspace_import') {
      const {scope} = this.workspaceCandidateArchive(input)
      return this.native.run('review-from-panel',scope,input,[])
    }
    return this.workflow('review-from-panel',{...input,project_id:item.project_id,context_id:item.context_id})
  }

  memoryReviewArchive({ workspace_id,id }) {
    if (this.workspace(workspace_id).storage !== 'native') throw new Error('请选择原生工作空间')
    const item = this.native.load(workspace_id).items.find(row=>row.id===id && ['project','company'].includes(row.level))
    if (!item) throw new Error('找不到当前空间的审核记录')
    if (item.submission_source === 'workspace_import') {
      const { archive_id } = this.workspaceCandidateArchive({workspace_id,id})
      return { archive_id,files:this.sourceArchive.manifest(archive_id).files }
    }
    const scope = {workspace_id,project_id:item.project_id,context_id:item.context_id}
    if (item.status === 'pending' && scope.context_id) this.resolve(scope)
    if (!item.task_id || item.reference_original === false) return {files:[]}
    const archived = this.sourceArchive.deliveryDocument(scope,item.task_id,item.delivery_kind)
    return { ...archived,files:archived.files ?? [] }
  }

  workspaceCandidateArchive(input) {
    const scope = this.workspaceCandidateScope(input)
    const row = this.native.pending(this.native.load(scope.workspace_id), scope, input, false)
    if (row.submission_source !== 'workspace_import') throw new Error('找不到空间候选原件')
    const { archive_id } = this.sourceArchive.deliveryDocument(scope, row.task_id, row.delivery_kind)
    if (!archive_id) throw new Error('空间候选原件缺失')
    const file = this.sourceArchive.file(archive_id, '0')
    if (file.sha256 !== row.source_sha256 || createHash('sha256').update(fs.readFileSync(file.path)).digest('hex') !== file.sha256) {
      throw new Error('空间候选原件校验失败')
    }
    return { scope, archive_id }
  }

  workspaceCandidateSource(input) {
    const { archive_id } = this.workspaceCandidateArchive(input)
    return { archive_id, ...this.sourceArchive.document(archive_id) }
  }

  workspaceCandidateDecision(action, input) {
    if (action !== 'review' && (action !== 'promote' || input.confirm !== true)) {
      throw new Error('发布空间候选须明确确认')
    }
    const { scope } = this.workspaceCandidateArchive(input)
    return this.native.run(action, scope, input, [])
  }

  overviewScopes({ workspace_id, project_id }, options) {
    const contexts = this.projects(workspace_id).filter(project =>
      (!project_id || project.project_id === project_id) && ['data-agent', 'legacy'].includes(project.connection))
    if (project_id && !contexts.length && (this.workspace(workspace_id).storage !== 'native' ||
        !Object.hasOwn(this.native.metadata(workspace_id).projects ?? {}, project_id))) {
      throw new Error('此项目没有可检索的已绑定目录')
    }
    return contexts.map(({ project_id, context_id }) => this.resolve({ workspace_id, project_id, context_id }, options))
  }

  overviewProfile(scope) {
    const pages = new Map()
    const origins = new Map()
    for (const context of this.overviewScopes(scope)) {
      for (const page of context.pages) {
        const existing = pages.get(page.path)
        if (existing && (existing.project_profile || !page.project_profile)) continue
        pages.set(page.path, page)
        origins.set(page.path, context.scope.context_id)
      }
    }
    const result = projectProfile([...pages.values()], { limit:Infinity, longTermOnly:true })
    return { ...result, items:result.items.map(item => ({ ...item, source_context_id:origins.get(item.path) })) }
  }

  captureCheck(input) {
    const resolved = this.resolve(input, { projectWide:true })
    if (!resolved.native) throw new Error('入库比对需要星域原生空间')
    const { scope } = resolved
    const contexts = new Set(this.projects(scope.workspace_id).filter(row =>
      row.project_id===scope.project_id && row.connection==='data-agent').map(row=>row.context_id))
    const layered = this.layered({ layered:true, include_personal:false }, resolved)
    const pages = new Map(layered.pages.filter(page=>page.level==='company' ||
      page.level==='project' && !page.superseded_by &&
      (contexts.has(page.source_context_id) || page.publication_mode==='confirmed_import')).map(page=>[page.path,page]))
    const ids = page => 'business:' + JSON.stringify([scope.workspace_id,page.path])
    const brief = page => {
      const { path,title,level,concept_key,definition,scope:applicability,versions,validity,source_context_id,publication_mode } = page
      const id = ids(page)
      const conflict_eligible = level==='project' &&
        (contexts.has(source_context_id) || publication_mode==='confirmed_import')
      return { id,path,title,level,concept_key,definition,scope:applicability,versions,validity:validity ?? null,
        conflict_eligible,revision:sha256(JSON.stringify([id,title,concept_key,definition,applicability,versions,validity,source_context_id])) }
    }
    if (input.concept_key !== undefined) {
      if (input.query !== undefined || !/^[A-Za-z0-9_-]{1,120}$/.test(input.concept_key)) {
        throw new Error('精确比对须提供有效概念标识')
      }
      const matches = [...pages.values()].filter(page=>page.concept_key===input.concept_key)
        .sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      const start = input.cursor === undefined ? 0 : matches.findIndex(page=>page.path===input.cursor)+1
      if (input.cursor !== undefined && !start) throw new Error('精确比对分页已失效，请重新查询')
      const page = matches.slice(start,start+30)
      return { scope, hits:page.map(brief), next_cursor:matches.length>start+30 ? page.at(-1).path : null, purpose:'capture-check' }
    }
    if (input.cursor !== undefined) throw new Error('游标仅用于概念标识精确比对')
    const scoped = [...pages.values()]
    const result = this.searchPages({ query:input.query,top_k:input.top_k,layered:true,recent:false,captureCheck:true },
      resolved,{pages:scoped,review:[]})
    return { scope, hits:result.hits.map(brief), purpose:'capture-check' }
  }

  overviewSearch(input, client = 'api') {
    const scope = { workspace_id:input.workspace_id, project_id:input.project_id }
    const contexts = this.overviewScopes(scope, { projectWide:true })
    const options = { ...input, mode:'hybrid', layered:true, recallSettings:readRecallSettings(this) }
    const pages = new Map()
    const local = new Map()
    const review = new Map()
    const origins = new Map()
    const directoryResults = []
    const collect = (target, entries, contextScope) => {
      for (const page of entries) {
        if (!target.has(page.path) || (!target.get(page.path).validity && page.validity)) target.set(page.path, page)
        if (!origins.has(page.path)) origins.set(page.path, contextScope)
      }
    }
    for (const context of contexts) {
      const layer = this.layered(options, context)
      if (scope.project_id && selected(input.compare_directories)) {
        directoryResults.push({
          directory:context.directory_name, result:this.searchPages({ ...options, mode:options.as_of ? 'hybrid' : undefined }, context, layer)
        })
      }
      collect(local, context.profilePages, context.scope)
      collect(pages, layer.pages, context.scope)
      for (const item of layer.review) review.set(item.path, item)
    }
    const native = this.workspace(scope.workspace_id).storage === 'native'
    if (native) {
      const connected = new Set(contexts.map(context => context.scope.project_id))
      for (const page of this.native.overviewPages(scope.workspace_id,scope.project_id)) {
        const project_id = page.origin_project_id
        if (['confirmed_workspace_import','confirmed_promotion'].includes(page.publication_mode) &&
            (!scope.project_id || page.targets.includes(scope.project_id))) {
          collect(pages, [page], { workspace_id:scope.workspace_id })
        } else if (page.publication_mode === 'confirmed_import' && !connected.has(project_id) &&
            (!scope.project_id || scope.project_id === project_id)) {
          collect(pages, [page], { workspace_id:scope.workspace_id, project_id })
        }
      }
      if (!contexts.length && includePersonal(options, native)) {
        collect(pages, [...this.native.personalPages(), ...this.personalKnowledge()], {})
      }
    }
    const result = this.searchPages(options, { scope, native, pages:[...local.values()] },
      { pages:[...pages.values()], review:[...review.values()] })
    this.recordSpaceSearch(scope.workspace_id)
    const withOrigin = items => items.map(item => {
      const origin = origins.get(item.path)
      return { ...item, source_context_id:item.source_context_id ?? origin?.context_id,
        access_context_id:origin?.context_id,
        ...(!scope.project_id ? { source_project_id:origin?.project_id } : {}) }
    })
    const returned = {
      ...result, hits:withOrigin(result.hits), profile:{ ...result.profile, items:withOrigin(result.profile.items) },
      ...(directoryResults.length ? { directory_results:directoryResults } : {}),
      ...(result.validity_unverified ? { validity_unverified:withOrigin(result.validity_unverified) } : {}),
      ...(result.version_unverified ? { version_unverified:withOrigin(result.version_unverified) } : {})
    }
    if (!scope.project_id) returned.profile_access = this.profileAccess(scope,returned.hits)
    this.saveProjectSearch(options, returned, { scope, native }, client, 'overview-search')
    return returned
  }

  searchPages(input, resolved, { pages, review }) {
    const { scope } = resolved
    if (!readable(input.query) || input.query.length > 2000) throw new Error('查询须为 1 至 2000 字')
    const mode = input.mode ?? (resolved.native ? 'hybrid' : 'lexical')
    if (!['hybrid', 'lexical'].includes(mode)) throw new Error('检索模式须为 hybrid 或 lexical')
    const hybrid = mode === 'hybrid'
    const settings = input.recallSettings ?? readRecallSettings(this)
    const intent = hybrid ? projectRecallIntent({ ...input, recent:input.recent ?? settings.recent }) : { version:input.version?.trim() }
    const lexicalOptions = { ...settings, weakRetry:settings.weak_retry }
    if (!hybrid && input.as_of != null) throw new Error('业务时点需使用四路召回')
    const { version, as_of } = intent
    const applies = page => (!page.superseded_by || Boolean(version || as_of)) &&
      (!version || personalReference(page) || page.versions.includes(version))
    const validAt = page => {
      if (!as_of) return true
      const validity = effectiveValidity(page)
      return validity && validity.from <= as_of && (!validity.to || as_of < validity.to)
    }
    const indexed = hybrid ? pages : pages.filter(applies)
    const key = JSON.stringify([scope.workspace_id, scopeKey(scope), mode, hybrid ? '' : version ?? '',
      selected(input.layered), includePersonal(input, resolved.native), Boolean(input.captureCheck)])
    let cached = this.indexes.get(key)
    const signature = JSON.stringify(indexed)
    if (input.rebuild || cached?.signature !== signature) {
      cached = { pages:indexed, signature, index:buildLexicalIndex(indexed) }
      if (this.indexes.size >= 32 && !this.indexes.has(key)) this.indexes.delete(this.indexes.keys().next().value)
      this.indexes.set(key, cached)
    }
    const updated = cached.pages.filter(page=>matchesUpdate(input.updated_after,
      page.updated_at ?? page.confirmed_timestamp ?? page.confirmed_at))
    const applicable = updated.filter(applies)
    const candidates = applicable.filter(validAt)
    const limit = Math.max(1, Math.min(30, Math.trunc(Number(input.top_k) || 5)))
    const plan = understandQuery(hybrid ? intent.query : input.query)
    const format = ({ page, quality, score, reason }) => ({
      ...page, owner_level:personalReference(page) ? 'personal' : page.level === 'company' ? 'workspace' : 'project',
      entry_type:'memory', ...(personalReference(page) ? { usage:'method_reference' } : {}),
      ...(quality ? { match_quality:quality } : {}), score:Math.round(score * 10000) / 10000, reason
    })
    const fromTextIndex = this.database && hybrid && !resolved.indexed && !plan.refs.length
      ? this.database.textCandidates(plan.variants.map(variant=>variant.text),scope.workspace_id) : null
    const lexicalCandidates = fromTextIndex ? candidates.filter(page=>{
      if (page.aliases?.length) return true
      if (page.path.startsWith('native/')) return fromTextIndex.has(JSON.stringify([scope.workspace_id,page.path.slice(7)]))
      if (page.path.startsWith('personal/')) return fromTextIndex.has(page.path.slice(9))
      return true
    }) : candidates
    const result = hybrid ? recallProject(cached.index, candidates, updated.filter(validAt), intent,
      settings.graph ? resolved.relationEdges ?? this.businessRelations(scope.workspace_id, candidates) : [],lexicalCandidates,
      lexicalOptions) : searchLexical(cached.index,plan,new Set(candidates),lexicalOptions)
    if (!hybrid) result.hits.sort((a,b)=>recallTier(a,plan.intent==='method')-recallTier(b,plan.intent==='method'))
    const validityUnverified = as_of && intent.query ? cached.index.search(plan,
      new Set(applicable.filter(page=>!page.superseded_by && !personalReference(page) && !effectiveValidity(page))))
      .slice(0, limit).map(hit=>format({ ...hit, reason:hit.reason + ' · 生效日期未核实' })) : []
    const returned = result.hits.slice(0, limit)
    let workspaceProfiles = new Set()
    if (resolved.native && returned.some(hit => hit.page.level === 'company')) {
      try { workspaceProfiles = new Set(this.workspaceProfile(scope).items.map(item => item.path)) }
      catch { /* 画像登记暂不可读时仍返回关键词结果 */ }
    }
    const profileEligible = page => page.project_profile && !page.versions.length && !page.superseded_by
    const localProfiles = new Set((resolved.profilePages ?? resolved.pages).filter(profileEligible).map(item => item.path))
    const hits = returned.map(hit => {
      const item = format(hit)
      if (!settings.profiles) return item
      if (hit.page.level === 'company' && workspaceProfiles.has(hit.page.path)) item.profile_kind = 'workspace'
      else if (localProfiles.has(hit.page.path) ||
          scope.project_id === '__global__' && profileEligible(hit.page)) item.profile_kind = 'project'
      return item
    })
    const profile = hybrid && settings.profiles ? projectProfile(resolved.profilePages ?? resolved.pages) : { items:[], conflicts:[] }
    const recall = hybrid ? {
      ...Object.fromEntries(['lexical', 'time', 'graph'].map(arm => [arm, returned.flatMap(hit =>
        hit.signals[arm] ? [{ path:hit.page.path, reason:hit.signals[arm],
          ...(arm === 'graph' && hit.graph_path ? { graph_path:hit.graph_path, graph_edges:hit.graph_edges, graph_titles:hit.graph_titles } : {}) }] : [])])),
      profile:profile.items.map(item => ({ path:item.path, reason:'已标记的项目画像' }))
    } : null
    const concepts = new Set(hits.map(hit => hit.concept_key))
    const conflicts = describeConflicts(candidates.filter(page => !personalReference(page)), concepts)
    return {
      scope, hits, conflicts,
      ...(scope.project_id==='__global__' && result.retry_paths?.length ? { retry_paths:result.retry_paths,retry_existing_paths:result.retry_existing_paths } : {}),
      recall_run:describeRecallRun(settings,scope,{ intent, updated_after:input.updated_after, analysis:result.analysis, hybrid }),
      query_analysis:result.analysis ? { ...querySummary(plan), ...result.analysis } : querySummary(plan),
      ...(selected(input.layered) ? { review_required:review } : {}),
      ...(hybrid ? { profile, recall } : {}),
      ...(as_of ? { as_of, validity_unverified:validityUnverified } : {}),
      ...(result.unverified?.length ? { version_unverified:result.unverified.slice(0, limit).map(hit =>
        format({ ...hit, reason:hit.reason + ' · 适用版本未核实' })) } : {})
    }
  }

  profilePage(page, workspace_id, kind, fingerprint = page[revision]) {
    const id = profileId(workspace_id, page.path)
    const { profile_selection, ...entry } = page
    return { ...entry, id, profile_kind:kind, source:{ id, path:page.path, revision:fingerprint,
      versions:page.versions, ...(page.confirmation_ref ? { confirmation_ref:page.confirmation_ref } : {}),
      ...(profile_selection ? { selection:profile_selection } : {}) } }
  }

  explainProfile(item, scope) {
    const { profile_kind, target_scope, targets, source } = item
    const applicability = profile_kind === 'personal'
      ? { policy:'personal_default', reason:'已选择用于正式分析的个人画像' }
      : profile_kind === 'project'
        ? { policy:scope.context_id ? 'project_context' : 'project', workspace_id:scope.workspace_id,
          project_id:scope.project_id, ...(scope.context_id ? {context_id:scope.context_id} : {}),
          reason:scope.context_id ? '来源在当前项目上下文内，且为长期口径' : '适用于整个项目' }
        : { policy:target_scope ?? 'selected_projects', workspace_id:scope.workspace_id,
          ...(scope.project_id ? { project_id:scope.project_id } : {}),
          ...(target_scope !== 'all_projects' && target_scope !== 'all_products' ? { target_project_ids:targets ?? [] } : {}),
          reason:scope.project_id ? '空间适用规则覆盖当前项目' : '已选择用于正式分析的空间画像' }
    return { ...item, applicability, source:{ ...source, versions:source.versions ?? [] } }
  }

  workspaceProfileEntries(workspace_id, project_id) {
    const workspace = this.workspace(workspace_id)
    if (workspace.storage !== 'native') {
      if (project_id) this.overviewScopes({ workspace_id, project_id })
      return []
    }
    if (project_id && !Object.hasOwn(this.native.metadata(workspace_id).projects ?? {}, project_id)) {
      throw new Error('工作空间内未登记此项目')
    }
    const valid = []
    for (const binding of this.bindings(workspace_id)) {
      try { valid.push(this.verifyBinding(workspace, binding)) } catch { /* 无效绑定不提供来源 */ }
    }
    return this.native.workspaceProfilePages(workspace_id,project_id,valid).map(page=>{
      const fingerprint = target=>profileRevision([page.title,page.definition,page.scope,page.source_ids,target,page.confirmed_timestamp])
      const legacy = fingerprint(page.target_scope || page.targets)
      const current = page.target_scope === 'selected_projects'
        ? fingerprint([page.target_scope,[...(page.targets ?? [])].sort()]) : legacy
      const item = this.profilePage(page,workspace_id,'workspace',current)
      if (current !== legacy) Object.defineProperty(item.source,legacyProfileRevision,{value:legacy})
      return item
    })
  }

  workspaceProfile({ workspace_id, project_id, manage }) {
    const catalog = this.workspaceProfileEntries(workspace_id)
    const profile = this.profileSelections.resolve('workspace', workspace_id, catalog, selected(manage))
    const eligible = project_id ? new Set(this.workspaceProfileEntries(workspace_id, project_id).map(item => item.id)) : null
    const authored = this.authoredBusinessProfiles({workspace_id}).filter(item=>!project_id ||
      item.target_scope === 'all_projects' || item.targets?.includes(project_id) ||
      item.target_scope === 'all_products' && this.native.metadata(workspace_id).types?.[project_id] === 'product')
    const selectedItems = [...(eligible ? profile.items.filter(item => eligible.has(item.id)) : profile.items),
      ...authored.filter(item=>item.selected)].map(item=>this.explainProfile(item, { workspace_id, project_id }))
    // Without a project, profiles with the same concept may have disjoint applicability.
    const merged = project_id
      ? mergeBusinessProfiles({ items:selectedItems, conflicts:[] }, { items:[], conflicts:[] })
      : { workspace:selectedItems, conflicts:[] }
    const result = { scope:{ workspace_id, ...(project_id ? { project_id } : {}) },
      items:merged.workspace, conflicts:merged.conflicts }
    if (!selected(manage)) return result
    result.can_replace = Boolean(this.database)
    const conflictKeys = new Set(merged.conflicts.map(item => item.concept_key))
    return { ...result, entries:[...profile.entries,...authored].map(item =>
      item.selected && item.state === 'eligible' && conflictKeys.has(item.concept_key)
        ? { ...item, state:'conflict' } : item) }
  }

  setWorkspaceProfile(input) {
    const { workspace_id,replace_id } = input
    if (replace_id !== undefined && !this.database) throw new Error('更换来源需要 SQLite 记忆库')
    if (this.database && !this.database.db.isTransaction) return this.database.transaction(()=>this.setWorkspaceProfile(input))
    const item = this.workspaceProfileEntries(workspace_id).find(page => page.id === input.id || page.path === input.id)
    const id = item?.id ?? input.id
    if (!item && !this.profileSelections.read('workspace', workspace_id).has(id)) throw new Error('找不到空间画像条目')
    if (input.enabled && input.expected_revision !== undefined && item?.source.revision !== input.expected_revision) {
      throw new Error('来源已更新，请刷新后重新确认')
    }
    if (replace_id !== undefined) {
      const selected = this.profileSelections.read('workspace',workspace_id)
      if (!input.enabled || !item || !selected.has(replace_id) || selected.has(id)) {
        throw new Error('请选择已选用的画像和另一条可用记忆')
      }
      this.profileSelections.set('workspace',workspace_id,undefined,{
        id:replace_id,enabled:false,confirmation_ref:input.confirmation_ref
      })
    }
    return this.profileSelections.set('workspace', workspace_id, item, { ...input, id })
  }

  personalProfileRecall(query, topK, updatedAfter, settings=readRecallSettings(this)) {
    const pages = this.database.personalEntries('profile').filter(row=>row.status === 'published' && matchesUpdate(updatedAfter,row.updated_at))
      .map(row=>({ ...row, path:row.id, definition:row.body, aliases:[] }))
    const lexical = searchLexical(buildLexicalIndex(pages),understandQuery(query),new Set(pages),
      { bm25f:settings.bm25f, weakRetry:settings.weak_retry,retryStage:settings.retryStage })
    const matches = lexical.hits.slice(0,topK)
    const hits = matches.map(({ page, reason, score, quality },position)=>({ id:page.id, title:page.title,
      excerpt:recallExcerpt(page.definition,query), level:'personal_profile', owner_level:'personal', entry_type:'profile', updated_at:page.updated_at, score, reason, match_quality:quality,
      ...(settings.bm25f ? { lexical_position:position } : {}) }))
    return { unavailable:[], batches:[{ hits, query_analysis:lexical.analysis, retry_ids:lexical.retry_paths, retry_existing_ids:lexical.retry_existing_paths, recall:{ lexical:hits.map(({ id, reason })=>({ id,reason })), time:[],graph:[],profile:[] } }] }
  }

  savePersonalProfile({ scope, text, tags, importance, enable_for_analysis }) {
    if (!this.database.db.isTransaction) return this.database.transaction(()=>
      this.savePersonalProfile({ scope,text,tags,importance,enable_for_analysis }))
    if (enable_for_analysis !== undefined && typeof enable_for_analysis !== 'boolean') throw new Error('选用状态无效')
    if (scope !== 'personal_profile' || !readable(text) || text.trim().length > 20000) throw new Error('个人画像正文或范围无效')
    const body = text.trim()
    const duplicate = this.database.personalEntries('profile').find(row=>row.body === body && row.status === 'published')
    if (duplicate) {
      if (enable_for_analysis) this.setPersonalProfile({ id:duplicate.id,enabled:true })
      return { id:duplicate.id, stored:false, scope }
    }
    const id = randomUUID()
    this.database.putMemory({ id, owner_level:'personal', entry_type:'profile', body,
      title:body.replace(/\s+/g,' ').slice(0,80), updated_at:new Date().toISOString(), status:'published',
      ...(Array.isArray(tags) ? { tags:tags.filter(tag=>typeof tag === 'string') } : {}),
      ...(typeof importance === 'number' && Number.isFinite(importance) ? { importance } : {}) })
    if (enable_for_analysis) this.setPersonalProfile({ id,enabled:true })
    return { id, stored:true, scope }
  }

  profileWriteScope(input) {
    const {layer,workspace_id,project_id,context_id} = input
    if (!this.database) throw new Error('直接维护画像需要 SQLite 记忆库')
    if (layer === 'personal' && !workspace_id && !project_id && !context_id) return {}
    if (layer === 'project') {
      const resolved=this.resolveProfile({workspace_id,project_id,context_id})
      if (resolved.native) return resolved.scope
    }
    if (layer === 'workspace' && !project_id && !context_id && this.workspace(workspace_id).storage === 'native') {
      return {workspace_id}
    }
    throw new Error('请选择有效的画像层级与适用范围')
  }

  profileTarget(workspace_id, input) {
    const target_scope = input.target_scope ?? 'all_projects'
    if (target_scope === 'all_projects' || target_scope === 'all_products') return {target_scope}
    const {targets} = input
    const projects = this.native.metadata(workspace_id).projects ?? {}
    if (target_scope !== 'selected_projects' || !Array.isArray(targets) || !targets.length ||
        targets.some(id=>typeof id !== 'string' || !Object.hasOwn(projects,id))) {
      throw new Error('请选择当前空间内的适用项目')
    }
    return {target_scope,targets:[...new Set(targets)].sort()}
  }

  profileText(title,text) {
    if (!readable(title) || title.trim().length>160 || !readable(text) || text.trim().length>20000) {
      throw new Error('请输入画像标题和正文，标题最多 160 字，正文最多 20000 字')
    }
    return {title:title.trim(),body:text.trim()}
  }

  createAuthoredProfile(input) {
    const scope=this.profileWriteScope(input)
    if (!this.database.db.isTransaction) return this.database.transaction(()=>this.createAuthoredProfile(input))
    const {title,body}=this.profileText(input.title,input.text)
    const {layer,enabled=false}=input
    if (typeof enabled !== 'boolean') throw new Error('启用状态无效')
    const id=randomUUID(), profile_revision=profileRevision([title,body,id])
    const concept_key=input.concept_key ?? 'profile-'+id
    if (!readable(concept_key) || concept_key.length>160) throw new Error('画像概念标识无效')
    const target=layer==='workspace' ? this.profileTarget(scope.workspace_id,input) : {}
    this.database.putMemory({id,owner_level:layer,entry_type:'profile',...scope,...target,title,body,
      profile_revision,enabled,concept_key:concept_key.trim(), authored:true,
      ...(Array.isArray(input.tags) ? {tags:input.tags.filter(tag=>typeof tag==='string')} : {}),
      ...(Number.isFinite(input.importance) ? {importance:input.importance} : {}),
      status:'published',updated_at:new Date().toISOString()})
    if (layer==='personal' && enabled) this.setPersonalProfile({id,enabled})
    return {id,revision:profile_revision,enabled}
  }

  authoredProfileRecord(id) {
    const row = this.database?.memory(id)
    if (!row || row.entry_type !== 'profile' || row.status !== 'published' ||
        (row.owner_level !== 'personal' && !row.authored)) throw new Error('找不到可直接编辑的画像')
    return row
  }

  authoredProfileRevisions(id) {
    const row=this.authoredProfileRecord(id)
    const current={title:row.title,text:row.body,enabled:row.owner_level==='personal' ? this.profileSelections.read('personal').has(id) : row.enabled,revision:row.profile_revision ?? profileRevision(row.body),
      at:row.updated_at,current:true,target_scope:row.target_scope,targets:row.targets}
    return {id,revisions:[current,...this.database.records('personal_profile_revisions',id).reverse().map(([,value])=>value)]}
  }

  updateAuthoredProfile(input) {
    const {profile_id,expected_revision}=input
    const row=this.authoredProfileRecord(profile_id)
    if (!this.database.db.isTransaction) return this.database.transaction(()=>this.updateAuthoredProfile(input))
    const layer=row.owner_level
    this.profileWriteScope({layer,workspace_id:row.workspace_id,project_id:row.project_id,context_id:row.context_id})
    const previous=row.profile_revision ?? profileRevision(row.body)
    if (expected_revision!==previous) throw new Error('画像已更新，请重新读取后再编辑')
    const {title,body}=this.profileText(input.title ?? row.title,input.text ?? row.body)
    const selection=layer==='personal' ? this.profileSelections.read('personal').get(profile_id) : undefined
    const enabled=input.enabled ?? (layer==='personal' ? Boolean(selection) : row.enabled)
    if (typeof enabled !== 'boolean') throw new Error('启用状态无效')
    const {record_id,target_scope,targets,...entry}=row
    const target=layer==='workspace' ? this.profileTarget(row.workspace_id,{
      target_scope:input.target_scope ?? target_scope,targets:input.targets ?? targets}) : {}
    const changed=enabled!==(layer==='personal' ? Boolean(selection) : row.enabled) || title!==row.title || body!==row.body || target_scope!==target.target_scope ||
      JSON.stringify(targets)!==JSON.stringify(target.targets)
    const revision=changed ? profileRevision([title,body,target,randomUUID()]) : previous
    if (changed) {
      const records=this.database.records('personal_profile_revisions',profile_id)
      const sequence=String(records.length+1).padStart(12,'0')
      this.database.writeRecord('personal_profile_revisions',profile_id,sequence,
        {title:row.title,text:row.body,enabled:layer==='personal' ? Boolean(selection) : row.enabled,revision:previous,at:row.updated_at,target_scope,targets},false)
    }
    this.database.putMemory({...entry,...target,title,body,enabled,profile_revision:revision,
      updated_at:changed ? new Date().toISOString() : row.updated_at})
    if (layer==='personal' && (enabled || selection)) {
      this.setPersonalProfile({id:profile_id,enabled,confirmation_ref:selection?.confirmation_ref})
    }
    return {id:profile_id,revision,enabled}
  }

  authoredBusinessProfiles(scope) {
    return (this.database?.businessProfileEntries(scope) ?? []).map(row=>({
      id:row.id,path:row.id,title:row.title,definition:row.body,
      concept_key:row.concept_key,scope:row.owner_level==='workspace'?'空间画像':row.context_id?'当前业务目录':'整个项目',
      profile_kind:row.owner_level, target_scope:row.target_scope,targets:row.targets,
      authored:true,selected:row.enabled,state:'eligible',
      source:{id:row.id,path:row.id,revision:row.profile_revision},
    }))
  }

  personalProfileRecord(id) {
    if (!this.database) throw new Error('编辑个人画像需要 SQLite 记忆库')
    const row = this.database.memory(id)
    if (row?.owner_level !== 'personal' || row.entry_type !== 'profile' || row.status !== 'published') {
      throw new Error('找不到可编辑的个人画像')
    }
    return row
  }

  personalProfileRevisions(id) {
    const row = this.personalProfileRecord(id)
    const current = { text:row.body,revision:row.profile_revision ?? profileRevision(row.body),at:row.updated_at,current:true }
    return { id,revisions:[current,...this.database.records('personal_profile_revisions',id).reverse()
      .map(([,value])=>value)] }
  }

  revisePersonalProfile({ profile_id, text, expected_revision }) {
    if (!this.database) throw new Error('编辑个人画像需要 SQLite 记忆库')
    if (!this.database.db.isTransaction) return this.database.transaction(()=>
      this.revisePersonalProfile({ profile_id,text,expected_revision }))
    const row = this.personalProfileRecord(profile_id)
    const currentRevision = row.profile_revision ?? profileRevision(row.body)
    if (expected_revision !== currentRevision) throw new Error('画像已更新，请重新读取后再编辑')
    if (!readable(text) || text.trim().length > 20000) throw new Error('个人画像正文无效')
    const body = text.trim()
    if (body === row.body) return { id:profile_id,revision:currentRevision }
    if (this.database.personalEntries('profile').some(item=>item.id!==profile_id &&
      item.status==='published' && item.body===body)) throw new Error('已存在相同正文的个人画像')
    const selection = this.profileSelections.read('personal').get(profile_id)
    const records = this.database.records('personal_profile_revisions',profile_id)
    const sequence = String(records.length+1).padStart(12,'0')
    this.database.writeRecord('personal_profile_revisions',profile_id,sequence,
      { text:row.body,revision:currentRevision,at:row.updated_at },false)
    const { record_id,...entry } = row
    const profile_revision = profileRevision([body,randomUUID()])
    this.database.putMemory({ ...entry,body,profile_revision,title:body.replace(/s+/g,' ').slice(0,80),
      updated_at:new Date().toISOString() })
    if (selection) this.setPersonalProfile({ id:profile_id,enabled:true,confirmation_ref:selection.confirmation_ref })
    return { id:profile_id,revision:profile_revision }
  }

  personalMemoryProfileEntries(registeredOnly=false) {
    const known = registeredOnly ? this.profileSelections.read('personal',null,true) : null
    if (known && ![...known.values()].some(item=>item.selected_snapshot)) return []
    const candidates = [...this.native.personalPages(),...this.personalKnowledge(known)]
      .filter(item=>!item.superseded_by && item.definition?.trim())
      .map(item=>{
        const id = item.id ?? profileId('personal',item.path)
        const revision = profileRevision([item.title,item.definition,item.scope,item.updated_at ?? item.confirmed_at])
        return {...item,id,profile_kind:'personal',memory_reference:true,source:{id,path:item.path,revision}}
      }).filter(item=>!known || known.has(item.id))
    return this.profileSelections.resolve('personal',null,candidates,true).entries.filter(item=>item.memory_reference)
  }

  personalProfileEntries() {
    if (this.database) return [...this.database.personalEntries('profile').filter(row=>row.status === 'published')
      .map(({ id, title, body, profile_revision })=>({ id, path:id, title, definition:body, scope:'个人 · 正式分析',
        owner_level:'personal', entry_type:'profile', profile_kind:'personal', authored:true,
        source:{ id, path:id, revision:profile_revision ?? profileRevision(body) } })),
      ...this.personalMemoryProfileEntries(true)]
    const dataDir = personalProfileDirectory(this.root)
    const { nodes, unavailable } = this.ordinaryDiagram.read({
      dataDir, workspaces:[], includePrimary:true, limit:Infinity, maxEdges:0
    })
    if (unavailable.length) throw new Error('个人画像暂不可读取')
    return nodes.filter(node => node.fact_type === 'profile' && !node.archived).map(({ id, text }) => ({
      id, path:id, title:text.replace(/\s+/g, ' ').slice(0, 80), definition:text, scope:'个人 · 正式分析',
      profile_kind:'personal', source:{ id, path:id, revision:profileRevision(text) }
    }))
  }

  personalProfile({ manage } = {}) {
    const { entries, ...profile } = this.profileSelections.resolve('personal', null, this.personalProfileEntries(),selected(manage))
    const result = { ...profile, items:profile.items.map(item=>this.explainProfile(item, {})) }
    return selected(manage) ? { ...result, entries,can_revise:Boolean(this.database) } : result
  }

  setPersonalProfile(input) {
    const item = this.personalProfileEntries().find(page => page.id === input.id) ??
      this.personalMemoryProfileEntries().find(page => page.id === input.id)
    if (input.enabled && input.expected_revision !== undefined && item?.source?.revision !== input.expected_revision) {
      throw new Error('来源已更新，请刷新后重新确认')
    }
    if (!item && !this.profileSelections.read('personal').has(input.id)) throw new Error('找不到个人画像条目')
    return this.profileSelections.set('personal', null, item, input)
  }

  projectProfileScope({workspace_id,project_id}) {
    if (!this.database || !PROJECT.test(project_id ?? '') || this.workspace(workspace_id).storage !== 'native' ||
        !Object.hasOwn(this.native.metadata(workspace_id).projects ?? {},project_id)) {
      throw new Error('请选择空间内已登记的原生项目')
    }
    return {workspace_id,project_id}
  }

  resolveProfile(input) {
    if (input.context_id || input.work_directory) return this.resolve(input)
    const scope = this.projectProfileScope(input)
    const pages = this.native.projectPages(scope,{projectWide:true})
    const contexts = new Map()
    for (const page of pages) {
      Object.defineProperty(page,revision,{value:nativePageRevision(page)})
      if (!page.source_context_id) continue
      if (!contexts.has(page.source_context_id)) contexts.set(page.source_context_id,[])
      contexts.get(page.source_context_id).push(page)
    }
    const annotated = this.annotations.apply(scope,pages)
    // A version restriction on the source directory still applies when the source is considered for the whole project.
    const directoryVersions = new Map()
    for (const [context_id,localPages] of contexts) {
      for (const page of this.annotations.apply({...scope,context_id},localPages)) {
        if (page.versions.length) directoryVersions.set(page.path,page.versions)
      }
    }
    const scoped = annotated.map(page=>{
      const versions = directoryVersions.get(page.path)
      if (!versions || page.versions.length) return page
      return Object.defineProperty({...page,versions},revision,{value:page[revision]})
    })
    return {scope,pages:scoped,native:true}
  }

  profile(input) {
    const { scope, pages } = this.resolveProfile(input)
    const profile = projectProfile(pages, { limit:Infinity, longTermOnly:true })
    const explain = page=>this.explainProfile(this.profilePage(page, scope.workspace_id, 'project'), scope)
    const authored=this.authoredBusinessProfiles(scope)
    const merged=mergeBusinessProfiles({items:[],conflicts:[]},{
      items:[...profile.items.map(explain),...authored.filter(item=>item.selected).map(item=>this.explainProfile(item,scope))],
      conflicts:profile.conflicts.map(conflict=>({...conflict,variants:conflict.variants.map(variant=>
        explain(pages.find(page=>page.path===variant.path)))})),
    })
    const {project:items,conflicts}=merged
    if (!selected(input.manage)) return { scope, items, conflicts }
    const records = this.annotations.cache.get(this.annotations.directory(scope)) ?? new Map()
    const saved = new Map([...records.values()].filter(record => record.data.project_profile || record.data.selected_snapshot)
      .map(record => [record.data.path, record.data]))
    const conflictKeys = new Set(conflicts.map(conflict => conflict.concept_key))
    const entries = pages.map(page => {
      const record = saved.get(page.path)
      saved.delete(page.path)
      const state = page.superseded_by || record?.project_profile && (record.selected_revision ?? record.revision) !== page[revision] ? 'stale'
        : page.versions.length ? 'ineligible' : conflictKeys.has(page.concept_key) ? 'conflict' : 'eligible'
      return { ...this.profilePage(page, scope.workspace_id, 'project'),
        selected:Boolean(page.project_profile || record?.project_profile), state,
        ...(record?.selected_snapshot ? { selected_snapshot:record.selected_snapshot } : {}) }
    })
    for (const { path, project_profile, selected_snapshot } of saved.values()) {
      if (project_profile || selected_snapshot) entries.push({
        id:profileId(scope.workspace_id,path),path,title:selected_snapshot?.title ?? path,
        selected:project_profile,state:project_profile?'stale':'ineligible',
        ...(selected_snapshot ? { selected_snapshot } : {})
      })
    }
    return { scope, items, conflicts, entries:[...entries,...authored],can_replace:Boolean(this.database) }
  }

  setProjectProfile(input) {
    const { replace_path } = input
    if (replace_path !== undefined && !this.database) throw new Error('更换来源需要 SQLite 记忆库')
    if (this.database && !this.database.db.isTransaction) return this.database.transaction(()=>this.setProjectProfile(input))
    const { scope, pages } = this.resolveProfile(input)
    const { enabled, confirmation_ref } = input
    const page = pages.find(item => item.path === input.path)
    if (typeof enabled !== 'boolean' || typeof input.path !== 'string') throw new Error('项目画像标记无效')
    if (!readable(confirmation_ref) || confirmation_ref.length > 500) throw new Error('请填写项目画像确认依据')
    if (enabled && (!page || page.superseded_by || page.versions.length)) {
      throw new Error('请选择已确认、未限定版本的项目记忆')
    }
    if (enabled && input.expected_revision !== undefined && page?.[revision] !== input.expected_revision) {
      throw new Error('来源已更新，请刷新后重新确认')
    }
    if (replace_path !== undefined) {
      const records = this.annotations.cache.get(this.annotations.directory(scope))
      const old = typeof replace_path === 'string' && records?.get(sha256(replace_path) + '.json')?.data
      const oldPage = pages.find(item=>item.path===replace_path)
      if (!enabled || !old?.project_profile && !oldPage?.project_profile ||
          replace_path===input.path || page.project_profile || records?.get(sha256(input.path) + '.json')?.data.project_profile) {
        throw new Error('请选择已选用的画像和另一条可用记忆')
      }
      this.setProjectProfile({ ...scope,path:replace_path,enabled:false,confirmation_ref })
    }
    if (!page) {
      const dir = this.annotations.directory(scope)
      const key = sha256(input.path) + '.json'
      const record = this.annotations.cache.get(dir)?.get(key)?.data
      if (!record?.project_profile) throw new Error('找不到项目画像条目')
      this.annotations.write(scope,key,{ ...record, project_profile:false, confirmation_ref,
        selected_snapshot:record.selected_snapshot ?? {title:record.path,revision:record.selected_revision ?? record.revision},profile_history:priorProfileSelections(record),
        profile_changed_at:new Date().toISOString() })
      return { path:input.path, project_profile:false }
    }
    return this.annotations.set(scope,page,{ project_profile:enabled,confirmation_ref })
  }

  applicableProfileScopes({ workspace_id,project_id,context_id }) {
    if (!PROJECT.test(project_id ?? '')) throw new Error('请选择项目')
    return this.projects(workspace_id)
      .filter(item=>item.project_id===project_id && (!context_id || item.context_id===context_id) &&
        ['data-agent','legacy'].includes(item.connection))
      .map(({ name,directory_name,context_id })=>({ workspace_id,project_id,context_id,name,directory_name }))
  }

  profileAccess(scope, hits) {
    const projects = new Map()
    const add = (workspace_id,project_id,name) => {
      if (!workspace_id || !project_id) return
      const key = JSON.stringify([workspace_id,project_id])
      if (!projects.has(key)) projects.set(key,{ workspace_id,project_id,name })
    }
    if (scope.project_id) add(scope.workspace_id,scope.project_id)
    else for (const hit of hits) {
      add(hit.workspace_id ?? scope.workspace_id,hit.source_project_id ?? hit.project_id,hit.project_name)
    }
    return [...projects.values()].flatMap(project=>{
      try {
        const contexts = this.applicableProfileScopes({ ...project,context_id:scope.context_id })
        return [{ ...project,...(scope.context_id ? {context_id:scope.context_id} : {}),
          name:project.name ?? contexts[0]?.name ?? project.project_id,contexts }]
      } catch {
        return [{ ...project,name:project.name ?? project.project_id,contexts:[] }]
      }
    })
  }

  captureApplicableProfiles(access) {
    return access.flatMap(({ workspace_id,project_id,context_id,name,contexts })=>{
      try {
        const native = this.workspace(workspace_id).storage==='native'
        const selectedScope = context_id ? contexts.find(item=>item.context_id===context_id) :
          native ? {workspace_id,project_id} : contexts.length===1 ? contexts[0] : undefined
        if (!selectedScope) return []
        const { directory_name,...scope } = selectedScope
        return [{name,directory_name,profile:this.analysisProfile(scope)}]
      } catch { return [] }
    })
  }

  applicableProfiles({scope,layer,workspace_id,project_id,context_id}) {
    if (!Object.hasOwn(profileQueryLayers,scope)) throw new Error('请选择画像查询范围')
    if (layer !== undefined && !profileQueryLayers[scope].includes(layer)) throw new Error('所选画像层级超出查询范围')
    let result
    if (scope==='personal') {
      if ([workspace_id,project_id,context_id].some(value=>value!==undefined)) throw new Error('个人画像查询无需空间或项目范围')
      const {items,conflicts} = this.personalProfile()
      result = {scope:{kind:'personal'},personal:items,conflicts}
    } else if (scope==='workspace') {
      if (!workspace_id || context_id!==undefined) throw new Error('空间画像范围须指定空间，可选项目')
      const workspace = this.workspaceProfile({workspace_id,project_id})
      result = {scope:workspace.scope,workspace:workspace.items,conflicts:workspace.conflicts}
      if (layer!=='workspace') result.personal = this.personalProfile().items
    } else {
      if (!workspace_id || !project_id) throw new Error('项目画像范围须指定空间和项目')
      if (context_id!==undefined && (typeof context_id!=='string' || !context_id.trim())) throw new Error('目录上下文无效')
      result = this.analysisProfile({workspace_id,project_id,context_id})
    }
    if (!layer) return result
    return {scope:result.scope,[layer]:result[layer],
      conflicts:result.conflicts.filter(conflict=>conflict.variants.some(item=>item.profile_kind===layer))}
  }

  analysisProfile(input) {
    const local = this.profile(input)
    const { scope } = local
    const project = scope.context_id && this.database && this.workspace(scope.workspace_id).storage==='native'
      ? this.profile({workspace_id:scope.workspace_id,project_id:scope.project_id}) : {items:[],conflicts:[]}
    const workspace = this.workspaceProfile(scope)
    const personal = this.personalProfile()
    return { scope, personal:personal.items, ...mergeBusinessProfiles(workspace,{
      items:[...local.items,...project.items],conflicts:[...local.conflicts,...project.conflicts]
    }) }
  }

  annotate(input) {
    const { scope, pages } = this.resolve(input)
    const page = pages.find(item => item.path === input.path)
    if (!page) throw new Error('只能标记当前项目与上下文的确认记忆')
    if (!this.database || !page.path.startsWith('native/')) {
      return { scope, ...this.annotations.set(scope, page, input) }
    }
    return this.database.transaction(()=>{
      const result = this.annotations.set(scope,page,input)
      const id = JSON.stringify([scope.workspace_id,page.path.slice('native/'.length)])
      this.database.revisions.annotate(id,scope.context_id,{
        entry:this.database.memory(id), versions:page.versions, validity:page.validity ?? null,
      },{ versions:result.versions,validity:result.validity ?? null }, input.validity?.evidence)
      return { scope, ...result }
    })
  }

  businessRelations(workspace_id, pages) {
    const records = pages.map(page => ({
      id:page.id ?? 'business:' + JSON.stringify([personalReference(page) ? 'personal' : workspace_id, page.path]),
      workspace_id:personalReference(page) ? undefined : workspace_id,
      path:page.path, text:personalReference(page) && page.id ? page.definition : this.nativeSource(page),
      reference_ids:page.reference_ids
    }))
    const byId = new Map(records.map(item => [item.id, item.path]))
    try { return this.relations.edges(records).map(({ from, to, type }) => [byId.get(from), byId.get(to), type]) }
    catch { return [] }
  }

  indexedGlobalBusiness(query, updatedAfter, visit, settings) {
    const intent = projectRecallIntent({ query })
    if (!intent.query) return null
    const plan = understandQuery(intent.query)
    if (plan.refs.length || intent.version) return null
    const retries = settings.weak_retry ? weakQueryVariants(plan) : []
    const active = settings.retryStage === undefined ? retries : retries.slice(settings.retryStage,settings.retryStage+1)
    const texts = [...plan.variants,...active].map(item=>item.text)
    const candidateIds = this.database.textCandidates(texts)
    if (!candidateIds) return null
    const spaces = new Map(this.workspaces().map(space=>[space.workspace_id,space.name]))
    const approvals = new Map()
    const projects = new Map()
    for (const workspace of spaces.keys()) {
      for (const [,annotation] of this.database.records('context_annotations',workspace)) {
        if (annotation.path?.startsWith('native/') && annotation.aliases?.length) {
          candidateIds.add(JSON.stringify([workspace,annotation.path.slice(7)]))
        }
      }
    }
    for (const row of this.database.entriesById(candidateIds)) {
      if (!row.record || !matchesUpdate(updatedAfter,row.updated_at)) continue
      const { workspace_id,project_id,context_id,owner_level } = row
      const page = this.native.databasePage(row)
      if (owner_level === 'workspace') {
        if (!approvals.has(workspace_id)) approvals.set(workspace_id,new Set(this.native.overviewPages(workspace_id)
          .filter(item=>item.level === 'company').map(item=>item.path)))
        if (!approvals.get(workspace_id).has(page.path)) continue
      }
      if (project_id && !projects.has(workspace_id)) projects.set(workspace_id,this.database.readRecord('workspace_state',workspace_id,'state')?.projects ?? {})
      const scope = workspace_id ? { workspace_id,project_id,context_id } : undefined
      const id = 'business:' + JSON.stringify([workspace_id ?? 'personal',page.path])
      visit(page,id,{ level:page.level,scope,workspaceName:spaces.get(workspace_id),project_id,
        projectName:projects.get(workspace_id)?.[project_id]?.name })
    }
    return { unavailable:[] }
  }

  globalBusinessRecall(query, top_k = 5, updated_after, settings=readRecallSettings(this)) {
    const stores = new Map()
    const visitBusiness = (page,id,business)=>{
      const scope = business.scope
      const key = business.level === 'personal' ? ':personal' : scope.workspace_id
      const entries = stores.get(key) ?? new Map()
      if (business.level === 'project' && page.path.startsWith('native/')) {
        page = { ...page, source_context_id:scope.context_id }
        Object.defineProperty(page, revision, { value:nativePageRevision(page) })
        page = this.annotations.apply(scope, [page])[0]
      }
      entries.set(page.path, { page, id, business })
      stores.set(key, entries)
    }
    const indexed = this.database ? this.indexedGlobalBusiness(query,updated_after,visitBusiness,settings) : null
    const { unavailable } = indexed ?? this.diagram({ visitBusiness })
    const batches = [...stores].map(([workspace_id, entries]) => {
      const pages = [...entries.values()].map(entry => entry.page)
      const result = this.searchPages({ query, top_k, mode:'hybrid', updated_after, recallSettings:settings },
        { scope:{ workspace_id, project_id:'__global__' }, pages:[], relationEdges:[], indexed:Boolean(indexed) }, { pages, review:[] })
      let marked = new Set()
      if (settings.profiles && result.hits.some(hit => hit.level === 'company')) {
        try { marked = new Set(this.workspaceProfile({ workspace_id }).items.map(item => item.path)) }
        catch { /* 画像登记暂不可读时仍返回关键词结果 */ }
      }
      return {
        retry_ids:result.retry_paths?.map(path=>entries.get(path).id),
        retry_existing_ids:result.retry_existing_paths?.map(path=>entries.get(path).id),
        hits: result.hits.map((hit,position) => {
          const { id, business } = entries.get(hit.path)
          return { id, title:hit.title, excerpt:recallExcerpt(hit.definition,query), level:business.level, workspace:business.workspaceName,
            workspace_id:business.scope?.workspace_id, project_name:business.projectName,
            owner_level:{ personal:'personal', company:'workspace', project:'project' }[business.level], entry_type:'memory',
            updated_at:hit.updated_at ?? hit.confirmed_timestamp ?? hit.confirmed_at,
            ...(settings.recent ? { confirmed_at:hit.confirmed_timestamp ?? hit.confirmed_at } : {}),
            project_id:business.project_id, reason:hit.reason, score:hit.score, match_quality:hit.match_quality,
            ...(settings.bm25f ? { lexical_position:position } : {}),
            ...(hit.profile_kind || marked.has(hit.path) ? { profile_kind:hit.profile_kind ?? 'workspace' } : {}) }
        }),
        recall: Object.fromEntries(Object.entries(result.recall).map(([arm, hits]) =>
          [arm, hits.map(hit => ({ id:entries.get(hit.path).id, reason:hit.reason,
            ...(hit.graph_path ? { graph_path:hit.graph_path.map(path => entries.get(path).id), graph_edges:hit.graph_edges, graph_titles:hit.graph_titles } : {}) }))]))
      }
    })
    return { batches, unavailable }
  }

  diagram({ dataDir, mcpDirs, graphNodes, maxEdges, includePrimary, visitBusiness, includeRelationText } = {}) {
    const workspaces = this.workspaces()
    const nodes = new Map()
    const references = new Map()
    const sources = []
    const unavailable = []
    const add = (page, scope, workspaceName, projectName) => {
      const level = page.level || 'project'
      const workspace = level === 'personal' ? 'personal' : scope.workspace_id
      const id = 'business:' + JSON.stringify([workspace, page.path])
      if (nodes.has(id)) return
      const business = { level, path: page.path, confirmed_at: page.confirmed_at,
        confirmed_timestamp:page.confirmed_timestamp, updated_at:page.updated_at ?? page.confirmed_timestamp,
        confirmation_ref: page.confirmation_ref, review_status: page.review_status, manual_revision:page.manual_revision,
        publication_mode: page.publication_mode, task_id: page.task_id, delivery_kind:page.delivery_kind, ...(scope ? { scope, workspaceName } : {}),
        project_id: level === 'personal' ? undefined : page.origin_project_id ?? scope.project_id,
        projectName: level === 'project' ? projectName : undefined }
      nodes.set(id, {
        id, text: page.title, business, w: 1,
        ...(includeRelationText ? { relationText:this.nativeSource(page), concept_key:page.concept_key, scope:page.scope } : {}),
        fact_type: level === 'company' ? 'world' : level === 'personal' ? 'experience' : 'observation'
      })
      if (visitBusiness) visitBusiness(page, id, business)
      if (page.path.startsWith('native/')) {
        const ref = JSON.stringify([workspace, page.path.slice('native/'.length)])
        references.set(ref, id)
        for (const parent of page.source_ids ?? []) sources.push([id, JSON.stringify([workspace, parent])])
      }
    }

    for (const workspace of workspaces) {
      if (workspace.workspace_id === 'default') continue
      const { workspace_id, name, storage } = workspace
      try {
        if (storage === 'native') {
          const { items:projects } = this.management.projects(workspace_id)
          const names = new Map(projects.map(project => [project.project_id, project.name]))
          for (const page of this.native.overviewPages(workspace_id)) {
            const project_id = page.origin_project_id
            add(page, { workspace_id, project_id, context_id: page.context_ids[0] }, name, names.get(project_id))
          }
          continue
        }
        for (const { connection, project_id, context_id, name: projectName } of this.projects(workspace_id)) {
          if (connection === 'needs_review') continue
          const scope = { workspace_id, project_id, context_id }
          const resolved = this.resolve(scope)
          const { pages } = this.layered({ layered: true, include_personal: true }, resolved)
          for (const page of pages) {
            // A linked scene also has its own registered context on this graph.
            if (page.level !== 'linked_scene') add(page, scope, name, projectName)
          }
        }
      } catch {
        unavailable.push(name)
      }
    }
    try {
      for (const page of this.native.personalPages()) add(page)
    } catch {
      unavailable.push('个人记忆')
    }

    const edges = sources.flatMap(([child, parent]) =>
      references.has(parent) ? [[child, references.get(parent), 1]] : [])
    const ordinary = visitBusiness ? { nodes:[], edges:[], unavailable:[] }
      : this.database ? { nodes:this.database.personalEntries('profile').filter(row=>row.status === 'published')
        .map(row=>({ id:row.id, text:row.body, fact_type:'profile', ts:Date.parse(row.updated_at ?? '') || 0,
          w:1, workspaceName:'个人画像', owner_level:'personal', entry_type:'profile' })), edges:[], unavailable:[] }
      : this.ordinaryDiagram.read({ dataDir, mcpDirs, workspaces, limit: graphNodes, maxEdges, includePrimary })
    const items = [...nodes.values(), ...ordinary.nodes]
    edges.push(...ordinary.edges)
    unavailable.push(...ordinary.unavailable)
    return { nodes: items, edges, unavailable,
      ...(includePrimary ? {} : { rev: sha256(JSON.stringify([items, edges, unavailable])) }) }
  }

  catalogProfileKinds(nodes) {
    const result = new Map()
    const workspaceProfiles = new Map()
    const projectProfiles = new Map()
    for (const { id, business } of nodes) {
      const scope = business?.scope
      if (business?.level === 'company') {
        if (!workspaceProfiles.has(scope.workspace_id)) {
          try {
            workspaceProfiles.set(scope.workspace_id,
              new Set(this.workspaceProfile({ workspace_id:scope.workspace_id }).items.map(item => item.id)))
          } catch { workspaceProfiles.set(scope.workspace_id, new Set()) }
        }
        if (workspaceProfiles.get(scope.workspace_id).has(id)) result.set(id, 'workspace')
      } else if (business?.level === 'project' && scope?.context_id) {
        const key = JSON.stringify(scope)
        if (!projectProfiles.has(key)) {
          try { projectProfiles.set(key, new Set(this.profile(scope).items.map(item => item.id))) }
          catch { projectProfiles.set(key, new Set()) }
        }
        if (projectProfiles.get(key).has(id)) result.set(id, 'project')
      }
    }
    if (nodes.some(node => !node.business && node.fact_type === 'profile')) {
      try {
        for (const item of this.personalProfile().items) result.set(item.id, 'personal')
      } catch { /* 画像登记暂不可读时继续显示记忆目录 */ }
    }
    return result
  }

  catalogOverview(config, includeRelations = false) {
    const { nodes, edges, unavailable } = this.diagram({
      ...config, includePrimary: true, graphNodes: Infinity, includeRelationText:true
    })
    const profileKinds = includeRelations ? new Map() : this.catalogProfileKinds(nodes)
    const items = nodes.map(node => ({
      id: node.id,
      ...(profileKinds.has(node.id) ? { profile_kind:profileKinds.get(node.id) } : {}),
      title: node.business ? node.text : node.text.replace(/\s+/g, ' ').slice(0, 64),
      level: node.business?.level || (node.entry_type === 'profile' ? 'personal_profile' : 'ordinary'),
      ...(node.entry_type ? { owner_level:node.owner_level, entry_type:node.entry_type } : node.business
        ? { owner_level:{ personal:'personal', company:'workspace', project:'project' }[node.business.level], entry_type:'memory' } : {}),
      ...(!node.business && node.fact_type === 'profile' ? { kind:'profile' } : {}),
      workspace: node.business?.workspaceName || node.workspaceName,
      workspace_id: node.business?.scope?.workspace_id,
      project_id: node.business?.project_id,
      project_name: node.business?.projectName,
      review_status: node.business?.review_status,
      publication_mode: node.business?.publication_mode,
      confirmed_at: node.business?.confirmed_at, confirmed_timestamp:node.business?.confirmed_timestamp,
      updated_at:node.business?.updated_at ?? (node.entry_type === 'profile' && node.ts ? new Date(node.ts).toISOString() : undefined)
    }))
    try { items.push(...this.sourceArchive.entries().filter(this.sourceVisibility())) }
    catch { unavailable.push('资料原件') }
    let records = [], relations = []
    try {
      records = items.map((item, index) => {
        const node = nodes[index]
        if (!node) {
          if (item.source_kind === 'chat_summary') return { ...item, text:this.sourceArchive.document(item.id).text }
          if (!this.relationSources.has(item.id)) {
            this.relationSources.set(item.id, this.sourceArchive.document(item.id).text)
            if (this.relationSources.size > 200) this.relationSources.delete(this.relationSources.keys().next().value)
          }
          return { ...item, text:this.relationSources.get(item.id) }
        }
        const { scope, task_id, delivery_kind } = node.business ?? {}
        return { ...item, text:node.relationText ?? node.text, concept_key:node.concept_key, scope:node.scope,
          ...(scope && task_id ? { archive_id:'source-archive:' + deliverySourceId(scope, task_id, delivery_kind) + ':v001' } : {}) }
      })
      relations = this.relations.edges(records)
    } catch { unavailable.push('记忆关联') }
    const knownEdges = new Set(edges.map(([from, to]) => JSON.stringify([from, to].sort())))
    for (const { from, to } of relations) {
      if (!knownEdges.has(JSON.stringify([from, to].sort()))) edges.push([from, to, 1])
    }
    return { items, edges, unavailable, sourceAnchors:latestSourceAnchors(items, relations),
      ...(includeRelations ? { records, relations } : {}) }
  }

  relationsAmong(hits) {
    const records = hits.flatMap(hit=>{
      if (hit.id?.startsWith('source-archive:')) {
        const document = this.sourceArchive.document(hit.id)
        return [{ ...hit,text:document.text }]
      }
      if (hit.id?.startsWith('business:')) {
        const [workspace,location] = JSON.parse(hit.id.slice(9))
        const rowId = location.startsWith('native/') ? JSON.stringify([workspace,location.slice(7)]) : location.slice(9)
        const row = this.database.memory(rowId)
        if (!row) return []
        const page = this.native.databasePage(row)
        const { project_id,context_id,workspace_id } = row
        const archive_id = page.task_id && workspace_id
          ? 'source-archive:'+deliverySourceId({workspace_id,project_id,context_id},page.task_id,page.delivery_kind)+':v001' : undefined
        return [{ ...hit,text:this.nativeSource(page),archive_id }]
      }
      const row = this.database.memory(hit.id)
      return row ? [{ ...hit,text:row.body }] : []
    })
    return this.relations.edges(records)
  }

  catalogUpdates(input, config) {
    const { scope, workspace_id, project_id, updated_after } = input
    const permitted = scope === 'global' && !workspace_id && !project_id || scope === 'personal' && !workspace_id && !project_id ||
      scope === 'workspace' && workspace_id && !project_id || scope === 'project' && workspace_id && project_id
    if (!permitted) throw new Error('请选择有效的记忆范围')
    if (workspace_id) this.workspace(workspace_id)
    if (project_id) this.overviewScopes({ workspace_id, project_id })
    if (updated_after && !Number.isFinite(Date.parse(updated_after))) throw new Error('更新时间无效')
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(input.limit) || 10)))
    if (this.database) return this.databaseUpdates({ scope, workspace_id,project_id,updated_after,limit })
    const { items, unavailable } = this.catalogOverview(config)
    const hits = items.filter(item=>{
      if (item.level === 'source' && item.source_kind !== 'chat_summary') return false
      if (scope === 'personal' && !['personal','personal_profile','personal_knowledge','ordinary'].includes(item.level) &&
        !(item.source_kind === 'chat_summary' && !item.workspace_id)) return false
      if (workspace_id && item.workspace_id !== workspace_id) return false
      if (project_id && (item.project_id !== project_id || item.level !== 'project')) return false
      const updated = item.updated_at ?? item.confirmed_timestamp ?? item.confirmed_at
      return Boolean(updated) && matchesUpdate(updated_after,updated)
    }).map(item=>({ ...item, updated_at:item.updated_at ?? item.confirmed_timestamp ?? item.confirmed_at }))
      .sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at) || a.id.localeCompare(b.id)).slice(0,limit)
    return { hits, unavailable }
  }

  databaseUpdates({ scope, workspace_id, project_id, updated_after, limit }) {
    const names = new Map()
    const projectNames = new Map()
    const currentSpace = new Map()
    const safeCutoff = updated_after ? new Date(updated_after).toISOString() : undefined
    const items = this.database.latest({
      ...(scope === 'personal' ? { owner_level:'personal' } : {}), workspace_id,project_id,updated_after:safeCutoff,limit:limit+32
    }).flatMap(row=>{
      if (!row.updated_at) return []
      const { id, record_id, owner_level, entry_type, workspace_id, project_id, title, updated_at } = row
      if (workspace_id && !names.has(workspace_id)) names.set(workspace_id,this.workspace(workspace_id).name)
      if (project_id && !projectNames.has(workspace_id)) projectNames.set(workspace_id,
        new Map(Object.entries(this.database.readRecord('workspace_state',workspace_id,'state')?.projects ?? {})
          .map(([projectId,project])=>[projectId,project.name])))
      if (owner_level === 'workspace') {
        if (!currentSpace.has(workspace_id)) currentSpace.set(workspace_id,
          new Set(this.native.overviewPages(workspace_id).filter(page=>page.level === 'company').map(page=>page.path)))
        if (!currentSpace.get(workspace_id).has('native/'+record_id)) return []
      }
      const level = entry_type === 'profile' ? 'personal_profile' : { personal:'personal', workspace:'company', project:'project' }[owner_level]
      const catalogId = entry_type === 'profile' ? id : 'business:' + JSON.stringify(
        [workspace_id ?? 'personal',(workspace_id ? 'native/' : 'personal/')+record_id])
      return [{ id:catalogId,owner_level,entry_type,workspace_id,project_id,title,updated_at,level,
        workspace:names.get(workspace_id),project_name:projectNames.get(workspace_id)?.get(project_id) }]
    })
    if (scope === 'global' || scope === 'personal') {
      const visible = this.sourceVisibility()
      for (const row of this.sourceArchive.entries()) {
        if (row.workspace_id || (row.level !== 'personal_knowledge' && row.source_kind !== 'chat_summary') ||
            !visible(row) || !matchesUpdate(updated_after,row.updated_at ?? row.confirmed_at)) continue
        items.push({ ...row,owner_level:'personal',entry_type:'memory',updated_at:row.updated_at ?? row.confirmed_at })
      }
    }
    return { hits:items.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at) || a.id.localeCompare(b.id)).slice(0,limit),unavailable:[] }
  }

  galaxies(items) {
    const bySpace = new Map()
    for (const item of items) {
      if (!['project', 'company'].includes(item.level) || !item.workspace_id) continue
      const rows = bySpace.get(item.workspace_id) ?? []
      rows.push(item)
      bySpace.set(item.workspace_id, rows)
    }
    const systems = this.workspaces().filter(space => space.workspace_id !== 'default').map(space => {
      const rows = bySpace.get(space.workspace_id) ?? []
      const projects = new Map(rows.filter(row => row.level === 'project' && row.project_id)
        .map(row => [row.project_id, { project_id:row.project_id, name:row.project_name || row.project_id }]))
      try {
        if (space.storage === 'native') {
          for (const { project_id, name } of this.management.projects(space.workspace_id).items) {
            projects.set(project_id, { project_id, name })
          }
        }
      } catch { /* 已载入的目录仍可浏览 */ }
      let last_search_at
      try { last_search_at = this.configRecord('workspace-search-activity', space.workspace_id)?.last_search_at }
      catch { /* 尚无可用的空间检索记录 */ }
      let last_updated_at
      for (const row of rows) {
        const updated = row.updated_at ?? row.confirmed_timestamp ?? row.confirmed_at
        if (updated && (!last_updated_at || updated > last_updated_at)) last_updated_at = updated
      }
      return { workspace_id:space.workspace_id, name:space.name, last_search_at, last_updated_at,
        projects:[...projects.values()] }
    })
    const latest = field => systems.reduce((best, space) =>
      space[field] && (!best || space[field] > best[field]) ? space : best, null)?.workspace_id
    const updated = latest('last_updated_at')
    const searched = latest('last_search_at')
    const expanded = [...new Set([updated, searched].filter(Boolean))]
    if (!expanded.length && systems.length === 1) expanded.push(systems[0].workspace_id)
    return { systems, expanded, updated, searched }
  }

  sourceVisibility() {
    const accepted = new Map()
    return ({ id, workspace_id }) => {
      if (!id.startsWith('source-archive:D')) return true
      if (!workspace_id) return false
      if (!accepted.has(workspace_id)) {
        const { items } = this.native.load(workspace_id)
        accepted.set(workspace_id, new Set(items
          .filter(row => (row.level === 'project' || row.submission_source === 'workspace_import') &&
            row.status === 'confirmed' && row.task_id)
          .map(row => 'source-archive:' + deliverySourceId({
            workspace_id, project_id:row.project_id, context_id:row.context_id
          }, row.task_id, row.delivery_kind) + ':v001')))
      }
      return accepted.get(workspace_id).has(id)
    }
  }

  assertArchiveVisible(id) {
    if (!id?.startsWith('source-archive:D')) return
    const manifest = this.sourceArchive.manifest(id)
    if (!this.sourceVisibility()({ id, workspace_id:manifest.scope?.workspace_id })) {
      throw new Error('交付原件随待确认候选保留')
    }
  }

  memoryDocument(config,input) {
    const {id,scope,workspace_id,project_id,context_id} = input
    if ((!scope || scope==='global') && !workspace_id && !project_id && !context_id) return this.catalogSource(config,id)
    if (!['context','project'].includes(scope) || !workspace_id || !project_id ||
        (scope==='context')!==Boolean(context_id)) throw new Error('读取项目正文须明确空间、项目和目录范围')
    if (id.startsWith('source-archive:')) {
      if (input.path && input.path!==id) throw new Error('记忆编号与路径不一致')
      return this.source({...input,path:id})
    }
    let key
    try { key=JSON.parse(id.startsWith('business:') ? id.slice('business:'.length) : '') }
    catch { throw new Error('项目记忆编号无效') }
    if (!Array.isArray(key) || key.length!==2 || (key[0]!==workspace_id && key[0]!=='personal') || typeof key[1]!=='string' || !key[1]) {
      throw new Error('记忆编号与请求范围不一致')
    }
    if (input.path && input.path!==key[1]) throw new Error('记忆编号与路径不一致')
    return this.source({...input,path:key[1]})
  }

  catalogSource(config, id) {
    if (typeof id !== 'string' || !id || id.length > 1000) throw new Error('找不到这条记忆')
    if (id.startsWith('source-archive:')) {
      this.assertArchiveVisible(id)
      return this.sourceArchive.document(id)
    }
    const authored=this.database?.memory(id)
    if (authored?.entry_type==='profile' && authored.status==='published') return {text:authored.body}
    const { nodes } = this.diagram({ ...config, includePrimary: true, graphNodes: Infinity, maxEdges: 0 })
    const node = nodes.find(item => item.id === id)
    if (!node) throw new Error('找不到这条记忆')
    if (!node.business) return { text: node.text }
    const { text } = this.diagramSource(node.business)
    return { text, confirmation_ref: node.business.confirmation_ref,
      review_status: node.business.review_status, manual_revision:node.business.manual_revision, publication_mode: node.business.publication_mode,
      ...this.sourceArchive.deliveryDocument(node.business.scope, node.business.task_id, node.business.delivery_kind) }
  }

  diagramSource({ path, scope }) {
    const native = scope && path.startsWith('native/')
    if (scope && !native) return this.source({ ...scope, path, layered: true, include_personal: true })
    const pages = native ? this.native.overviewPages(scope.workspace_id) : this.native.personalPages()
    const page = pages.find(item => item.path === path)
    if (!page) throw new Error('找不到已确认的记忆')
    return { path, text: this.nativeSource(page) }
  }

  nativeSource(page) {
    const history = page.superseded_by ? '\n\n> 此口径已被替代，仅供历史复核。' : ''
    return '# ' + page.title + history + '\n\n## 适用范围\n\n' + page.scope + '\n\n## 口径\n\n' + page.definition
  }

  graph(input) {
    const { scope, pages } = this.resolve(input)
    const activePages = pages.filter(page => !page.superseded_by)
    const nodes = activePages.map(({ path, title, concept_key }) => ({ path, title, concept_key }))
    const groups = new Map()
    for (const page of activePages) {
      const group = groups.get(page.concept_key) ?? []
      group.push(page.path)
      groups.set(page.concept_key, group)
    }
    const edges = [...groups.values()].flatMap(group => group.slice(1).map(to =>
      ({ from: group[0], to, kind: 'same_concept' })))
    return { scope, nodes, edges }
  }

  source(input) {
    const resolved = this.resolve(input, { projectWide:true })
    const { scope, platform } = resolved
    const { pages } = this.layered(input, resolved)
    const page = pages.find(item => item.path === input.path)
    if (!page) throw new Error('原文不属于当前项目与上下文的可用记忆')
    if (page.level === 'personal_knowledge') {
      return { scope, path:page.path, archive_id:page.id, ...this.sourceArchive.document(page.id) }
    }
    if (resolved.native) {
      const original = { scope, path:page.path, text:this.nativeSource(page) }
      if (page.publication_mode === 'confirmed_workspace_import') {
        return { ...original, ...this.sourceArchive.deliveryDocument({
          workspace_id:scope.workspace_id, project_id:null, context_id:null
        }, page.task_id, page.delivery_kind) }
      }
      const origin = page.source_context_id
      if (page.level === 'project') {
        Object.assign(original, { source_context_id:origin, task_id:page.task_id, evidence_refs:page.evidence_refs })
        if (page.publication_mode === 'confirmed_import') {
          return { ...original, ...this.sourceArchive.deliveryDocument({ ...scope, context_id:null }, page.task_id, page.delivery_kind) }
        }
        if (origin !== scope.context_id) {
          const registration = this.projects(scope.workspace_id).find(item =>
            item.project_id === scope.project_id && item.context_id === origin)
          const evidence_status = registration?.connection === 'data-agent'
            ? 'origin_requires_authorization' : 'origin_unavailable'
          return { ...original, evidence_status }
        }
      }
      return { ...original, ...this.sourceArchive.deliveryDocument(scope, page.task_id, page.delivery_kind) }
    }
    if (page.level === 'company' || page.level === 'personal') return { scope, path: page.path, text: openShared(platform, page) }
    const originProject = page.origin_project_id ?? scope.project_id
    const file = path.join(platform, page.path)
    if (!samePath(fs.realpathSync(file), file)) throw new Error('原文不能重定向')
    const text = fs.readFileSync(file, 'utf8')
    const verified = markdownPage(text, page.path, originProject)
    if (!verified || (originProject === scope.project_id && !verified.context_ids.includes(scope.context_id)) ||
        !verified.context_ids.some(id => page.context_ids.includes(id))) throw new Error('原文已撤回或范围已变化')
    return { scope, path: page.path, text }
  }

  ordinaryDirectory(id) {
    this.workspace(id)
    if (id === 'default') throw new Error('默认空间由原有 NEBULA_DATA_DIR 配置')
    const directory = path.join(this.root, 'ordinary', id)
    fs.mkdirSync(directory, { recursive: true })
    if (!samePath(realDirectory(directory), directory)) throw new Error('普通记忆目录不能重定向')
    return directory
  }
}
