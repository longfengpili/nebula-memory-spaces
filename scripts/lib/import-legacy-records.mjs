import { createHash } from 'node:crypto'

export function normalizedTime(value) {
  const valid = typeof value === 'number' && value > 0
    ? (value < 1e12 ? value * 1000 : value) : typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(valid) || Math.abs(valid) > 8.64e15) return null
  return new Date(valid).toISOString()
}

function remap(value, replacements) {
  if (typeof value === 'string') {
    for (const [from, to] of replacements) {
      value = value.replaceAll(from, to).replaceAll(encodeURIComponent(from), encodeURIComponent(to))
    }
    return value
  }
  if (Array.isArray(value)) return value.map(item=>remap(item, replacements))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item])=>[remap(key, replacements), remap(item,replacements)]))
  return value
}

function importRecord(database, path, value) {
  let match
  if (path === 'memory-relations.json') return database.writeRecord('relations','','edges',value.edges)
  if (path === 'search-history/query.jsonl') {
    for (const entry of value) database.writeRecord('search_history','',entry.id,entry)
    return
  }
  if ((match = /^business-memory\/([^/]+)\.json$/.exec(path))) return database.saveBusiness(match[1], value)
  if (/^native-personal\/[^/]+\.json$/.test(path)) return database.putPersonalKnowledge(value)
  if ((match = /^metadata\/profiles\/personal\/[^/]+\.json$/.exec(path))) {
    return database.writeRecord('profile_selections','personal',value.id,value)
  }
  if ((match = /^metadata\/profiles\/workspaces\/([^/]+)\/[^/]+\.json$/.exec(path))) {
    return database.writeRecord('profile_selections',match[1],value.id,value)
  }
  if ((match = /^metadata\/([^/]+)\/([^/]+)\/([^/]+)\.json$/.exec(path))) return database.writeRecord('context_annotations',match[1],match[2]+'/'+match[3],value)
  if ((match = /^bindings\/([^/]+)\/([^/]+)\.json$/.exec(path))) return database.writeRecord('bindings',match[1],match[2],value)
  if ((match = /^(workspaces|names|attachments|workspace-search-activity|settings)\/([^/]+)\.json$/.exec(path))) {
    if (match[1] === 'workspaces') database.registerWorkspace(match[2])
    return database.writeRecord(match[1], '', match[2],value,match[1] !== 'attachments')
  }
  if ((match = /^search-history\/([^/]+)\.json$/.exec(path))) return database.writeRecord('search_history','', match[1],{ ...value,id:match[1] })
  throw new Error('未识别记录类型：' + path)
}

export function importLegacyRecords(database, inventory) {
  const replacements = new Map(inventory.profiles.filter(profile=>profile.kind === 'profile')
    .map(profile=>[profile.legacyId,createHash('sha256').update('nebula-profile\0' + profile.id).digest('hex')]))
  const profileIds = new Map(inventory.profiles.map(profile=>[profile.id,replacements.get(profile.legacyId)]))
  return database.transaction(()=>{
    // Space configuration precedes overlays and records that reference the space.
    const priority = file=>file.startsWith('workspaces/') ? 0 : file.startsWith('business-memory/') ? 1 : 2
    const ordered = [...inventory.records].sort((a,b)=>priority(a.path)-priority(b.path))
    for (const { path, value } of ordered) {
      if (/^(?:bindings|metadata)\/default\//.test(path)) database.registerWorkspace('default')
      importRecord(database, path, remap(value,replacements))
    }
    let profiles = 0
    for (const profile of inventory.profiles) {
      const id = replacements.get(profile.legacyId)
      if (!id) continue
      const body = remap(profile.text,replacements)
      database.putMemory({ id, owner_level:'personal', entry_type:'profile', body,
        title:body.replace(/\s+/g, ' ').slice(0, 80), status:'published',
        updated_at:normalizedTime(profile.updatedAt ?? profile.createdAt),
        ...(Array.isArray(profile.node?.tags) ? { tags:profile.node.tags } : {}),
        ...(typeof profile.node?.importance === 'number' ? { importance:profile.node.importance } : {}) })
      profiles++
    }
    const extraEdges = (inventory.profileEdges ?? []).map(edge=>({ from:profileIds.get(edge.a), to:profileIds.get(edge.b), type:'related' }))
      .filter(edge=>edge.from && edge.to && edge.from !== edge.to)
    if (extraEdges.length) database.writeRecord('relations','','edges',[...(database.readRecord('relations','','edges')??[]),...extraEdges])
    const knowledge = inventory.sources.filter(entry=>entry.document && !entry.manifest.scope).length
    return { profiles, knowledge, replacements:replacements.size }
  })
}
