import assert from 'node:assert/strict'
import test from 'node:test'
import '../lib/memory-galaxy.js'

const galaxy = globalThis.NebulaGalaxy

test('空间与项目星团保留三维坐标，半圈旋转反转前后深度', () => {
  const systems = [
    { workspace_id:'a', name:'更新空间', projects:[{ project_id:'P1', name:'产品' }, { project_id:'P2', name:'场景' }] },
    { workspace_id:'b', name:'检索空间', projects:[] },
    { workspace_id:'c', name:'其他空间', projects:[{ project_id:'P3', name:'其他项目' }] }
  ]
  const items = [
    ...Array.from({ length:8 }, (_, i) => ({ id:'shared-' + i, level:'company', workspace_id:'a' })),
    ...Array.from({ length:8 }, (_, i) => ({ id:'project-' + i, level:'project', workspace_id:'a', project_id:'P1' }))
  ]
  const scene = (view, matched = new Set()) => galaxy.layout(items, systems, new Set(['a','b']), view, 'all', matched)
  const overview = scene({kind:'overview'})
  assert.equal(overview.clusters.filter(group => group.kind === 'system' && group.expanded).length, 2)
  assert.ok(!overview.clusters.some(group => group.kind === 'project' && group.space === 'c'))
  assert.ok(!overview.points.has('project-0'))
  assert.ok(scene({kind:'overview'}, new Set(['project-0'])).points.has('project-0'))

  const space = scene({kind:'workspace', space:'a'})
  assert.equal(space.clusters.filter(group => group.kind === 'company').length, 1)
  assert.equal(space.clusters.filter(group => group.kind === 'project').length, 2)
  const point = space.points.get('shared-0')
  assert.notEqual(point[2], space.target[2])
  const camera = { pitch:0, zoom:1, target:space.target }
  const near = galaxy.projection(900, 600, { ...camera, yaw:0 })(point)
  const far = galaxy.projection(900, 600, { ...camera, yaw:Math.PI })(point)
  assert.ok(near.depth > 0 && far.depth < 0 && near.perspective > far.perspective)
  assert.equal(scene({kind:'project', space:'a', project:'P1'}).points.size, 8)
})
