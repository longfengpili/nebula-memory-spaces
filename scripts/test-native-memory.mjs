import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ProjectMemory } from '../lib/project-memory.mjs'

test('native workspace keeps delivery, confirmation and upgrades without a knowledge vault', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-native-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const platform = path.join(root, 'platform')
  fs.mkdirSync(platform)
  const service = new ProjectMemory(path.join(root, 'spaces'))
  for (const workspace_id of ['alpha', 'beta']) {
    service.createWorkspace({ workspace_id, name: workspace_id, storage: 'native' })
  }
  const scopes = [
    { workspace_id: 'alpha', project_id: 'P000001', context_id: 'C001' },
    { workspace_id: 'beta', project_id: 'P000002', context_id: 'C001' },
    { workspace_id: 'alpha', project_id: 'P000001', context_id: 'C002' }
  ]
  const projects = scopes.map(scope => {
    const work_directory = path.join(root, [scope.workspace_id, scope.project_id, scope.context_id].join('-'))
    const project_path = path.join(work_directory, '.data-agent')
    fs.mkdirSync(project_path, { recursive: true })
    fs.writeFileSync(path.join(project_path, 'memory-binding.json'), JSON.stringify({
      schema_version: 1, project_id: scope.project_id, context_id: scope.context_id,
      nebula: { workspace_id: scope.workspace_id, port: 8898 }
    }))
    return { work_directory, project_path }
  })
  fs.writeFileSync(path.join(platform, 'project-index.json'), JSON.stringify({ schema_version: 1, projects }))
  projects.forEach(({ work_directory }) => service.registerDataAgent({ data_agent_root: platform, work_directory }))
  const [scope, other, secondContext] = scopes
  const item = {
    project_id: scope.project_id, context_id: scope.context_id, task_id: 'delivery',
    concept_key: 'test-funnel', scope: '测试项目', definition: '关卡漏斗统计首次到达',
    review_status: 'self_checked', review_ref: 'calculations/delivery/result.md',
    evidence_refs: ['calculations/delivery/result.md']
  }
  const execute = (action, input) => service.workflow(action, { ...scope, ...input })
  const query = { ...scope, query: '关卡漏斗', layered: true, include_personal: true }
  assert.throws(() => execute('capture', { items: [item] }), /授权/)
  execute('authorize', { authorization_ref: '测试授权' })
  assert.equal(execute('capture', { items: [item] }).added, 1)
  assert.equal(execute('capture', { items: [item] }).added, 0)
  assert.throws(() => execute('capture', { items: [{ ...item, definition: '变更' }] }), /冲突/)
  const [candidate] = execute('candidates', {}).items
  assert.equal(service.search(query).hits.length, 0)
  execute('confirm', { id: candidate.id, title: '测试关卡漏斗', confirmation_ref: '测试确认' })
  assert.deepEqual(service.search(query).hits.map(hit => hit.level), ['project'])
  const company = execute('propose', {
    level: 'company', sources: [candidate.id], authority_ref: '公司权威口径记录',
    title: '公司关卡漏斗', definition: '关卡漏斗统计首次到达', scope: '公司项目',
    targets: [scope.project_id], proposer: 'maintainer'
  })
  assert.throws(() => execute('promote', { id: company.id, confirmation_ref: '批准' }), /审核/)
  assert.throws(() => execute('review', { id: company.id, reviewer: 'maintainer', decision: 'PASS', evidence_ref: '核对' }), /独立/)
  execute('review', { id: company.id, reviewer: 'reviewer', decision: 'FAIL', evidence_ref: '初审' })
  execute('review', { id: company.id, reviewer: 'reviewer', decision: 'PASS', evidence_ref: '复审' })
  execute('promote', { id: company.id, confirmation_ref: '公司发布确认' })
  assert.throws(() => execute('propose', {
    level: 'personal', sources: [company.id], title: 'P1 关卡漏斗方法',
    definition: '关卡漏斗按步骤核对事件', scope: '分析方法', proposer: 'maintainer'
  }), /内部标识/)
  const personal = execute('propose', {
    level: 'personal', sources: [company.id], title: '关卡漏斗方法', concept_key: 'P000001',
    definition: '关卡漏斗按步骤核对事件', scope: '分析方法', proposer: 'maintainer'
  })
  assert.throws(() => execute('promote', { id: personal.id, confirmation_ref: '确认' }), /授权/)
  execute('promote', { id: personal.id, confirmation_ref: '确认', portable: true })
  const reopened = new ProjectMemory(service.root)
  const foreign = (action, args) => service.workflow(action, { ...other, ...args })
  foreign('authorize', { authorization_ref: '隔离公司测试授权' })
  foreign('capture', { items: [
    { ...item, project_id: other.project_id, task_id: 'foreign' },
    { ...item, project_id: other.project_id, task_id: 'pending' }
  ] })
  const [foreignCandidate] = foreign('candidates', {}).items
  foreign('confirm', { id: foreignCandidate.id, title: '另一个公司项目', confirmation_ref: '测试确认' })
  const ordinary = path.join(service.root, 'ordinary', 'beta', '__ns__', 'notes')
  fs.mkdirSync(ordinary, { recursive: true })
  fs.writeFileSync(path.join(ordinary, 'nodes.jsonl'), [
    { id: 'note', text: '普通分库记忆', kind: 'fact', ts: 10 },
    { id: 'old', text: '已删除', deleted: true }
  ].map(row => JSON.stringify(row)).join('\n'))
  const mcpDefault = path.join(root, 'mcp-default')
  fs.mkdirSync(mcpDefault)
  fs.writeFileSync(path.join(mcpDefault, 'nodes.jsonl'),
    JSON.stringify({ id: 'note', text: '独立 MCP 默认库', kind: 'fact', ts: 10 }))
  const diagram = reopened.diagram({
    dataDir: path.join(root, 'ordinary'), mcpDirs: [path.join(root, 'ordinary'), mcpDefault]
  })
  assert.deepEqual(diagram.nodes.filter(node => node.business).map(node => node.business.level).sort(),
    ['company', 'personal', 'project', 'project'])
  assert.equal(new Set(diagram.nodes.map(node => node.id)).size, 6)
  assert.deepEqual(diagram.nodes.filter(node => !node.business).map(node => node.text).sort(),
    ['普通分库记忆', '独立 MCP 默认库'])
  const primary = path.join(root, 'primary')
  fs.mkdirSync(primary)
  fs.writeFileSync(path.join(primary, 'nodes.jsonl'), Array.from({ length: 3 }, (_, i) =>
    JSON.stringify({ id: 'note-' + i, text: '主库完整正文 ' + i, kind: 'fact', ts: i })).join('\n'))
  const config = { dataDir: primary, mcpDirs: [mcpDefault], graphNodes: 1 }
  const catalog = reopened.catalogOverview(config)
  assert.equal(catalog.items.length, 9)
  const mainItem = catalog.items.find(item => item.title === '主库完整正文 2')
  assert.equal(reopened.catalogSource(config, mainItem.id).text, '主库完整正文 2')
  const projectItem = catalog.items.find(item => item.title === '另一个公司项目')
  assert.equal(projectItem.project_name, path.basename(projects[1].work_directory))
  assert.match(reopened.catalogSource(config, projectItem.id).text, /关卡漏斗统计首次到达/)
  assert.throws(() => reopened.catalogSource(config, '../nodes.jsonl'), /找不到/)
  assert.deepEqual(fs.readdirSync(ordinary), ['nodes.jsonl'])
  assert.equal(diagram.edges.length, 1)
  assert.ok(diagram.edges[0].every((id, i) => i === 2 || diagram.nodes.some(node => node.id === id)))
  const method = diagram.nodes.find(node => node.business?.level === 'personal')
  assert.match(reopened.diagramSource(method.business).text, /关卡漏斗按步骤核对事件/)
  // A different company's confirmed project is on the same diagram, but normal search stays scoped.
  assert.deepEqual(reopened.search(query).hits.map(hit => hit.level), ['project', 'company', 'personal'])
  assert.deepEqual(reopened.search({ ...query, ...other, include_personal: false }).hits.map(hit => hit.level), ['project'])
  assert.deepEqual(reopened.search({ ...query, ...other }).hits.map(hit => hit.level), ['project', 'personal'])
  const portable = JSON.parse(fs.readFileSync(path.join(service.root, 'native-personal', personal.id + '.json')))
  assert.match(portable.concept_key, /^method-/)
  assert.deepEqual(Object.keys(portable).sort(),
    ['id', 'title', 'definition', 'concept_key', 'confirmed_at', 'scope', 'level'].sort())
  const draftFromSecondContext = {
    level: 'company', sources: [candidate.id], authority_ref: '公司权威口径记录',
    title: '另一上下文的公司口径', definition: item.definition, scope: '公司项目',
    targets: [scope.project_id], proposer: 'maintainer'
  }
  const inSecondContext = (action, args) => service.workflow(action, { ...secondContext, ...args })
  assert.deepEqual(reopened.search({ ...query, ...secondContext, include_personal: false }).hits.map(hit => hit.level), ['company'])
  inSecondContext('capture', { items: [{ ...item, context_id: secondContext.context_id }] })
  const [secondCandidate] = inSecondContext('candidates', {}).items
  inSecondContext('confirm', { id: secondCandidate.id, title: '第二个上下文', confirmation_ref: '确认' })
  draftFromSecondContext.sources.push(secondCandidate.id)
  const future = inSecondContext('propose', draftFromSecondContext)
  inSecondContext('review', { id: future.id, reviewer: 'reviewer', decision: 'PASS', evidence_ref: '核对' })
  const revokedFile = path.join(projects[0].project_path, 'memory-binding.json')
  const revoked = JSON.parse(fs.readFileSync(revokedFile))
  delete revoked.nebula
  fs.writeFileSync(revokedFile, JSON.stringify(revoked))
  assert.throws(() => inSecondContext('promote', { id: future.id, confirmation_ref: '批准' }), /来源/)
  assert.throws(() => inSecondContext('propose', draftFromSecondContext), /来源/)
  const after = reopened.search({ ...query, ...secondContext, include_personal: false })
  assert.deepEqual(after.hits.map(hit => hit.level), ['project'])
  assert.equal(after.review_required[0].path, 'native/' + company.id)
  assert.equal(fs.existsSync(path.join(platform, 'knowledge')), false)
})
