'use strict'

globalThis.NebulaGalaxy = (() => {
  const tau = Math.PI * 2
  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const origin = [0, 0, 0]
  const plus = (a, b) => a.map((value, i) => value + b[i])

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

  function layout(items, systems, preview, view, level, matched) {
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
    const includeAll = view.kind === 'overview'
    const plan = [...systems].sort((a, b) => Number(preview.has(b.workspace_id)) - Number(preview.has(a.workspace_id)))
    let target = origin
    let zoom = 1

    if (includeAll || view.kind === 'personal') {
      const personal = items.filter(item => ['personal','personal_knowledge'].includes(item.level))
      cloud(personal, origin, .132)
      clusters.push({ id:'personal', kind:'personal', label:'个人知识', centre:origin, size:.142, count:personal.length })
      if (!includeAll) zoom = 2.35
      if (includeAll) {
        const notes = items.filter(item => ['ordinary','source'].includes(item.level))
        cloud(notes, [-.18,.30,-.09], .087)
      }
    }
    plan.forEach((space, i) => {
      const id = space.workspace_id
      if (!includeAll && (view.kind === 'personal' || id !== view.space)) return
      const systemOrbit = orbit(origin, .39 + (i % 3) * .017, i % 2 ? -.80 : .66, i % 2 ? -.22 : .24, 'system')
      const centre = orbitPoint(systemOrbit, .20 + tau * i / Math.max(plan.length, 2))
      if (includeAll && i < 3) orbits.push(systemOrbit)
      const scoped = items.filter(item => item.workspace_id === id)
      const showInside = !includeAll || preview.has(id) || ['company','project'].includes(level)
      if (includeAll) clusters.push({ id:'space:' + id, kind:'system', space:id, label:space.name,
        centre, size:showInside ? .119 : .068, count:scoped.length, expanded:showInside })
      if (!showInside) return

      const publicRows = scoped.filter(item => item.level === 'company')
      if (view.kind !== 'project') {
        const publicSize = includeAll ? .039 : .057
        cloud(publicRows, centre, publicSize * .9)
        clusters.push({ id:'public:' + id, kind:'company', space:id, label:publicRows.length ? '公共知识' : '暂无公共知识',
          centre, size:publicSize, count:publicRows.length })
      }
      if (!includeAll) { target = centre; zoom = 2.55 }
      space.projects.forEach((project, j) => {
        if (view.kind === 'project' && project.project_id !== view.project) return
        const rows = scoped.filter(item => item.level === 'project' && item.project_id === project.project_id)
        const projectOrbit = orbit(centre, .094 + (j % 2) * .025,
          j % 2 ? -.92 : .79, j % 2 ? .24 : -.19, 'project')
        const step = tau / Math.max(3, space.projects.length)
        const projectCentre = orbitPoint(projectOrbit, .90 + j * step)
        const projectRows = view.kind === 'project' || level === 'project' ? rows : rows.filter(row => matched.has(row.id))
        cloud(projectRows, projectCentre, .035)
        if (view.kind !== 'project' && j < 2) orbits.push(projectOrbit)
        clusters.push({ id:'project:' + id + ':' + project.project_id, kind:'project', space:id,
          project:project.project_id, label:project.name, centre:projectCentre, size:.031, count:rows.length })
        if (view.kind === 'project') { target = projectCentre; zoom = 7.6 }
      })
    })
    return { points, clusters, orbits, target, zoom }
  }

  return { layout, projection, orbitPoint }
})()
