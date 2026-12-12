import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { homepageSummary } from '../lib/presentation/homepage-summary.mjs'
import { SearchHistory } from '../lib/recall/search-history.mjs'

test('首页从已核验的绑定汇总，并按在途优先且只关联选中任务的知识使用记录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-homepage-test-'))
  const writeTask = (directory, task, status, date, index, timeline) => {
    const run = path.join(root, directory, '.data-agent', 'analysis-runs', task)
    fs.mkdirSync(path.join(run, 'artifacts', 'orchestrator'), {recursive:true})
    const file = path.join(run, 'state.json')
    fs.writeFileSync(file, JSON.stringify({task_id:task, status}))
    fs.utimesSync(file, date, date)
    if (timeline) {
      const contract = path.join(run, 'task-contract.md')
      fs.writeFileSync(contract, '# 任务契约')
      fs.utimesSync(contract, timeline.start, timeline.start)
      const events = [
        {task_id:task, action:'run_finish', timestamp:timeline.end.toISOString()},
        {task_id:'other', action:'run_finish', timestamp:date.toISOString()},
        {task_id:task, action:'delivery_received', timestamp:date.toISOString()}
      ]
      fs.writeFileSync(path.join(run, 'agent-events.jsonl'), events.map(event => JSON.stringify(event)).join('\n'))
    }
    if (index) {
      const usage = path.join(run, 'artifacts', 'orchestrator', 'knowledge-usage.md')
      fs.writeFileSync(usage, index)
      fs.utimesSync(usage, date, date)
    }
  }
  const index = [
    '## 已发布知识的使用', '| 路径 | 问题 | 阶段 | 用途 | 证据 | 最终处置 | 原始证据 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| [业务口径.md](native/673b5184-44aa-47ec-87e2-d47535d098ff) | A | 分析 | B | C | 采用 | D |',
    '| 私有路径/分析方法.md\\|附注 | A | 分析 | B | C | **部分采用** | D |',
    '| E | A | 分析 | B | C | 待核实 | D |',
    '## 版本变化与未决事项', '| E | A | 分析 | B | C | 采用 | D |'
  ].join('\n')
  writeTask('first', 'old', 'completed', new Date('2026-01-01'), index)
  writeTask('second', 'recent', 'running', new Date('2026-01-02'))
  const start = new Date('2026-01-03T09:00:00Z')
  const end = new Date('2026-01-03T10:15:00Z')
  writeTask('first', 'newer-closed', 'completed', new Date('2026-01-04'), index, {start, end})
  writeTask('first', 'recent', 'reviewed', new Date('2026-01-01T12:00:00Z'), index)
  writeTask('revoked', 'foreign', 'completed', new Date('2026-01-03'), index)
  const bindings = ['first', 'second', 'revoked'].map(context_id => ({
    owner:'data-agent', project_id:'P1', context_id, work_directory:path.join(root, context_id)
  }))
  const state = { projects:{P1:{name:'测试项目'}}, items:[
    {status:'pending', level:'project', project_id:'P1', context_id:'first'},
    {status:'pending', level:'project', project_id:'P1', context_id:'revoked'},
    {status:'confirmed', project_id:'P1', context_id:'second', title:'核验口径',
      task_id:'recent', publication_mode:'automatic_delivery', confirmed_at:'2026-01-02T00:00:00.000Z'}
  ] }
  const space = {workspace_id:'team', name:'测试空间', storage:'native', data_agent_root:root}
  const service = {
    workspaces:() => [space], workspace:() => space, bindings:() => bindings,
    assertPlatformOwner() {}, verifyBinding(_space, binding) {
      if (binding.context_id === 'revoked') throw Error('已撤回')
    },
    management:{projects:() => ({items:[
      {project_id:'P1', name:'测试项目', project_type:'product'}, {project_id:'P2', name:'未链接产品', project_type:'product'},
      {project_id:'P3', name:'未链接场景', project_type:'scene'}
    ]})},
    native:{load:() => state},
    searchHistory:{
      recent:() => ({total:1, items:[{query:'查询', client:'data-agent', total:2}]}),
      rows:() => [
        {id:'after', operation:'memory-search', client:'data-agent', at:'2026-01-03T10:16:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'first'}},
        {id:'sample', options:{homepage_sample:true}, operation:'memory-search', client:'web', at:'2026-01-03T09:18:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'first'}},
        {id:'web', operation:'memory-search', client:'web', total:0, at:'2026-01-03T09:15:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'first'}},
        {id:'other-context', operation:'memory-search', client:'data-agent', at:'2026-01-03T09:12:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'second'}},
        {id:'agent', operation:'memory-search', client:'data-agent', total:1, at:'2026-01-03T09:10:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'first'}}
      ]
    }
  }
  const first = homepageSummary(service)
  assert.deepEqual(first.connections, {workspaces:1, products:2, scenes:1, unclassified:0, boundProjects:1, directories:2})
  assert.deepEqual(first.projectLinks, [
    {project:'测试项目', directory:'first'}, {project:'测试项目', directory:'second'},
    {project:'未链接产品', directory:null}, {project:'未链接场景', directory:null}
  ])
  assert.equal(first.task.id, 'recent')
  assert.equal(first.task.status, 'running')
  assert.equal(first.task.knowledge, null)
  assert.deepEqual(first.memoryUsage.slice(0,5).map(row => row.taskId),
    ['newer-closed', 'newer-closed', 'newer-closed', 'recent', 'recent'])
  assert.equal(first.memoryUsage[0].memoryId, 'business:' + JSON.stringify(['team','native/673b5184-44aa-47ec-87e2-d47535d098ff']))
  assert.equal(first.taskFilter, null)
  assert.deepEqual(homepageSummary(service, '失效的任务标识').memoryUsage, first.memoryUsage)
  assert.equal(first.memory.pending, 1)
  assert.equal(first.memory.latest.title, '核验口径')
  assert.equal(first.recalls.items[0].total, 2)
  assert.equal(first.searchHistoryTotal, 1)
  assert.deepEqual(first.tasks.map(row => row.id), ['recent', 'recent', 'newer-closed', 'old'])
  assert.equal(first.tasks.filter(row => row.active).length, 2)
  assert.notEqual(first.tasks[0].key, first.tasks[1].key)
  const finished = first.tasks.find(row => row.id === 'newer-closed')
  assert.equal(finished.directory, 'first')
  assert.equal(finished.startedAt, start.getTime())
  assert.equal(finished.finishedAt, end.getTime())
  assert.equal(finished.recallCount, 1)
  assert.equal(finished.usageCount, 2)
  assert.equal(first.tasks.find(row => row.id === 'old').recallCount, null)
  const scoped = homepageSummary(service, finished.key)
  assert.deepEqual(scoped.taskFilter, {key:finished.key, id:finished.id, project:finished.project, recallAvailable:true,
    profileScope:{workspace_id:'team',project_id:'P1',context_id:'first'}})
  assert.equal(scoped.recalls.total, 2)
  assert.equal(scoped.searchHistoryTotal, first.searchHistoryTotal)
  assert.deepEqual(scoped.recalls.items.map(row => [row.id, row.total]), [['web',0], ['agent',1]])
  assert.equal(scoped.memoryUsage.length, 3)
  assert.ok(scoped.memoryUsage.every(row => row.taskKey === finished.key))
  const missingTimeline = homepageSummary(service, first.task.key)
  assert.equal(missingTimeline.taskFilter.recallAvailable, false)
  assert.deepEqual(missingTimeline.recalls, {total:0, items:[]})
  assert.deepEqual(missingTimeline.memoryUsage, [])
  writeTask('second', 'recent', 'completed', new Date('2026-01-02'), index)
  assert.equal(homepageSummary(service).task.status, 'reviewed')
  const second = homepageSummary(service, first.task.key)
  assert.equal(second.task.status, 'completed')
  const repeatedTaskUsage = homepageSummary(service).memoryUsage.filter(row => row.taskId === 'recent')
  assert.deepEqual(new Set(repeatedTaskUsage.map(row => row.taskKey)), new Set(
    second.tasks.filter(row => row.id === 'recent').map(row => row.key)
  ))
  assert.ok(second.memoryUsage.every(row => row.taskKey === first.task.key))
  assert.deepEqual(second.task.knowledge, {adopted:1, partial:1, unresolved:1, items:[
    {title:'业务口径.md', disposition:'adopted',
      memoryId:'business:' + JSON.stringify(['team','native/673b5184-44aa-47ec-87e2-d47535d098ff'])},
    {title:'分析方法.md|附注', disposition:'partial'},
    {title:'E', disposition:'unresolved'}
  ]})
  assert.ok(!JSON.stringify(second).includes('私有路径'))

  const planning = path.join(root, 'first', '.data-agent', 'analysis-runs', 'T901', 'planning')
  fs.mkdirSync(planning, {recursive:true})
  fs.writeFileSync(path.join(planning, 'task-registration.json'),
    JSON.stringify({task_id:'T901', started_at:'2026-01-03T08:00:00Z'}))
  const originalRows = service.searchHistory.rows
  service.searchHistory.rows = () => [
    ...originalRows(),
    {id:'planning-hit', task_id:'T901', client:'data-agent', operation:'memory-search', total:1,
      at:'2026-01-03T08:30:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'first'}},
    {id:'another-directory', task_id:'T901', client:'data-agent', operation:'memory-search', total:1,
      at:'2026-01-03T08:40:00Z', scope:{workspace_id:'team', project_id:'P1', context_id:'second'}}
  ]
  const draft = homepageSummary(service).tasks.find(row => row.id === 'T901')
  assert.equal(draft?.status, 'planning')
  assert.equal(homepageSummary(service, draft.key).taskFilter.recallMode, 'task')
  assert.deepEqual(homepageSummary(service, draft.key).recalls.items.map(row => row.id), ['planning-hit'])
  writeTask('first', 'T901', 'completed', new Date('2026-01-04'), null, {start, end})
  const promoted = homepageSummary(service, draft.key)
  assert.equal(promoted.task.status, 'completed')
  assert.equal(promoted.task.recallCount, 1)
  assert.deepEqual(promoted.recalls.items.map(row => row.id), ['planning-hit'])
})

test('首页检索摘要显示最近五条真实记录，包括零命中并排除试跑', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-homepage-recall-test-'))
  const history = new SearchHistory(root)
  const add = (query, options = {}) => history.record({
    query, operation:'global-recall', client:'web', scope:{kind:'all'}, options, hits:[]
  })
  for (let i = 1; i <= 6; i++) add('查询' + i)
  add('首页试跑', {homepage_sample:true})
  const data = history.recent()
  assert.equal(data.total, 6)
  assert.deepEqual(data.items.map(row => [row.query, row.total]), [['查询6',0], ['查询5',0], ['查询4',0], ['查询3',0], ['查询2',0]])
  assert.ok(data.items.every(row => history.get(row.id)?.query === row.query))
  for (const task_id of ['T001', 'T002', 'T001']) {
    history.record({query:'相同查询', operation:'memory-search', client:'data-agent', task_id,
      scope:{kind:'directory', workspace_id:'team', project_id:'P1', context_id:'first'}, hits:[]})
  }
  assert.deepEqual(history.rows().filter(row => row.query === '相同查询')
    .map(row => row.task_id).sort(), ['T001', 'T002'])
})
