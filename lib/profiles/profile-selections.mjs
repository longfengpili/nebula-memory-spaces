import {usagePolicy} from '../decisions/context.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const profileRevision = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const legacyProfileRevision = Symbol('legacyProfileRevision')
export const profileId = (workspace, memoryPath) => 'business:' + JSON.stringify([workspace, memoryPath])

export function profileSourceSnapshot(item, at) {
  return { title:item.title,body:item.definition,scope:item.scope,versions:item.source?.versions ?? item.versions ?? [],
    target_scope:item.target_scope,targets:item.targets,validity:item.validity,revision:item.source?.revision,
    revision_number:item.source?.revision_number,at };
}

export function referenceProfileRevision(record) {
  if (!record || !(record.enabled || record.project_profile || record.selected_snapshot || record.profile_history?.length)) return {}
  return {...(record.usage_policy?{usage_policy:record.usage_policy}:{}),revision_number:1+(record.profile_history?.length ?? 0),
    revision_at:record.changed_at ?? record.profile_changed_at ?? record.selected_snapshot?.at}
}

// Each selection keeps the snapshots that were actually confirmed, including the disabled state.
export function priorProfileSelections(previous) {
  if (!previous) return []
  const snapshot = previous.selected_snapshot ?? {}
  return [{usage_policy:previous.usage_policy,title:snapshot.title ?? previous.title,text:snapshot.body,
    revision:previous.selected_revision ?? previous.revision,enabled:previous.enabled ?? previous.project_profile,
    at:previous.changed_at ?? previous.profile_changed_at ?? snapshot.at,
    confirmation_ref:previous.confirmation_ref,source_revision_number:snapshot.revision_number},...(previous.profile_history ?? [])]
}

export class ProfileSelections {
  constructor(root, write, database) {
    this.database = database
    this.root = path.join(root, 'metadata', 'profiles')
    this.write = write
  }

  directory(kind, workspace) {
    return kind === 'personal' ? path.join(this.root, 'personal') : path.join(this.root, 'workspaces', workspace)
  }

  read(kind, workspace, includeInactive = false) {
    if (this.database) return new Map(this.database.records('profile_selections',kind === 'personal'?'personal':workspace)
      .filter(([, item])=>includeInactive || item.enabled))
    const directory = this.directory(kind, workspace)
    if (!fs.existsSync(directory)) return new Map()
    const entries = new Map()
    for (const file of fs.readdirSync(directory, { withFileTypes:true })) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.json$/.test(file.name)) continue
      const record = JSON.parse(fs.readFileSync(path.join(directory, file.name), 'utf8'))
      if (profileRevision(record.id) + '.json' !== file.name) throw new Error('画像登记编号无效')
      if (includeInactive || record.enabled) entries.set(record.id, record)
    }
    return entries
  }

  set(kind, workspace, item, { id, enabled, confirmation_ref, usage_policy }) {
    if (typeof enabled !== 'boolean' || typeof id !== 'string' || !id || id.length > 1000) {
      throw new Error('画像标记无效')
    }
    if (enabled && !item) throw new Error('只能选择当前有效的同范围记忆作为画像')
    if (kind === 'workspace' &&
        (typeof confirmation_ref !== 'string' || !confirmation_ref.trim() || confirmation_ref.length > 500)) {
      throw new Error('请填写空间画像确认依据')
    }
    const previous = this.read(kind, workspace, true).get(id)
    const policy=usage_policy===undefined ? previous?.usage_policy : usagePolicy(usage_policy)
    if (JSON.stringify(policy)===JSON.stringify(previous?.usage_policy) && previous?.enabled === enabled && previous.confirmation_ref === confirmation_ref &&
        (!enabled || previous.revision === item.source.revision)) return {id,enabled}
    const changed_at = new Date().toISOString()
    const selected_snapshot = enabled && (kind === 'workspace' || item?.memory_reference) ? profileSourceSnapshot(item,changed_at) : previous?.selected_snapshot ??
      (!enabled && previous?.enabled && !item ? {title:previous.title,revision:previous.revision,at:previous.changed_at} : undefined)
    const record = { id, enabled, usage_policy:policy, title:item?.title ?? previous?.title, revision:enabled ? item.source.revision : previous?.revision,
      selected_snapshot, confirmation_ref, changed_at, profile_history:priorProfileSelections(previous) }
    if (this.database) this.database.writeRecord('profile_selections',kind === 'personal'?'personal':workspace,id,record)
    else this.write(path.join(this.directory(kind, workspace), profileRevision(id) + '.json'), record, true)
    return { id, enabled }
  }

  resolve(kind, workspace, available, manage = false) {
    const selections = this.read(kind, workspace, manage)
    const entries = available.map(item => {
      const selection = selections.get(item.id)
      selections.delete(item.id)
      const enabled = Boolean(selection?.enabled)
      return { ...item, ...(!item.authored ? referenceProfileRevision(selection) : {}), selected:enabled,
        ...(enabled ? { source:{ ...item.source, selection:{
          confirmation_ref:selection.confirmation_ref, changed_at:selection.changed_at } } } : {}),
        ...(manage && selection?.selected_snapshot ? { selected_snapshot:selection.selected_snapshot } : {}),
        state:enabled && selection.revision !== item.source.revision &&
          (selection.selected_snapshot || selection.revision !== item.source[legacyProfileRevision]) ? 'stale' : 'eligible' }
    })
    for (const selection of selections.values()) {
      if (selection.enabled || manage && selection.selected_snapshot) entries.push({
        id:selection.id,title:selection.title,selected:selection.enabled,state:selection.enabled?'stale':'ineligible',
        ...referenceProfileRevision(selection),
        ...(manage && selection.selected_snapshot ? { selected_snapshot:selection.selected_snapshot } : {}) })
    }
    return {
      entries, items:entries.filter(item => item.selected && item.state === 'eligible')
        .map(({selected_snapshot,...item})=>item).sort(compareProfiles),
      conflicts:[]
    }
  }
}

const compareProfiles = (a, b) =>
  (a.concept_key ?? a.title).localeCompare(b.concept_key ?? b.title) || a.id.localeCompare(b.id)

export function mergeBusinessProfiles(workspace, project) {
  const blocked = new Map()
  for (const conflict of [...workspace.conflicts, ...project.conflicts]) {
    const variants = blocked.get(conflict.concept_key) ?? new Map()
    for (const item of conflict.variants) variants.set(item.id, item)
    blocked.set(conflict.concept_key, variants)
  }
  const groups = new Map()
  for (const item of [...project.items, ...workspace.items]) {
    const variants = blocked.get(item.concept_key)
    if (variants) {
      variants.set(item.id, item)
      continue
    }
    const group = groups.get(item.concept_key) ?? []
    group.push(item)
    groups.set(item.concept_key, group)
  }
  const describeConflict = (concept_key, variants) => ({
    concept_key, reason:'同一概念存在不同的有效定义', variants
  })
  const conflicts = [...blocked].map(([concept_key, variants]) => describeConflict(concept_key, [...variants.values()]))
  const selected = { workspace:[], project:[], conflicts }
  for (const [concept_key, items] of groups) {
    const definitions = new Set(items.map(item => item.definition.normalize('NFKC').replace(/\s+/g, ' ').trim()))
    if (definitions.size > 1) {
      conflicts.push(describeConflict(concept_key, items))
      continue
    }
    const [first] = items
    selected[first.profile_kind].push(items.length === 1 ? first : { ...first, sources:items.flatMap(item => item.sources ?? [{ ...item.source, applicability:item.applicability }]) })
  }
  return selected
}
