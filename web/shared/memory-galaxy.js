'use strict'

globalThis.NebulaGalaxy = (() => {
  const tau = Math.PI * 2
  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const origin = [0, 0, 0]
  const plus = (a, b) => a.map((value, i) => value + b[i])

  const defaultExpansion = {
    overview: {depth:2, scope:'recent'},
    workspace: {depth:2, scope:'recent'}
  }
  const expansionKey = view => 'nebula-galaxy-expansion-' + view

  function normalizeExpansion(view, value) {
    const defaults = defaultExpansion[view]
    const maxDepth = view === 'overview' ? 3 : 2
    const depth = value?.depth
    const scope = value?.scope
    return {
      depth: Number.isInteger(depth) && depth >= 1 && depth <= maxDepth ? depth : defaults.depth,
      scope: ['none', 'recent', 'all'].includes(scope) ? scope : defaults.scope
    }
  }

  function readExpansion(view) {
    try {
      return normalizeExpansion(view, JSON.parse(localStorage.getItem(expansionKey(view))))
    } catch {
      return { ...defaultExpansion[view] }
    }
  }

  function saveExpansion(view, value) {
    localStorage.setItem(expansionKey(view), JSON.stringify(normalizeExpansion(view, value)))
  }

  function orbitPoint({ centre, radius, tilt, turn = 0 }, angle) {
    const x = radius * Math.cos(angle)
    const y = radius * Math.sin(angle) * .80
    return plus(centre, [x * Math.cos(turn) - y * Math.cos(tilt) * Math.sin(turn),
      x * Math.sin(turn) + y * Math.cos(tilt) * Math.cos(turn), y * Math.sin(tilt)])
  }

  function projection(width, height, camera) {
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw)
    const cx = Math.cos(camera.pitch), sx = Math.sin(camera.pitch)
    const unit = Math.min(width, height) * camera.zoom
    return (point, relative = false) => {
      const [x, y, z] = relative ? point : point.map((value, i) => value - camera.target[i])
      const rx = x * cy - z * sy
      const rz = x * sy + z * cy
      const depth = y * sx + rz * cx
      const perspective = 1 / Math.max(.35, 1 - depth * .9)
      return { x:width / 2 + rx * unit * perspective,
        y:height / 2 + (y * cx - rz * sx) * unit * perspective, depth, perspective, unit }
    }
  }

  function layout(items, systems, preview, view, level, matched, sourceAnchors = {}, elapsed = 0, expansion = {}) {
    const points = new Map()
    const clusters = []
    const orbits = []
    const cloud = (entries, centre, size) => {
      entries.forEach((entry, i) => {
        const vertical = 1 - 2 * (i + .5) / entries.length
        const ring = Math.sqrt(1 - vertical * vertical)
        const angle = goldenAngle * i
        const r = entries.length === 1 ? 0 : size * Math.cbrt((i + 1) / entries.length)
        points.set(entry.id, plus(centre, [Math.cos(angle) * ring * r, Math.sin(angle) * ring * r * .70, vertical * r]))
      })
    }
    const orbit = (centre, radius, tilt, turn, color) => ({ centre, radius, tilt, turn, color })
    const phase = seconds => tau * (elapsed % seconds) / seconds
    const includeAll = view.kind === 'overview'
    const overview = normalizeExpansion('overview', expansion.overview)
    const workspace = normalizeExpansion('workspace', expansion.workspace)
    const businessFilter = ['business', 'company', 'project', 'workspace_profile', 'project_profile'].includes(level)
    const sources = items.filter(item => matchesOverviewFilter(item, 'source'))
    const anchors = new Set(Object.values(sourceAnchors))
    const anchoredSpaces = new Set(items.filter(item => anchors.has(item.id)).map(item => item.workspace_id))
    const unassigned = sources.filter(item => !Object.hasOwn(sourceAnchors, item.id))
    const archiveOrbit = orbit(origin, .66, .55, -.14, 'archive')
    const archiveZone = orbitPoint(archiveOrbit, Math.PI + phase(180))
    let target = origin
    let zoom = 1

    if (includeAll || view.kind === 'profile') {
      const profiles = items.filter(item => matchesOverviewFilter(item, 'profile'))
      cloud(profiles, origin, .048)
      clusters.push({ id:'profile', kind:'profile', label:'个人画像',
        centre:origin, size:.073, count:profiles.length })
      if (!includeAll) zoom = 2.35
    }

    if (includeAll || view.kind === 'personal') {
      const personal = items.filter(item => matchesOverviewFilter(item, 'knowledge'))
      const inner = orbit(origin, includeAll ? .203 : .132, .68, -.18, 'knowledge')
      if (includeAll || personal.length) orbits.push(inner)
      personal.forEach((item, i) => {
        const radius = inner.radius + .034 * Math.sin(i * goldenAngle * .5)
        points.set(item.id, orbitPoint({ ...inner, radius }, .62 + goldenAngle * i + phase(78)))
      })
      if (!includeAll) zoom = 2.35
      clusters.push({ id:'personal', kind:'personal', label:'个人记忆',
        centre:origin, size:includeAll ? .228 : .142, count:personal.length, ring:includeAll,
        labelAnchor:includeAll ? orbitPoint(inner, -.40) : undefined })
    }
    if (includeAll || view.kind === 'unassigned') {
      if (includeAll && unassigned.length) orbits.push(archiveOrbit)
      cloud(unassigned, archiveZone, .064)
      if (unassigned.length || !includeAll) clusters.push({ id:'unassigned', kind:'unassigned',
        label:'独立资料', centre:archiveZone, size:.078, count:unassigned.length })
      if (!includeAll) { target = archiveZone; zoom = 2.35 }
    }
    systems.forEach((space, i) => {
      const id = space.workspace_id
      if (!includeAll && id !== view.space) return
      const lane = i / Math.max(1, systems.length - 1)
      const systemOrbit = orbit(origin, .38 + .06 * lane, i % 2 ? -.78 - .16 * lane : .64 + .16 * lane,
        -.26 + .52 * lane, 'system')
      const centre = includeAll
        ? orbitPoint(systemOrbit, .20 + tau * i / Math.max(systems.length, 2) + phase(125 + i * 17))
        : origin
      if (includeAll) orbits.push(systemOrbit)
      const scoped = items.filter(item => item.workspace_id === id)
      const overviewExpanded = overview.depth >= 2 &&
        (overview.scope === 'all' || (overview.scope === 'recent' && preview.has(id)))
      const sourceFilter = level === 'source' && anchoredSpaces.has(id)
      const showInside = !includeAll || overviewExpanded || businessFilter || sourceFilter ||
        scoped.some(item => matched.has(item.id))
      const focusedSpace = view.kind === 'workspace'
      if (includeAll || focusedSpace) clusters.push({ id:'space:' + id, kind:'system', space:id, label:space.name,
        centre, size:focusedSpace ? .042 : showInside ? .119 : .068, count:scoped.length,
        expanded:includeAll && showInside, centerLabel:focusedSpace })
      if (!showInside) return

      const publicRows = scoped.filter(item => item.level === 'company')
      if (view.kind !== 'project' && publicRows.length) {
        const publicSize = includeAll ? .039 : .057
        const publicOrbit = orbit(centre, .121, .63, .12, 'company')
        const publicCentre = focusedSpace ? orbitPoint(publicOrbit, 2.27 + phase(91)) : centre
        if (focusedSpace) orbits.push(publicOrbit)
        const showPublicRows = focusedSpace || businessFilter || (overviewExpanded && overview.depth === 3)
        cloud(showPublicRows ? publicRows : publicRows.filter(item => matched.has(item.id) ||
          (sourceFilter && anchors.has(item.id))), publicCentre, publicSize * .9)
        clusters.push({ id:'public:' + id, kind:'company', space:id, label:'空间记忆',
          centre:publicCentre, size:publicSize, count:publicRows.length })
      }
      if (!includeAll) { target = centre; zoom = 2.55 }
      let latestProject, latestUpdate;
      if (focusedSpace) {
        for (const item of scoped) {
          const updated = item.confirmed_timestamp ?? item.confirmed_at
          if (item.level === 'project' && updated && (!latestUpdate || updated > latestUpdate)) {
            latestProject = item.project_id
            latestUpdate = updated
          }
        }
      }
      space.projects.forEach((project, j) => {
        const focusedProject = view.kind === 'project'
        if (focusedProject && project.project_id !== view.project) return
        const recentlyUpdated = focusedSpace && project.project_id === latestProject
        const rows = scoped.filter(item => item.level === 'project' && item.project_id === project.project_id)
        const lane = j / Math.max(1, space.projects.length - 1)
        const projectOrbit = orbit(centre, .088 + .053 * lane,
          j % 2 ? -.84 - .12 * lane : .66 + .15 * lane, -.24 + .49 * lane, 'project')
        const step = tau / Math.max(3, space.projects.length)
        const projectCentre = focusedProject ? centre : orbitPoint(projectOrbit, .90 + j * step + phase(94 + j * 13))
        const expanded = includeAll ? overviewExpanded && overview.depth === 3
          : focusedSpace && workspace.depth === 2 &&
            (workspace.scope === 'all' || (workspace.scope === 'recent' && recentlyUpdated))
        if (focusedProject) {
          const knowledgeOrbit = orbit(projectCentre, .066, .68, -.18, 'project')
          if (rows.length) orbits.push(knowledgeOrbit)
          rows.forEach((item, i) => {
            const radius = knowledgeOrbit.radius + .012 * Math.sin(i * goldenAngle * .5)
            points.set(item.id, orbitPoint({ ...knowledgeOrbit, radius }, .62 + goldenAngle * i + phase(71 + (i % 3) * 10)))
          })
          target = projectCentre
          zoom = 6.6
        } else {
          const projectRows = expanded || businessFilter
            ? rows : rows.filter(row => matched.has(row.id) || (sourceFilter && anchors.has(row.id)))
          if (expanded && projectRows.length === 1) {
            const previewOrbit = orbit(projectCentre, .048, .46, -.18)
            points.set(projectRows[0].id, orbitPoint(previewOrbit, .62 + phase(71)))
          } else {
            cloud(projectRows, projectCentre, .035)
          }
          if (focusedSpace || j < 2) orbits.push(projectOrbit)
        }
        clusters.push({ id:'project:' + id + ':' + project.project_id, kind:'project', space:id,
          project:project.project_id, label:project.name, centre:projectCentre, size:focusedProject ? .021 : .031,
          count:rows.length, centerLabel:focusedProject, recentlyUpdated, expanded:expanded && rows.length > 0 })
      })
    })
    if (view.kind !== 'unassigned') {
      const placed = new Map()
      for (const source of sources) {
        const anchorId = sourceAnchors[source.id]
        const centre = points.get(anchorId)
        if (!centre) continue
        const i = placed.get(anchorId) ?? 0
        placed.set(anchorId, i + 1)
        const radius = !includeAll
          ? .018 + Math.min(.010, .004 * Math.sqrt(i))
          : .038 + Math.min(.045, .008 * Math.sqrt(i))
        const nearby = orbit(centre, radius, .56, -.3)
        points.set(source.id, orbitPoint(nearby, .9 + goldenAngle * i))
      }
      if (view.kind === 'project' && placed.size) zoom = 5.1
    }
    if (!includeAll && (view.kind === 'workspace' || view.kind === 'project')) {
      const detached = sources.filter(source => !points.has(source.id) && source.workspace_id &&
        inOverviewScope(source, view) && (!sourceAnchors[source.id] || level === 'source'))
      cloud(detached, plus(target, [.11, -.06, .02]), .035)
    }
    return { points, clusters, orbits, target, zoom }
  }

  function catalogGraph({ items, edges }) {
    const levels = new Set(['ordinary', 'project', 'company', 'personal', 'personal_knowledge', 'source'])
    const visibleItems = items.filter(item => levels.has(item.level))
    const ids = new Set(visibleItems.map(item => item.id))
    return { items:visibleItems, edges:edges.filter(([a, b]) => ids.has(a) && ids.has(b)) }
  }

  function memoryCategory(item) {
    if (item.level === 'source' || item.source_kind === 'registered_source') return 'source'
    if (item.level === 'ordinary') return item.kind === 'profile' ? 'profile' : 'knowledge'
    if (item.level === 'personal' || item.level === 'personal_knowledge') return 'knowledge'
    if (item.level === 'linked_scene') return 'project'
    return item.level
  }

  const categoryLabels = { profile:'个人画像', knowledge:'个人记忆', company:'空间记忆',
    project:'项目记忆', source:'资料原件' }

  function projectLabels(items, systems) {
    const updates = new Map()
    for (const item of items) {
      if (item.level !== 'project' || item.entry_type === 'profile') continue
      const timestamp = Date.parse(item.updated_at ?? item.confirmed_timestamp ?? item.confirmed_at)
      if (!Number.isFinite(timestamp)) continue
      const key = JSON.stringify([item.workspace_id, item.project_id])
      updates.set(key, Math.max(timestamp, updates.get(key) ?? -Infinity))
    }
    return new Map(systems.map(space => {
      const ranked = space.projects.map(project => ({
        project, time:updates.get(JSON.stringify([space.workspace_id, project.project_id])) ?? -Infinity
      })).sort((a,b) => b.time - a.time)
      const latestProduct = ranked.find(({project,time}) => project.project_type === 'product' && Number.isFinite(time))
      const ordered = latestProduct ? [latestProduct, ...ranked.filter(item => item !== latestProduct)] : ranked
      return [space.workspace_id, ordered.slice(0,3).map(({project}) => project.project_id)]
    }))
  }

  function overviewType(item) {
    const category = memoryCategory(item)
    if (category === 'source') return category
    const kind = item.profile_kind ?? (item.entry_type === 'profile' ? item.owner_level : undefined)
    if (kind === 'workspace' || kind === 'project') return kind + '_profile'
    return kind === 'personal' ? 'profile' : category
  }

  function inOverviewScope(item, view, anchor) {
    if (view.kind === 'overview') return true
    const owner = item.workspace_id && memoryCategory(item) === 'source' ? item : anchor ?? item
    if (view.kind === 'workspace') return owner.workspace_id === view.space
    return owner.workspace_id === view.space && owner.project_id === view.project && owner.level !== 'company'
  }

  function matchesOverviewFilter(item, filter) {
    if (filter === 'all') return true
    const category = memoryCategory(item)
    if (filter === 'business') return category === 'project' || category === 'company'
    if (filter === 'personal' || filter === 'personal_knowledge') {
      return category === 'knowledge' && item.level === filter
    }
    return category === filter
  }

  return { catalogGraph, projectLabels, overviewType, inOverviewScope, matchesOverviewFilter, memoryCategory, categoryLabels,
    layout, projection, orbitPoint, readExpansion, saveExpansion }
})()
