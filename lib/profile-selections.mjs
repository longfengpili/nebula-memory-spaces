import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const profileRevision = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const profileId = (workspace, memoryPath) => 'business:' + JSON.stringify([workspace, memoryPath])

export class ProfileSelections {
  constructor(root, write, database) {
    this.database = database
    this.root = path.join(root, 'metadata', 'profiles')
    this.write = write
  }

  directory(kind, workspace) {
    return kind === 'personal' ? path.join(this.root, 'personal') : path.join(this.root, 'workspaces', workspace)
  }

  read(kind, workspace) {
    if (this.database) return new Map(this.database.records('profile_selections',kind === 'personal'?'personal':workspace)
      .filter(([, item])=>item.enabled))
    const directory = this.directory(kind, workspace)
    if (!fs.existsSync(directory)) return new Map()
    const entries = new Map()
    for (const file of fs.readdirSync(directory, { withFileTypes:true })) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.json$/.test(file.name)) continue
      const record = JSON.parse(fs.readFileSync(path.join(directory, file.name), 'utf8'))
      if (profileRevision(record.id) + '.json' !== file.name) throw new Error('画像登记编号无效')
      if (record.enabled) entries.set(record.id, record)
    }
    return entries
  }

  set(kind, workspace, item, { id, enabled, confirmation_ref }) {
    if (typeof enabled !== 'boolean' || typeof id !== 'string' || !id || id.length > 1000) {
      throw new Error('画像标记无效')
    }
    if (enabled && !item) throw new Error('只能选择当前有效的同范围记忆作为画像')
    if (kind === 'workspace' &&
        (typeof confirmation_ref !== 'string' || !confirmation_ref.trim() || confirmation_ref.length > 500)) {
      throw new Error('请填写空间画像确认依据')
    }
    const record = { id, enabled, title:item?.title, revision:item?.source.revision,
      confirmation_ref, changed_at:new Date().toISOString() }
    if (this.database) this.database.writeRecord('profile_selections',kind === 'personal'?'personal':workspace,id,record)
    else this.write(path.join(this.directory(kind, workspace), profileRevision(id) + '.json'), record, true)
    return { id, enabled }
  }

  resolve(kind, workspace, available) {
    const selections = this.read(kind, workspace)
    const entries = available.map(item => {
      const selection = selections.get(item.id)
      selections.delete(item.id)
      return { ...item, selected:Boolean(selection),
        ...(selection ? { source:{ ...item.source, selection:{
          confirmation_ref:selection.confirmation_ref, changed_at:selection.changed_at } } } : {}),
        state:selection && selection.revision !== item.source.revision ? 'stale' : 'eligible' }
    })
    for (const selection of selections.values()) {
      entries.push({ id:selection.id, title:selection.title, selected:true, state:'stale' })
    }
    return {
      entries, items:entries.filter(item => item.selected && item.state === 'eligible').sort(compareProfiles),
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
