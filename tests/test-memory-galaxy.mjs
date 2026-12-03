import assert from 'node:assert/strict'
import test from 'node:test'
import '../web/shared/memory-galaxy.js'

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
  const spaceHub = space.clusters.find(group => group.centerLabel)
  assert.equal(spaceHub?.label, '更新空间')
  assert.deepEqual(spaceHub.centre, space.target)
  assert.notDeepEqual(space.clusters.find(group => group.kind === 'company').centre, space.target)
  assert.ok(!space.points.has(spaceHub.id))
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

test('首页与记忆总览目录包含个人知识并只统计有效关系', () => {
  const items = [
    { id:'ordinary-1', level:'ordinary' },
    { id:'wiki-1', level:'personal_knowledge' },
    { id:'project-1', level:'project' },
    { id:'source-1', level:'source' },
    { id:'unknown-1', level:'unknown' }
  ]
  const edges = [
    ['wiki-1', 'project-1', 1],
    ['source-1', 'wiki-1', 1],
    ['unknown-1', 'wiki-1', 1],
    ['ordinary-1', 'missing-1', 1]
  ]
  const catalog = galaxy.catalogGraph({ items, edges })
  assert.deepEqual(catalog.items.map(item => item.id), ['ordinary-1', 'wiki-1', 'project-1', 'source-1'])
  assert.deepEqual(catalog.edges, edges.slice(0, 2))
})

test('五类浏览入口分别归类画像、个人记录、业务记忆和旧库原件', () => {
  const items = [
    { id:'profile', level:'ordinary', kind:'profile' },
    { id:'note', level:'ordinary', kind:'note', title:'我的偏好是中文' },
    { id:'summary', level:'ordinary', kind:'summary' },
    { id:'method', level:'personal' },
    { id:'wiki', level:'personal_knowledge', source_kind:'published_wiki' },
    { id:'registered', level:'personal_knowledge', source_kind:'registered_source' },
    { id:'project', level:'project' },
    { id:'company', level:'company' },
    { id:'file', level:'source' }
  ]
  const ids = filter => items.filter(item => galaxy.matchesOverviewFilter(item, filter)).map(item => item.id)
  assert.deepEqual(ids('all'), items.map(item => item.id))
  assert.deepEqual(ids('profile'), ['profile'])
  assert.deepEqual(ids('knowledge'), ['note', 'summary', 'method', 'wiki'])
  assert.deepEqual(ids('personal_knowledge'), ['wiki'])
  assert.deepEqual(ids('business'), ['project', 'company'])
  assert.deepEqual(ids('source'), ['registered', 'file'])
  assert.deepEqual(ids('personal'), ['method'])
  assert.deepEqual(ids('project'), ['project'])
  assert.deepEqual(ids('company'), ['company'])
  const categories = ['profile', 'knowledge', 'project', 'company', 'source']
  for (const item of items) {
    assert.equal(categories.filter(filter => galaxy.matchesOverviewFilter(item, filter)).length, 1, item.id)
  }
})

test('画像居中，个人知识在工作空间内侧，空画像入口不产生条目', () => {
  const systems = [{ workspace_id:'team', name:'工作空间', projects:[] }]
  const knowledge = { id:'wiki', level:'personal_knowledge' }
  const profile = { id:'pref', level:'ordinary', kind:'profile' }
  const ordinary = { id:'note', level:'ordinary', kind:'note' }
  const overview = items => galaxy.layout(items, systems, new Set(), {kind:'overview'}, 'all', new Set())
  const empty = overview([knowledge, ordinary])
  const anchor = empty.clusters.find(group => group.kind === 'profile')
  assert.deepEqual(anchor.centre, [0, 0, 0])
  assert.equal(anchor.count, 0)
  assert.equal(empty.points.size, 2)
  const populated = overview([knowledge, profile, ordinary])
  assert.deepEqual(populated.points.get('pref'), [0, 0, 0])
  const innerRadius = Math.hypot(...populated.points.get('wiki'))
  const outerRadius = Math.hypot(...populated.clusters.find(group => group.kind === 'system').centre)
  assert.ok(innerRadius > .10 && innerRadius < outerRadius)
  const focus = galaxy.layout([profile, ordinary], systems, new Set(), {kind:'profile'}, 'all', new Set())
  assert.deepEqual([...focus.points.keys()], ['pref'])
})

test('已关联原件贴近指定记忆，未关联原件集中展示且各自只计一次', () => {
  const profile = { id:'profile', level:'ordinary', kind:'profile' }
  const knowledge = { id:'wiki', level:'personal_knowledge' }
  const archive = { id:'file', level:'source' }
  const oldSource = { id:'old', level:'personal_knowledge', source_kind:'registered_source' }
  const items = [profile, knowledge, archive, oldSource]
  const scene = (anchors, view = {kind:'overview'}) => galaxy.layout(items, [], new Set(), view, 'all', new Set(), anchors)
  const distance = (a,b) => Math.hypot(...a.map((value,i) => value - b[i]))
  const first = scene({file:'wiki'})
  const second = scene({file:'profile'})
  assert.ok(distance(first.points.get('file'), first.points.get('wiki')) < .05)
  assert.ok(distance(second.points.get('file'), second.points.get('profile')) < .05)
  assert.ok(distance(first.points.get('file'), second.points.get('file')) > .10)
  assert.equal(second.points.size, items.length)
  assert.equal(second.clusters.find(group => group.kind === 'unassigned').count, 1)
  assert.deepEqual([...scene({file:'profile'}, {kind:'unassigned'}).points.keys()], ['old'])
})

test('项目详情以项目名称为中心，知识点离开中心且空空间不显示公共知识', () => {
  const systems = [{ workspace_id:'team', name:'团队', projects:[{ project_id:'P1', name:'项目中心' }] }]
  const items = [{ id:'note', level:'project', workspace_id:'team', project_id:'P1' },
    { id:'file', level:'source' }]
  const scene = view => galaxy.layout(items, systems, new Set(['team']), view, 'all', new Set())
  const workspace = scene({kind:'workspace', space:'team'})
  assert.ok(!workspace.clusters.some(group => group.kind === 'company'))
  const overview = scene({kind:'overview'})
  assert.equal(overview.clusters.find(group => group.kind === 'unassigned').label, '独立资料')
  const project = scene({kind:'project', space:'team', project:'P1'})
  const hub = project.clusters.find(group => group.kind === 'project')
  assert.equal(hub.label, '项目中心')
  assert.equal(hub.centerLabel, true)
  assert.deepEqual(hub.centre, project.target)
  assert.ok(Math.hypot(...project.points.get('note').map((coordinate,i) => coordinate - project.target[i])) > .04)
  assert.equal(project.points.size, 1)
  assert.equal(project.orbits.length, 1)
  assert.deepEqual(project.orbits[0].centre, project.target)
})

test('项目视图只显示以本项目知识为当前定位的原件', () => {
  const systems = [{ workspace_id:'team', name:'团队', projects:[
    { project_id:'P1', name:'甲项目' }, { project_id:'P2', name:'乙项目' }
  ] }]
  const items = [
    { id:'alpha', level:'project', workspace_id:'team', project_id:'P1' },
    { id:'beta', level:'project', workspace_id:'team', project_id:'P2' },
    { id:'file', level:'source' }, { id:'loose', level:'source' }
  ]
  const scene = (project, anchor) => galaxy.layout(items, systems, new Set(),
    {kind:'project', space:'team', project}, 'all', new Set(), {file:anchor})
  const alpha = scene('P1', 'alpha')
  assert.deepEqual([...alpha.points.keys()], ['alpha', 'file'])
  assert.ok(Math.hypot(...alpha.points.get('file').map((value,i) => value - alpha.points.get('alpha')[i])) < .03)
  assert.deepEqual([...scene('P1', 'beta').points.keys()], ['alpha'])
  assert.deepEqual([...scene('P2', 'beta').points.keys()], ['beta', 'file'])
})

test('工作空间默认展开公共知识和最近更新的项目', () => {
  const scope = { workspace_id:'team' }
  const systems = [{ ...scope, name:'工作空间', projects:[
    { project_id:'P1', name:'较早项目' }, { project_id:'P2', name:'最新项目' }
  ] }]
  const items = [
    { ...scope, id:'older', level:'project', project_id:'P1', confirmed_timestamp:'2026-11-27T01:00:00Z' },
    { ...scope, id:'newer', level:'project', project_id:'P2', confirmed_timestamp:'2026-11-27T02:00:00Z' },
    { ...scope, id:'shared', level:'company', project_id:'P1', confirmed_at:'2026-11-28' }
  ]
  const scene = matched => galaxy.layout(items, systems, new Set(), {kind:'workspace', space:'team'}, 'all', matched)
  const initial = scene(new Set())
  assert.deepEqual([...initial.points.keys()].sort(), ['newer', 'shared'])
  const latest = initial.clusters.find(group => group.project === 'P2')
  assert.equal(latest.recentlyUpdated, true)
  const distance = Math.hypot(...initial.points.get('newer').map((value, i) => value - latest.centre[i]))
  assert.ok(distance > .03, '单条记忆与项目中心应分开显示')
  assert.ok(initial.clusters.some(group => group.project === 'P1'))
  assert.ok(scene(new Set(['older'])).points.has('older'))
})

test('轨道按各自速度运行，中心与资料关系保持稳定', () => {
  const systems=Array.from({length:4}, (_, i)=>({workspace_id:'s'+i, name:'空间'+i,
    projects:[{project_id:'p1',name:'项目甲'},{project_id:'p2',name:'项目乙'}]}))
  const items=[
    {id:'profile',level:'ordinary',kind:'profile'},
    {id:'personal',level:'personal_knowledge'},
    {id:'public',level:'company',workspace_id:'s0'},
    {id:'project',level:'project',workspace_id:'s0',project_id:'p1',confirmed_at:'2026-11-28'},
    {id:'personal-file',level:'source'}, {id:'project-file',level:'source'}, {id:'independent',level:'source'}
  ]
  const anchors={'personal-file':'personal','project-file':'project'}
  const scene=(view, elapsed)=>galaxy.layout(items,systems,new Set(['s0']),view,'all',new Set(),anchors,elapsed)
  const before=scene({kind:'overview'},0), after=scene({kind:'overview'},8)
  const subtract=(a,b)=>a.map((value,i)=>value-b[i])
  const moving=(a,b)=>assert.ok(Math.hypot(...subtract(b,a))>.001)
  const linked=(a,b,node,file)=>{
    const offset=s=>subtract(s.points.get(file),s.points.get(node))
    assert.ok(Math.hypot(...subtract(offset(a),offset(b)))<1e-9)
  }
  assert.deepEqual(before.points.get('profile'),after.points.get('profile'))
  moving(before.points.get('personal'),after.points.get('personal'))
  linked(before,after,'personal','personal-file')
  const spaces=s=>s.clusters.filter(group=>group.kind==='system').map(group=>group.centre)
  spaces(before).forEach((centre,i)=>moving(centre,spaces(after)[i]))
  const outer=after.orbits.filter(orbit=>orbit.color==='system')
  moving(before.points.get('independent'),after.points.get('independent'))
  assert.ok(after.orbits.find(orbit=>orbit.color==='archive').radius > Math.max(...outer.map(orbit=>orbit.radius)))
  assert.equal(outer.length,systems.length)
  assert.equal(new Set(outer.map(orbit=>orbit.radius)).size,systems.length)

  for(const view of [{kind:'workspace',space:'s0'},{kind:'project',space:'s0',project:'p1'}]){
    const a=scene(view,0), b=scene(view,8)
    assert.deepEqual(a.target,b.target)
    assert.deepEqual(b.clusters.find(group=>group.centerLabel).centre,b.target)
    moving(a.points.get('project'),b.points.get('project'))
    linked(a,b,'project','project-file')
    if(view.kind==='workspace') moving(a.points.get('public'),b.points.get('public'))
  }
})

test('总览和空间分别按深度及范围默认展开', () => {
  const systems = [
    { workspace_id:'a', projects:[{project_id:'old'}, {project_id:'new'}] },
    { workspace_id:'b', projects:[{project_id:'other'}] }
  ]
  const items = [
    { id:'a-old', level:'project', workspace_id:'a', project_id:'old', confirmed_at:'2026-01-01' },
    { id:'a-new', level:'project', workspace_id:'a', project_id:'new', confirmed_at:'2026-01-02' },
    { id:'b-note', level:'project', workspace_id:'b', project_id:'other' },
    { id:'public', level:'company', workspace_id:'a' },
    { id:'archive', level:'source' }
  ]
  const scene = (kind, overview, workspace) => galaxy.layout(items, systems, new Set(['a']),
    {kind, space:'a', project:'old'}, 'all', new Set(), {archive:'a-new'}, 0, {overview, workspace})
  const projects = layout => layout.clusters.filter(group => group.kind === 'project').map(group => group.project)
  const overview1 = scene('overview', {depth:1, scope:'all'})
  assert.deepEqual(projects(overview1), [])
  assert.equal(overview1.points.size, 0)
  const overview2 = scene('overview', {depth:2, scope:'recent'})
  assert.deepEqual(projects(overview2), ['old', 'new'])
  assert.equal(overview2.points.size, 0)
  assert.deepEqual(projects(scene('overview', {depth:3, scope:'none'})), [])
  assert.deepEqual([...scene('overview', {depth:3, scope:'all'}).points.keys()].sort(),
    ['a-new', 'a-old', 'archive', 'b-note', 'public'])
  assert.deepEqual([...scene('overview', {depth:3, scope:'recent'}).points.keys()].sort(),
    ['a-new', 'a-old', 'archive', 'public'])
  const shallow = scene('workspace', {depth:3, scope:'all'}, {depth:1, scope:'all'})
  assert.deepEqual(projects(shallow), ['old', 'new'])
  assert.deepEqual([...shallow.points.keys()], ['public'])
  assert.deepEqual([...scene('workspace', undefined, {depth:2, scope:'none'}).points.keys()], ['public'])
  assert.deepEqual([...scene('workspace', undefined, {depth:2, scope:'recent'}).points.keys()],
    ['public', 'a-new', 'archive'])
  assert.deepEqual([...scene('workspace', undefined, {depth:2, scope:'all'}).points.keys()],
    ['public', 'a-old', 'a-new', 'archive'])
  assert.deepEqual([...scene('project', undefined, {depth:1, scope:'none'}).points.keys()], ['a-old'])
})

test('空间最多显示三个项目名，最近更新记忆的产品始终保留', () => {
  const projects = ['A','B','C','D','E'].map((project_id,i)=>({project_id,project_type:i<3?'scene':'product'}))
  const items = projects.map(({project_id},i)=>({level:'project',workspace_id:'s',project_id,
    updated_at:'2026-12-0'+(6-i),confirmed_at:'2025-01-01'}))
  assert.deepEqual(galaxy.projectLabels(items,[{workspace_id:'s',projects}]).get('s'),['D','A','B'])
})
