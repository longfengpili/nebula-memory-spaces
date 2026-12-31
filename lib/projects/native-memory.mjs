import {guardCapture} from '../decisions/intent.mjs'
import fs from 'node:fs'
import { formalUpdatedAt } from '../memory-database.mjs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const key = /^[A-Za-z0-9_-]{1,120}$/
const text = (value, name, max = 12000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(name + '无效')
  return value.trim()
}
const identifier = value => {
  if (typeof value !== 'string' || !key.test(value)) throw new Error('候选或任务标识无效')
  return value
}
const reference = value => {
  const ref = text(value, '证据引用', 500)
  if (/^[a-z]:|^[/\\]|[\r\n]/i.test(ref) || ref.split(/[/\\]/).includes('..')) {
    throw new Error('证据须为相对引用')
  }
  return ref
}
const now = () => new Date().toISOString()
const owns = (item, scope) => item.project_id === scope.project_id && item.context_id === scope.context_id
const registered = (item, scopes) => scopes.some(scope => owns(item, scope))
const active = item => item.status === 'confirmed' && !item.superseded_by
const normalized = value => value.normalize('NFKC').replace(/\s+/g, ' ').trim()

function deliveryKind(row) {
  if (row.delivery_kind) return row.delivery_kind
  if (row.review_ref?.startsWith('calculations/')) return 'calculation'
  if (row.review_ref?.startsWith('analysis-runs/')) return 'formal'
}

function conflictRows(state, row, projects) {
  return state.items.filter(item => item.level === 'project' && active(item) &&
    item.project_id === row.project_id && item.concept_key === row.concept_key &&
    (registered(item, projects) || item.publication_mode === 'confirmed_import' ||
      item.publication_mode==='profile_conversion' && !item.context_id) && normalized(item.definition) !== normalized(row.definition))
}

function conflictDetails(state, row, projects) {
  const conflicts = conflictRows(state, row, projects).map(item => ({
    id:item.id, title:item.title, scope:item.scope, definition:item.definition, context_id:item.context_id,
    directory_name:projects.find(context => owns(item, context))?.directory_name
  }))
  return { conflicts, replace_available:conflicts.length > 0 && conflicts.every(item => item.context_id === row.context_id) }
}

const dynamicScope = scope => scope === 'all_projects' || scope === 'all_products'
const hasIndependentTargets = row => ['workspace_import','profile_conversion'].includes(row.submission_source)
function companyApplies(row, state, projectId) {
  if (!dynamicScope(row.target_scope)) return row.targets.includes(projectId)
  return Object.hasOwn(state.projects ?? {}, projectId) &&
    (row.target_scope === 'all_projects' || state.types?.[projectId] === 'product')
}
export const candidateTargets = (row, state) => dynamicScope(row.target_scope)
  ? Object.keys(state.projects ?? {}).filter(id => companyApplies(row, state, id)).sort() : row.targets

function currentCompany(row, state, scopes) {
  if (row.promotion_sources?.length && !row.promotion_sources.every(id=>state.items.some(item=>item.id===id &&
      item.level==='project' && active(item) && (item.context_id ? registered(item,scopes) :
        Object.hasOwn(state.projects??{},item.project_id))))) return false
  if (hasIndependentTargets(row)) {
    return dynamicScope(row.target_scope) ||
      row.targets.length > 0 && row.targets.every(id => Object.hasOwn(state.projects ?? {}, id))
  }
  if (row.submission_source==='inspection_promotion') return Boolean(row.promotion_sources?.length)
  return row.sources.every(id => state.items.some(item => item.id === id && item.level === 'project' &&
    active(item) && (registered(item, scopes) || (row.promotion_sources??[]).includes(id) &&
      !item.context_id && Object.hasOwn(state.projects??{},item.project_id))))
}
function visible(item, scope, state) {
  if (item.level !== 'company') return owns(item, scope)
  return companyApplies(item, state, scope.project_id)
}

export class NativeMemory {
  constructor(root, write, database) {
    this.database = database
    this.root = root
    this.write = write
  }

  file(workspace) {
    return path.join(this.root, 'business-memory', workspace + '.json')
  }

  load(workspace, options) {
    let state
    if (this.database) state = this.database.business(workspace,options)
    else {
      const file = this.file(workspace)
      if (!fs.existsSync(file)) return { policies: {}, items: [], types: {}, links: [] }
      if (!fs.lstatSync(file).isFile()) throw new Error('业务记忆存储不能重定向')
      state = JSON.parse(fs.readFileSync(file, 'utf8'))
    }
    for (const item of state.items) {
      const review = item.reviews?.at(-1)
      if (item.level === 'company' && item.status === 'pending' && !item.superseded_by && review?.decision === 'FAIL') {
        Object.assign(item, {status:'review_failed',review_decided_at:review.at})
      }
    }
    return state
  }

  isCurrentWorkspaceMemory(row,state,scopes) {
    return currentCompany(row,state,scopes)
  }

  metadata(workspace) {
    return this.database ? this.database.businessMetadata(workspace) : this.load(workspace)
  }

  save(workspace, state) {
    if (this.database) return this.database.saveBusiness(workspace, state)
    return this.write(this.file(workspace), state, true)
  }

  importProject(scope, input, saveOriginal) {
    if (this.database && !this.database.db.isTransaction) return this.database.transaction(()=>this.importProject(scope, input, saveOriginal))
    const state = this.load(scope.workspace_id)
    const { project_id } = scope
    if (!Object.hasOwn(state.projects ?? {}, project_id)) throw new Error('目标项目未在此空间登记')
    const task_id = 'project-import-' + identifier(input.import_key)
    const confirmation_ref = text(input.confirmation_ref, '用户确认引用', 500)
    if (input.confirm !== true) throw new Error('项目导入需要明确确认')
    if (!Array.isArray(input.notes) || !input.notes.length || input.notes.length > 30) {
      throw new Error('项目导入须包含 1 至 30 条记忆')
    }
    const notes = input.notes.map(note => {
      if (note.reference_original !== undefined && typeof note.reference_original !== 'boolean') {
        throw new Error('原件引用标记无效')
      }
      return {
        concept_key:identifier(note.concept_key), title:text(note.title, '标题', 160),
        scope:text(note.scope, '适用范围', 500), definition:text(note.definition, '正文', 64 * 1024),
        reference_original:note.reference_original ?? true
      }
    })
    const keys = new Set(notes.map(note => note.concept_key))
    if (keys.size !== notes.length || !notes.some(note => note.reference_original)) {
      throw new Error('记忆标识须唯一且至少一条记忆须引用原件')
    }
    const previous = state.items.filter(row => row.project_id === project_id &&
      row.publication_mode === 'confirmed_import' && row.task_id === task_id)
    if (previous.length) {
      const content = previous.map(({ concept_key, title, scope, definition, reference_original }) =>
        ({ concept_key, title, scope, definition, reference_original }))
      if (!isDeepStrictEqual(content, notes)) throw new Error('此导入批次已经登记，记忆正文不同')
      return { added:0, ids:previous.map(row => row.id), archive_id:saveOriginal(task_id) }
    }
    for (const row of state.items) {
      if (row.project_id === project_id && row.level === 'project' && active(row) && keys.has(row.concept_key)) {
        throw new Error('已有同标识的正式记忆，请先核对：' + row.concept_key)
      }
    }
    const archive_id = saveOriginal(task_id)
    const confirmed_at = now()
    const items = notes.map(note => ({
      ...note, id:randomUUID(), project_id, context_id:null, task_id, confirmation_ref,
      created_at:confirmed_at, confirmed_at, level:'project', status:'confirmed',
      submission_source:'project_import', publication_mode:'confirmed_import'
    }))
    state.items.push(...items)
    this.save(scope.workspace_id, state)
    return { added:items.length, ids:items.map(row => row.id), archive_id }
  }

  importWorkspaceCandidate(scope, input, saveOriginal) {
    if (this.database && !this.database.db.isTransaction) return this.database.transaction(()=>
      this.importWorkspaceCandidate(scope, input, saveOriginal))
    const state = this.load(scope.workspace_id)
    const task_id = 'workspace-import-' + identifier(input.import_key)
    const targetScope = input.target_scope ?? 'selected_projects'
    const dynamic = dynamicScope(targetScope)
    if (!dynamic && targetScope !== 'selected_projects') throw new Error('空间候选适用范围无效')
    if (dynamic && input.targets !== undefined) throw new Error('空间动态范围无需指定项目')
    if (!dynamic && (!Array.isArray(input.targets) || !input.targets.length ||
        input.targets.length > 100 || input.targets.some(id => typeof id !== 'string' ||
          !Object.hasOwn(state.projects ?? {}, id)))) {
      throw new Error('适用项目须已在此空间登记')
    }
    const draft = {
      task_id, concept_key:identifier(input.concept_key),
      ...(dynamic ? { target_scope:targetScope } : { targets:[...new Set(input.targets)].sort() }),
      title:text(input.title, '标题', 160), scope:text(input.scope, '适用范围', 500),
      definition:text(input.definition, '候选正文'), proposer:text(input.proposer, '编纂者', 300),
      source_sha256:text(input.original?.sha256, '原件校验值', 64),
      ...(input.supersedes_id !== undefined ? { supersedes_id:identifier(input.supersedes_id) } : {})
    }
    const previous = state.items.find(row => row.submission_source === 'workspace_import' && row.task_id === task_id)
    if (previous && !isDeepStrictEqual(draft, Object.fromEntries(
      Object.keys(draft).map(key => [key, previous[key]])
    ))) throw new Error('此候选已登记，修改后请以新批次送审')
    let superseded
    if (!previous && draft.supersedes_id) {
      superseded = state.items.find(row => row.id === draft.supersedes_id &&
        owns(row, scope) && row.submission_source === 'workspace_import')
      if (!['pending','review_failed'].includes(superseded?.status)) throw new Error('只能替换待审核或未通过的空间候选')
      if (superseded.concept_key !== draft.concept_key) throw new Error('只能替换同一概念的空间候选')
    }
    const archive_id = saveOriginal(task_id)
    if (previous) return { id:previous.id, status:previous.status, archive_id }
    const row = {
      ...draft, id:randomUUID(), ...scope, level:'company', status:'pending', created_at:now(),
      submission_source:'workspace_import', sources:[], reviews:[]
    }
    if (superseded) Object.assign(superseded, { status:'superseded', superseded_by:row.id, superseded_at:row.created_at })
    state.items.push(row)
    this.save(scope.workspace_id, state)
    return { id:row.id, status:row.status, archive_id }
  }

  authorize(state, projectId, reference) {
    const authorization_ref = text(reference, '用户授权引用', 500)
    const policy = state.policies[projectId]
    if (policy?.enabled) return policy
    return state.policies[projectId] = { enabled:true, authorization_ref, at:now() }
  }

  revoke(state, projectId) {
    return state.policies[projectId] = { ...state.policies[projectId], enabled:false, revoked_at:now() }
  }

  setProjectType(state,project_id,project_type) {
    if (!['product','scene'].includes(project_type)) throw new Error('项目类型无效')
    const previous = state.types[project_id]
    if (previous && previous !== project_type && state.links.some(link=>
      link.product_id===project_id || link.scene_id===project_id)) throw new Error('已有项目关联，须先处理关联')
    state.types[project_id] = project_type
    return {project_type}
  }

  captureAuthorization(state,{project_id,context_id}) {
    const project = state.policies[project_id]
    const local = state.capture_authorizations?.[project_id]?.[context_id]
    return {...(local ?? project),project_enabled:project?.enabled === true,
      binding_enabled:local?.enabled ?? null,mode:local ? 'override' : 'inherited',
      enabled:project?.enabled === true && (local?.enabled ?? true)}
  }

  setCaptureAuthorization(state,scope,enabled,reference) {
    const {project_id,context_id} = scope
    const value = enabled ? {enabled,authorization_ref:text(reference,'用户授权引用',500),at:now()}
      : {enabled,revoked_at:now()}
    state.capture_authorizations ??= {}
    const contexts = state.capture_authorizations[project_id] ??= {}
    if (contexts[context_id]?.enabled !== enabled) contexts[context_id] = value
    return this.captureAuthorization(state,scope)
  }

  run(action, scope, args, projects, beforeSave) {
    if (this.database && !this.database.db.isTransaction && !['policy', 'candidates', 'history'].includes(action)) {
      return this.database.transaction(()=>this.run(action, scope, args, projects, beforeSave))
    }
    const state = this.load(scope.workspace_id)
    const policy = this.captureAuthorization(state,scope)
    const conflicts = item => item.submission_source === 'mcp'
      ? conflictRows(state, item, projects).length > 0 : item.requires_conflict_review
    if (['confirm', 'resolve-conflict'].includes(action)) {
      const item = state.items.find(row => row.id === args.id && owns(row, scope))
      if (item?.submission_source === 'mcp' && item.status === 'pending') {
        if (!policy.enabled) throw new Error('项目未授权收录')
        item.requires_conflict_review = conflicts(item)
      }
    }
    const handlers = {
      policy: () => this.database ? { ...policy, receipt_version:1,accepted_usage_evidence:true } : policy,
      authorize: () => this.setCaptureAuthorization(state,scope,true,args.authorization_ref),
      revoke: () => this.setCaptureAuthorization(state,scope,false),
      candidates: () => ({
        items: state.items.filter(item => owns(item, scope) && item.status === 'pending')
          .map(item => conflicts(item) ? { ...item, requires_conflict_review:true, ...conflictDetails(state, item, projects) }
            : { ...item, requires_conflict_review:false,
              ...(dynamicScope(item.target_scope) ? { targets:candidateTargets(item, state) } : {}) })
      }),
      history: () => ({
        items: state.items.filter(item => owns(item, scope))
      }),
      capture: () => this.capture(state, scope, args, policy, projects),
      'submit-note': () => this.submitNote(state, scope, args, policy, projects),
      confirm: () => this.confirm(state, scope, args),
      'resolve-conflict': () => this.resolveConflict(state, scope, args, projects),
      propose: () => this.propose(state, scope, args, projects),
      review: () => this.review(state, scope, args, projects, 'api'),
      'review-from-panel': () => this.review(state, scope, args, projects, 'web'),
      promote: () => this.promote(state, scope, args, projects),
      'project-type': () => this.setProjectType(state,scope.project_id,args.project_type),
      link: () => this.link(state, scope, args, projects)
    }
    if (!Object.hasOwn(handlers, action)) throw new Error('未知业务记忆操作')
    const result = handlers[action]()
    if (!['policy', 'candidates', 'history'].includes(action)) {
      beforeSave?.(result)
      this.save(scope.workspace_id, state)
    }
    if (action === 'promote' && result.level === 'personal') {
      // Keep only the approved portable content in the personal library. A retry completes either write.
      const { id, title, definition, concept_key, confirmed_at } = result
      const portable = { id, title, definition, concept_key, confirmed_at, scope: result.scope, level: 'personal' }
      if (this.database) this.database.putPersonalKnowledge(portable)
      else this.write(path.join(this.root, 'native-personal', id + '.json'), portable, true)
    }
    return result
  }

  capture(state, scope, args, policy, projects) {
    if (!policy.enabled) throw new Error('项目未授权自动收录')
    if (!Array.isArray(args.items) || args.items.length > 50) throw new Error('候选批次无效')
    let added = 0
    let published = 0
    const pending_conflicts = []
    const capturedRows = []
    for (const row of args.items) {
      if (!row || !owns(row, scope) || !['self_checked', 'independent_reviewed'].includes(row.review_status)) {
        throw new Error('候选范围或证据状态无效')
      }
      if (!Array.isArray(row.evidence_refs) || !row.evidence_refs.length || row.evidence_refs.length > 30) {
        throw new Error('缺少候选证据')
      }
      const candidate = {
        project_id: scope.project_id, context_id: scope.context_id,
        task_id: identifier(row.task_id), concept_key: identifier(row.concept_key),
        scope: text(row.scope, '适用范围'), definition: text(row.definition, '定义'),
        review_status: row.review_status, review_ref: reference(row.review_ref),
        evidence_refs: row.evidence_refs.map(reference)
      }
      const existing = state.items.find(item => item.level === 'project' && owns(item, scope) &&
        item.task_id === candidate.task_id && item.concept_key === candidate.concept_key &&
        (args.receipt_version === 1 ? deliveryKind(item) === args.kind :
          !item.delivery_kind || item.delivery_kind === args.kind))
      if (existing) {
        if (!isDeepStrictEqual(candidate, Object.fromEntries(Object.keys(candidate).map(name => [name, existing[name]])))) {
          throw new Error('同一交付候选内容冲突，请使用新的修订任务')
        }
        capturedRows.push(existing)
        if (active(existing)) published += 1
        if (existing.status === 'pending' && existing.requires_conflict_review) {
          pending_conflicts.push({ id:existing.id, concept_key:existing.concept_key })
        }
        continue
      }
      guardCapture(candidate)
      const at = now()
      const entry = { ...candidate, id:randomUUID(), title:candidate.concept_key, level:'project', created_at:at }
      if (conflictRows(state, entry, projects).length) {
        Object.assign(entry, { status:'pending', requires_conflict_review:true })
        pending_conflicts.push({ id:entry.id, concept_key:entry.concept_key })
      } else {
        Object.assign(entry, { status:'confirmed', confirmed_at:at, publication_mode:'automatic_delivery',
          confirmation_ref:policy.authorization_ref })
        published += 1
      }
      if (args.receipt_version === 1) entry.delivery_kind = args.kind
      capturedRows.push(entry)
      state.items.push(entry)
      added += 1
    }
    return { added, existing:args.items.length - added, published,
      ...(args.receipt_version === 1 ? { capturedRows } : {}),
      ...(pending_conflicts.length ? { pending_conflicts } : {}) }
  }

  submitNote(state, scope, args, policy, projects) {
    if (!policy.enabled) throw new Error('项目未授权收录')
    const note = {
      project_id:scope.project_id, context_id:scope.context_id,
      title:text(args.title, '标题', 160), concept_key:identifier(args.concept_key),
      scope:text(args.applicability, '适用范围'), definition:text(args.text, '正文')
    }
    const existing = state.items.find(item => item.submission_source === 'mcp' &&
      (item.status === 'pending' || active(item)) && owns(item, scope) &&
      item.concept_key === note.concept_key && item.scope === note.scope && item.definition === note.definition)
    if (existing) return existing
    const row = { ...note, id:randomUUID(), level:'project', status:'pending',
      submission_source:'mcp', evidence_refs:[], created_at:now() }
    if (conflictRows(state, row, projects).length) row.requires_conflict_review = true
    state.items.push(row)
    return row
  }

  pending(state, scope, args, project) {
    const row = state.items.find(item => item.id === args.id && owns(item, scope))
    if (!row || (row.level === 'project') !== project) throw new Error('候选不属于当前操作范围')
    return row
  }

  confirm(state, scope, args) {
    const row = this.pending(state, scope, args, true)
    if (row.requires_conflict_review) throw new Error('冲突候选需明确选择并存、替代或不收录')
    const confirmation_ref = text(args.confirmation_ref, '确认依据', 500)
    if (args.decision === 'reject') {
      if (row.status === 'rejected' && row.confirmation_ref === confirmation_ref) return row
      if (row.status !== 'pending') throw new Error('候选已经处理')
      return Object.assign(row,{ status:'rejected',confirmation_ref,review_decided_at:now() })
    }
    if (args.decision !== undefined) throw new Error('候选处理方式无效')
    const title = text(args.title, '标题', 160)
    if (row.status === 'confirmed') {
      if (row.title !== title || row.confirmation_ref !== confirmation_ref) throw new Error('候选已经确认')
      return row
    }
    if (row.status !== 'pending') throw new Error('候选已经处理')
    return Object.assign(row, { title, confirmation_ref, status: 'confirmed', confirmed_at: now() })
  }

  resolveConflict(state, scope, args, projects) {
    const row = this.pending(state, scope, args, true)
    const { decision } = args
    if (!row.requires_conflict_review || !['coexist', 'replace', 'reject'].includes(decision)) {
      throw new Error('请选择冲突候选及处理方式')
    }
    const confirmation_ref = text(args.confirmation_ref, '确认依据', 500)
    const title = decision === 'reject' ? row.title : text(args.title, '标题', 160)
    if (row.status !== 'pending') {
      if (row.conflict_decision === decision && row.confirmation_ref === confirmation_ref && row.title === title) return row
      throw new Error('本条冲突已处理')
    }
    const current = conflictRows(state, row, projects)
    const expected = args.expected_conflict_ids
    if (decision !== 'reject' && (!Array.isArray(expected) || !expected.every(id => typeof id === 'string') ||
        !isDeepStrictEqual([...new Set(expected)].sort(), current.map(item => item.id).sort()))) {
      throw new Error('发生冲突的现行口径已变化，请刷新候选后再确认')
    }
    if (decision === 'replace' && (!current.length || current.some(item => !owns(item, scope)))) {
      throw new Error('只能替代当前业务目录内的现行口径')
    }
    const at = now()
    for (const earlier of decision === 'replace' ? current : []) {
      Object.assign(earlier, { superseded_by:row.id, superseded_at:at })
    }
    return Object.assign(row, { status:decision === 'reject' ? 'rejected' : 'confirmed',
      conflict_decision:decision, conflict_ids:current.map(item => item.id),
      conflict_resolved_at:at, title, confirmation_ref,
      ...(decision === 'reject' ? {} : { confirmed_at:at, publication_mode:'conflict_review' }) })
  }

  propose(state, scope, args, projects) {
    const { level } = args
    if (!['company', 'personal'].includes(level) || !Array.isArray(args.sources) ||
        !args.sources.length || args.sources.length > 30) throw new Error('升级来源无效')
    const sources = [...new Set(args.sources)].map(id =>
      state.items.find(item => item.id === id && active(item) &&
        item.level === (level === 'company' ? 'project' : 'company') &&
        (level === 'company' ? registered(item, projects) : visible(item, scope, state) && currentCompany(item, state, projects))))
    if (sources.some(item => !item)) throw new Error('升级只能引用本公司已确认的上一级来源')
    const head = sources[0]
    if (level === 'company' && (!sources.some(item => owns(item, scope)) ||
        sources.some(item => item.concept_key !== head.concept_key || item.definition !== head.definition))) {
      throw new Error('公司升级须引用当前上下文及同口径来源')
    }
    const row = {
      id: randomUUID(), project_id: scope.project_id, context_id: scope.context_id, status: 'pending',
      level, concept_key: head.concept_key, sources: sources.map(item => item.id), reviews: [], created_at: now(),
      title: text(args.title, '标题', 160), scope: text(args.scope, '适用范围'),
      definition: text(args.definition, '定义'), proposer: text(args.proposer, '编纂者', 300)
    }
    if (level === 'company') {
      if (!Array.isArray(args.targets) || !args.targets.includes(scope.project_id) ||
          args.targets.some(id => !projects.some(project => project.project_id === id))) throw new Error('空间记忆适用范围必须是当前空间已登记的项目')
      row.targets = [...new Set(args.targets)]
      if (new Set(sources.map(item => item.project_id)).size < 2) {
        row.authority_ref = text(args.authority_ref, '公司权威来源', 500)
      }
      if (args.supersedes_id !== undefined) {
        const id = identifier(args.supersedes_id)
        const prior = state.items.find(item=>item.id===id && item.level==='company' && owns(item, scope))
        if (!['pending','review_failed'].includes(prior?.status)) throw new Error('只能替换当前项目待审核或未通过的空间候选')
        if (prior.concept_key !== row.concept_key) throw new Error('只能替换同一概念的空间候选')
        row.supersedes_id = prior.id
        Object.assign(prior, {status:'superseded',superseded_by:row.id,superseded_at:row.created_at})
      }
    } else {
      for (const value of [row.title, row.scope, row.definition]) {
        if (/\b(?:https?:|file:)|[a-z]:[/\\]|\\\\|\b(?:P\d+|C\d+)\b/i.test(value)) {
          throw new Error('个人提炼须去除内部标识、路径和链接')
        }
      }
      row.concept_key = 'method-' + row.id
    }
    state.items.push(row)
    return row
  }

  review(state, scope, args, projects, channel) {
    const row = this.pending(state, scope, args, false)
    if (row.level !== 'company') throw new Error('只能审核空间候选')
    const {decision} = args
    if (!['PASS', 'FAIL'].includes(decision)) throw new Error('审核结论无效')
    const evidence_ref = decision === 'FAIL' || args.evidence_ref !== undefined
      ? text(args.evidence_ref, decision === 'FAIL' ? '不通过原因' : '审核依据', 500) : undefined
    const confirmation_ref = evidence_ref ?? (channel === 'web' ? '网页手动审核通过' : 'API 审核通过')
    const previous = row.reviews.at(-1)
    if (decision === 'PASS' && row.status === 'confirmed' && row.confirmation_ref === confirmation_ref &&
        previous?.decision === decision && previous.channel === channel && previous.evidence_ref === evidence_ref) return row
    if (row.status === 'review_failed') {
      if (decision === 'FAIL' && previous?.channel === channel && previous.evidence_ref === evidence_ref) return row
      throw new Error('空间候选审核未通过，请修订后重新送审')
    }
    if (row.status !== 'pending') throw new Error('只能审核待发布的空间候选')
    const at = now()
    row.reviews.push({channel,decision,at,...(evidence_ref ? {evidence_ref} : {})})
    if (decision === 'PASS') return this.promote(state, scope, {...args,confirmation_ref},projects)
    return Object.assign(row,{status:'review_failed',review_decided_at:at})
  }

  promote(state, scope, args, projects) {
    const row = this.pending(state, scope, args, false)
    const confirmation_ref = text(args.confirmation_ref, '确认依据', 500)
    if (row.status === 'confirmed') {
      if (row.confirmation_ref !== confirmation_ref) throw new Error('候选已经发布')
      return row
    }
    if (row.status !== 'pending') throw new Error('只能发布待发布的候选')
    if (row.level === 'company') {
      if (!currentCompany(row, state, projects) || (row.submission_source !== 'workspace_import' &&
          row.targets.some(id => !projects.some(project => project.project_id === id)))) {
        throw new Error('公司记忆的来源或适用范围发生变化，请重新送审')
      }
      if (row.reviews.at(-1)?.decision !== 'PASS') throw new Error('缺少审核通过记录')
    } else {
      if (args.portable !== true) throw new Error('缺少跨公司保留授权')
      if (!row.sources.every(id => state.items.some(item => item.id === id && item.status === 'confirmed' &&
        visible(item, scope, state) && currentCompany(item, state, projects)))) {
        throw new Error('公司来源需要重新审核')
      }
    }
    return Object.assign(row, { status: 'confirmed', confirmation_ref, confirmed_at: now(),
      ...(row.submission_source === 'workspace_import' ? { publication_mode:'confirmed_workspace_import' } : {}) })
  }

  link(state, scope, args, projects) {
    const scene_id = args.scene_id
    if (state.types[scope.project_id] !== 'product' || state.types[scene_id] !== 'scene' ||
        !projects.some(project => project.project_id === scene_id)) throw new Error('只可关联本公司的产品和场景')
    const item = {
      product_id: scope.project_id, product_context_id: scope.context_id, scene_id,
      source_id: args.source_id ?? null
    }
    if (item.source_id && !state.items.some(row => row.id === item.source_id &&
        row.project_id === scene_id && active(row) && row.level === 'project' && registered(row, projects))) {
      throw new Error('须选择场景的已确认原文')
    }
    if (!state.links.some(row => isDeepStrictEqual(row, item))) state.links.push(item)
    return item
  }

  databasePage(row) {
    const record = Object.defineProperty({ ...row.record,title:row.title,definition:row.body },formalUpdatedAt,{ value:row.updated_at })
    return this.page(record)
  }

  page(row, linked = false) {
    const personal = row.level === 'personal'
    const updated_at = row[formalUpdatedAt]
    return {
      path: (personal ? 'personal/' : 'native/') + row.id,
      title: row.title, definition: row.definition, concept_key: row.concept_key, scope: row.scope,
      level: linked ? 'linked_scene' : row.level,
      ...(personal ? {} : { origin_project_id: row.project_id, context_ids: [row.context_id] }),
      confirmed_at: row.confirmed_at.slice(0, 10), confirmed_timestamp: row.confirmed_at, ...(updated_at ? { updated_at } : {}),
      confirmation_ref: personal ? '' : row.confirmation_ref,
      ...(row.delivery_kind ? { delivery_kind:row.delivery_kind } : {}),
      ...(row.manual_revision ? { manual_revision:row.manual_revision } : {}),
      ...(row.review_status ? { review_status: row.review_status } : {}),
      ...(row.publication_mode ? { publication_mode: row.publication_mode } : {}),
      ...(row.task_id && row.reference_original !== false ? { task_id:row.task_id } : {}),
      ...(row.superseded_by ? { superseded_by:row.superseded_by } : {}),
      source_ids: personal ? [] : [...new Set([...(row.sources??[]),...(row.supplementary_sources??[])])],
      evidence_refs: row.evidence_refs ?? [], aliases: [], versions: [], project_profile: false
    }
  }

  projectPages(scope, { projectWide = false } = {}) {
    const rows = this.database ? this.database.recordsInProject(scope.workspace_id,scope.project_id,scope.context_id,projectWide)
      : this.load(scope.workspace_id).items
    return rows.filter(row => row.status === 'confirmed' && row.level === 'project' && row.project_id === scope.project_id &&
        (projectWide || row.context_id === scope.context_id) &&
        (row.submission_source !== 'profile_conversion' || !scope.context_id || !row.context_id || row.context_id === scope.context_id))
      .map(row => ({ ...this.page(row), source_context_id:row.context_id }))
  }

  overviewPages(workspace_id,project_id,{ withBody = true, include } = {}) {
    const deferred = this.database && withBody && include
    if (deferred && !this.database.db.isTransaction) {
      return this.database.transaction(()=>this.overviewPages(workspace_id,project_id,{withBody,include}),{readOnly:true})
    }
    const projection = {withBody:withBody && !deferred}
    const focused = this.database && project_id
    const state = focused ? this.metadata(workspace_id) : this.load(workspace_id,projection)
    const items = focused ? [...this.database.recordsInProject(workspace_id,project_id,null,true,projection),
      ...this.database.workspaceLevelEntries(workspace_id,projection)] : state.items
    const historical = new Set(focused ? this.database.supersededIds(workspace_id)
      : items.filter(row=>row.superseded_by).map(row=>row.id))
    let promotionState,bindings
    const available=row=>{
      if (row.promotion_sources?.length) {
        promotionState??=focused ? this.load(workspace_id,{withBody:false}) : state
        bindings??=this.database?.relationMaintenance?.aiBindings({workspaces:new Set([workspace_id])}) ?? []
        return currentCompany(row,promotionState,bindings)
      }
      return currentCompany(row,state,[])
    }
    const pages = items.filter(row => active(row) && (row.level === 'project' ||
      (row.level === 'company' && (row.promotion_sources?.length || hasIndependentTargets(row) ? available(row) :
        !(row.sources ?? []).some(id => historical.has(id))))))
      .map(row => ({ ...this.page(row),
        ...(hasIndependentTargets(row) || row.submission_source === 'inspection_promotion' ? { targets:candidateTargets(row, state) } : {}) }))
    const selected = include ? pages.filter(include) : pages
    if (deferred) {
      const bodyIds = selected.map(page=>page.path.slice('native/'.length))
      const bodies = this.database.workspaceBodies(workspace_id,bodyIds)
      selected.forEach((page,index)=>{ page.definition = bodies.get(bodyIds[index]) })
    }
    return selected
  }

  personalPages() {
    if (this.database) return this.database.personalKnowledge().map(row=>this.page(row))
    const directory = path.join(this.root, 'native-personal')
    if (!fs.existsSync(directory)) return []
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter(file => file.isFile() && /^[0-9a-f-]{36}\.json$/.test(file.name))
      .map(file => this.page(JSON.parse(fs.readFileSync(path.join(directory, file.name), 'utf8'))))
  }

  workspaceProfilePages(workspaceId, projectId, validScopes) {
    if (this.database && !this.database.db.isTransaction) {
      return this.database.transaction(()=>this.workspaceProfilePages(workspaceId,projectId,validScopes),{readOnly:true})
    }
    const state = this.database ? this.metadata(workspaceId) : this.load(workspaceId)
    const candidates = this.database ? this.database.workspaceLevelEntries(workspaceId) : state.items
    const eligible = candidates.filter(row => row.level === 'company' && active(row) &&
      (!projectId || companyApplies(row, state, projectId)))
    if (this.database) {
      const sourceIds = new Set(eligible.flatMap(row => [...(row.sources ?? []),...(row.promotion_sources ?? [])]))
      state.items = this.database.workspaceProjectSources(workspaceId,sourceIds)
    }
    return eligible.filter(row=>currentCompany(row,state,validScopes))
      .map(row => ({ ...this.page(row),
        target_scope:row.target_scope, targets:candidateTargets(row, state) }))
  }

  sharedPages(scope, personal, validScopes) {
    if (this.database && !this.database.db.isTransaction) {
      // The visibility check and the selected bodies must use the same SQLite snapshot.
      return this.database.transaction(()=>this.sharedPages(scope,personal,validScopes),{readOnly:true})
    }
    const state = this.load(scope.workspace_id,{withBody:false})
    const eligible = new Set(state.links.filter(link => link.product_id === scope.project_id &&
      link.product_context_id === scope.context_id).map(link => link.source_id))
    const company = state.items.filter(row => row.status === 'confirmed' && row.level === 'company' && visible(row, scope, state))
    const scenes = state.items.filter(row => active(row) && row.level === 'project' && eligible.has(row.id) &&
      validScopes.some(scope => owns(row, scope)))
    const current = company.filter(row => currentCompany(row, state, validScopes))
    if (this.database) {
      const selected = [...scenes,...current]
      const bodies = this.database.workspaceBodies(scope.workspace_id,selected.map(row=>row.id))
      for (const row of selected) row.definition = bodies.get(row.id)
    }
    return {
      pages: [...scenes.map(row => this.page(row,true)), ...current.map(row => this.page(row)),
        ...(personal ? this.personalPages() : [])],
      review: company.filter(row => !current.includes(row)).map(row => ({
        level: 'company', concept_key: row.concept_key, path: 'native/' + row.id
      }))
    }
  }
}
