import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { homepageSummary } from '../lib/homepage-summary.mjs'

test('首页从已核验的绑定汇总，并只关联最新任务自己的知识使用记录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-homepage-test-'))
  const writeTask = (directory, task, status, date, index) => {
    const run = path.join(root, directory, '.data-agent', 'analysis-runs', task)
    fs.mkdirSync(path.join(run, 'artifacts', 'orchestrator'), {recursive:true})
    const file = path.join(run, 'state.json')
    fs.writeFileSync(file, JSON.stringify({task_id:task, status}))
    fs.utimesSync(file, date, date)
    if (index) fs.writeFileSync(path.join(run, 'artifacts', 'orchestrator', 'knowledge-usage.md'), index)
  }
  const index = [
    '## 已发布知识的使用', '| 路径 | 问题 | 阶段 | 用途 | 证据 | 最终处置 | 原始证据 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| 私有路径 | A | 分析 | B | C | 采用 | D |',
    '| 私有路径\\|附注 | A | 分析 | B | C | **部分采用** | D |',
    '| E | A | 分析 | B | C | 待核实 | D |',
    '## 版本变化与未决事项', '| E | A | 分析 | B | C | 采用 | D |'
  ].join('\n')
  writeTask('first', 'old', 'completed', new Date('2026-01-01'), index)
  writeTask('second', 'recent', 'running', new Date('2026-01-02'))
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
      {project_id:'P1', project_type:'product'}, {project_id:'P2', project_type:'product'},
      {project_id:'P3', project_type:'scene'}
    ]})},
    native:{load:() => state},
    searchHistory:{latest:() => ({query:'查询', client:'data-agent', total:2})}
  }
  const first = homepageSummary(service)
  assert.deepEqual(first.connections, {workspaces:1, products:2, scenes:1, unclassified:0, boundProjects:1, directories:2})
  assert.equal(first.task.id, 'recent')
  assert.equal(first.task.status, 'running')
  assert.equal(first.task.knowledge, null)
  assert.equal(first.memory.pending, 1)
  assert.equal(first.memory.latest.title, '核验口径')
  assert.equal(first.recall.total, 2)
  writeTask('second', 'recent', 'completed', new Date('2026-01-02'), index)
  const second = homepageSummary(service)
  assert.equal(second.task.status, 'completed')
  assert.deepEqual(second.task.knowledge, {adopted:1, partial:1, unresolved:1})
  assert.ok(!JSON.stringify(second).includes('私有路径'))
})
