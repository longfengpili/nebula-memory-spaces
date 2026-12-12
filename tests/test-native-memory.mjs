import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readCaptureReceipt, listCaptureReceipts } from '../lib/delivery/capture-receipts.mjs'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { ProjectMemory } from '../lib/project-memory.mjs'

test('SQLite 目录授权在重启后保留，项目关闭后所有目录均停止收录',t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-binding-authorization-'))
  MemoryDatabase.prepare(root).close()
  let service = new ProjectMemory(root)
  t.after(()=>{service.database.close();fs.rmSync(root,{recursive:true,force:true})})
  const {workspace_id} = service.management.createWorkspace({name:'绑定授权测试空间'})
  const {project_id} = service.management.createProject({workspace_id,name:'项目',project_type:'product'})
  const platform = path.join(root,'platform')
  const scopes = ['C001','C002'].map(context_id=>({workspace_id,project_id,context_id}))
  const projects = scopes.map(({context_id})=>{
    const work_directory = path.join(platform,context_id), project_path = path.join(work_directory,'.data-agent')
    fs.mkdirSync(project_path,{recursive:true})
    fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({
      schema_version:1,project_id,context_id,nebula:{workspace_id,port:8898}
    }))
    return {work_directory,project_path}
  })
  fs.writeFileSync(path.join(platform,'project-index.json'),JSON.stringify({schema_version:1,projects}))
  for (const {work_directory} of projects) service.registerDataAgent({data_agent_root:platform,work_directory})
  const state = service.native.load(workspace_id)
  for (let i=0;i<35;i++) state.items.push({
    id:'check-'+i, project_id, context_id:i%2?'C001':'C002', level:'project', status:'confirmed',
    title:'入库核对',scope:'本项目',definition:'同标识测试正文',concept_key:'capture-check-example',
    confirmed_at:'2026-01-01'
  })
  state.items.push({ ...state.items.at(-1), id:'foreign', project_id:'P999' })
  state.items.push({ id:'space-only', level:'company', status:'confirmed', scope:'全部项目',
    title:'空间核对',concept_key:'capture-check-example',definition:'同标识测试正文',confirmed_at:'2026-01-01',
    publication_mode:'confirmed_workspace_import', submission_source:'workspace_import', target_scope:'all_projects' })
  service.native.save(workspace_id,state)
  const first=service.captureCheck({...scopes[0],concept_key:'capture-check-example',top_k:5})
  const last=service.captureCheck({...scopes[0],concept_key:'capture-check-example',cursor:first.next_cursor})
  const hits=[...first.hits,...last.hits]
  assert.equal(first.hits.length,30)
  assert.equal(last.next_cursor,null)
  assert.equal(new Set(hits.map(hit=>hit.id)).size,36)
  assert.equal(hits.filter(hit=>hit.level==='company').length,1)
  assert(!hits.some(hit=>hit.path==='native/foreign'))
  const fuzzy=service.captureCheck({...scopes[0],query:'同标识测试正文',top_k:5})
  assert.equal(fuzzy.hits.length,5)
  assert.throws(()=>service.captureCheck({...scopes[0],context_id:'C999',concept_key:'capture-check-example'}),/绑定/)
  const policy = scope=>service.workflow('policy',scope)
  assert.equal(policy(scopes[0]).mode,'inherited')
  assert.equal(policy(scopes[1]).binding_enabled,null)
  service.workflow('revoke',scopes[0])
  service.workflow('authorize',{...scopes[1],authorization_ref:'第二目录单独授权'})
  service.database.close()
  service = new ProjectMemory(root)
  assert.equal(policy(scopes[0]).enabled,false)
  assert.equal(policy(scopes[1]).enabled,true)
  assert.equal(policy(scopes[1]).mode,'override')
  assert.throws(()=>service.workflow('capture',{...scopes[0],items:[]}),/授权/)
  assert.equal(service.workflow('capture',{...scopes[1],items:[]}).added,0)
  assert.equal(policy(scopes[1]).receipt_version,1)
  const scope = scopes[1], task_id = 'T001'
  const item = (concept_key,definition) => ({...scope,task_id,concept_key,definition,scope:'本项目',
    review_status:'self_checked',review_ref:'calculations/T001/result.md',evidence_refs:['calculations/T001/result.md']})
  const target = hits.at(-1)
  const targetFields = {target_id:target.id,target_concept_key:target.concept_key,target_revision:target.revision}
  const decisions = [
    {candidate:'original',action:'new',concept_key:'new-key',reason:'新定义'},
    {candidate:'disputed',action:'conflict',concept_key:target.concept_key,reason:'统计范围变化',...targetFields},
    {candidate:'identical',action:'reuse',reason:'与原定义相同',...targetFields},
    {candidate:'irrelevant',action:'skip',reason:'不作为知识收录'}
  ]
  const request = { ...scope,task_id,kind:'calculation',receipt_version:1,
    task_summary:{task_id,kind:'calculation'},decisions,items:[item('new-key','新定义'),item(target.concept_key,'另一种定义')] }
  const submit = (input,archive) => service.workflow('capture',input,archive)
  const receiptCount = () => service.database.db.prepare('SELECT count(*) AS n FROM capture_receipts').get().n
  assert.throws(()=>submit(request,()=>{ throw new Error('原件写入失败') }),/原件/)
  assert.equal(receiptCount(),0)
  assert.equal(service.native.load(workspace_id).items.filter(row=>row.task_id===task_id).length,0)
  const receipt = submit(request)
  assert.equal(receipt.kind,'calculation')
  assert.ok(Date.parse(receipt.issued_at))
  assert.deepEqual(receipt.outcomes.map(row=>row.status),['published','conflict_pending','reused','skipped'])
  assert.equal(new Set(receipt.outcomes.map(row=>row.outcome_id)).size,4)
  assert.ok(receipt.outcomes.every(row=>row.outcome_id))
  assert.equal(receipt.pending_conflicts[0].id,receipt.outcomes[1].review_candidate_id)
  assert.equal(receipt.outcomes[2].memory_id,target.id)
  assert.equal(receipt.outcomes[2].target_revision,target.revision)
  assert.deepEqual(submit(request,()=>assert.fail('重试不应再次执行归档')),receipt)
  assert.throws(()=>submit({...request,decisions:[]}),/发生变化/)
  const formal = {...request,kind:'formal',task_summary:{task_id,kind:'formal'}}
  const separate = submit(formal)
  assert.notEqual(separate.receipt_id,receipt.receipt_id)
  assert.notEqual(separate.outcomes[0].memory_id,receipt.outcomes[0].memory_id)
  const reuse = { ...request,task_id:'reuse',task_summary:{task_id:'reuse',kind:'calculation'},
    items:[],decisions:[decisions[2]] }
  assert.throws(()=>submit({...reuse,decisions:[{...decisions[2],target_revision:'old'}]}),/版本/)
  assert.equal(submit(reuse).outcomes[0].status,'reused')
  service.database.close()
  service = new ProjectMemory(root)
  assert.deepEqual(submit(request),receipt)
  const view = overrides => readCaptureReceipt(service,{...scope,kind:'calculation',task_id,...overrides})
  assert.equal(view({task_id:'unknown'}),null)
  assert.throws(()=>view({receipt_id:separate.receipt_id}),/编号/)
  assert.equal(view({...scopes[0]}),null)
  const before = view({receipt_id:receipt.receipt_id})
  assert.deepEqual(before.outcomes.map(row=>row.current_status),['published','conflict_pending','reused','skipped'])
  assert.equal(before.outcomes[0].current_version,1)
  assert.equal(before.outcomes[1].current_memory_id,null)
  const batch = listCaptureReceipts(service,scope,[{kind:'formal',task_id},{kind:'calculation',task_id}])
  assert.equal(batch.size,2)
  const decide = (row,decision) => service.workflow('resolve-conflict',{...scope,id:row.review_candidate_id,
    decision,confirmation_ref:'复核两项定义后决定',title:'核定口径',
    expected_conflict_ids:service.workflow('candidates',scope).items.find(item=>item.id===row.review_candidate_id)
      .conflicts.map(item=>item.id)})
  assert.throws(()=>service.database.transaction(()=>{
    decide(receipt.outcomes[1],'reject')
    assert.equal(view().outcomes[1].current_status,'rejected')
    throw new Error('撤销事务')
  }),/撤销事务/)
  assert.equal(view().outcomes[1].current_status,'conflict_pending')
  decide(receipt.outcomes[1],'reject')
  decide(separate.outcomes[1],'coexist')
  const rejected = view().outcomes[1], approved = view({kind:'formal'}).outcomes[1]
  assert.deepEqual([rejected.status,rejected.current_status,rejected.review_decision,rejected.review_reason],
    ['conflict_pending','rejected','reject','复核两项定义后决定'])
  assert.ok(Date.parse(rejected.reviewed_at))
  assert.equal(approved.current_status,'published')
  assert.equal(approved.current_version,1)
  assert.equal(approved.review_decision,'coexist')
  assert.equal(approved.current_memory_id,'business:'+JSON.stringify([workspace_id,'native/'+approved.review_candidate_id]))
  const replacement = {...request,task_id:'replace',task_summary:{task_id:'replace',kind:'calculation'},
    items:[{...item('new-key','更新定义'),task_id:'replace'}],
    decisions:[{candidate:'update-key',concept_key:'new-key',action:'new',reason:'新增定义'}]}
  const replaceReceipt = submit(replacement)
  decide(replaceReceipt.outcomes[0],'replace')
  const replaced = view().outcomes[0]
  assert.equal(replaced.current_status,'superseded')
  assert.equal(replaced.memory_id,receipt.outcomes[0].memory_id)
  assert.equal(replaced.current_memory_id,view({task_id:'replace'}).outcomes[0].current_memory_id)
  assert.notEqual(replaced.current_memory_id,replaced.memory_id)
  assert.equal(replaced.current_version,1)
  assert.deepEqual(submit(request),receipt)
  service.management.setAutomatic({workspace_id,project_id,enabled:false})
  assert.equal(view().receipt_id,receipt.receipt_id)
  service.workflow('revoke',scope)
  assert.equal(view().outcomes[1].review_decision,'reject')
  assert.throws(()=>submit(request),/授权/)
  assert.equal(policy(scopes[1]).binding_enabled,false)
  assert.equal(policy(scopes[1]).enabled,false)
  assert.throws(()=>service.workflow('capture',{...scopes[1],items:[]}),/授权/)
  assert.throws(()=>view({context_id:'C999'}),/未登记/)
  const revokedFile = path.join(projects[1].project_path,'memory-binding.json')
  const revoked = JSON.parse(fs.readFileSync(revokedFile,'utf8'))
  delete revoked.nebula
  fs.writeFileSync(revokedFile,JSON.stringify(revoked))
  assert.throws(()=>view(),/绑定/)
})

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
  service.management.renameProject({ workspace_id: 'alpha', project_id: scope.project_id, name: '产品显示名' })
  assert.ok(service.projects('alpha').every(row => row.name === '产品显示名'))
  assert.deepEqual(service.management.projects('alpha').items[0].context_ids, ['C001', 'C002'])
  const item = {
    project_id: scope.project_id, context_id: scope.context_id, task_id: 'delivery',
    concept_key: 'test-funnel', scope: '测试项目', definition: '关卡漏斗统计首次到达',
    review_status: 'self_checked', review_ref: 'calculations/delivery/result.md',
    evidence_refs: ['calculations/delivery/result.md']
  }
  const execute = (action, input) => service.workflow(action, { ...scope, ...input })
  const query = { ...scope, query: '关卡漏斗', layered: true }
  assert.throws(() => execute('capture', { items: [item] }), /授权/)
  const explicit = execute('authorize', { authorization_ref: '测试授权' })
  assert.equal(explicit.enabled,false)
  assert.equal(explicit.binding_enabled,true)
  assert.equal(explicit.project_enabled,false)
  service.management.setAutomatic({...scope,enabled:true})
  const secondPolicy = (action,input={})=>service.workflow(action,{...secondContext,...input})
  assert.equal(secondPolicy('policy').mode,'inherited')
  assert.equal(secondPolicy('revoke').enabled,false)
  assert.equal(execute('policy',{}).enabled,true)
  const restarted = new ProjectMemory(service.root)
  assert.equal(restarted.workflow('policy',secondContext).enabled,false)
  assert.equal(restarted.workflow('policy',scope).authorization_ref,'测试授权')
  assert.throws(()=>secondPolicy('capture',{items:[{...item,context_id:secondContext.context_id}]}),/授权/)
  assert.equal(secondPolicy('authorize',{authorization_ref:'第二目录授权'}).enabled,true)
  assert.deepEqual(execute('capture', { items: [item] }), { added: 1, existing: 0, published: 1 })
  assert.deepEqual(execute('capture', { items: [item] }), { added: 0, existing: 1, published: 1 })
  assert.throws(() => execute('capture', { items: [{ ...item, definition: '变更' }] }), /冲突/)
  assert.deepEqual(execute('candidates', {}).items, [])
  const [candidate] = execute('history', {}).items
  assert.equal(candidate.status, 'confirmed')
  assert.equal(candidate.publication_mode, 'automatic_delivery')
  assert.deepEqual(service.search(query).hits.map(hit => hit.review_status), ['self_checked'])
  assert.ok(service.diagram().nodes.some(node => node.business?.path === 'native/' + candidate.id))
  const companyDraft = {
    level: 'company', sources: [candidate.id], authority_ref: '公司权威口径记录',
    title: '公司关卡漏斗', definition: '关卡漏斗统计首次到达', scope: '公司项目',
    targets: [scope.project_id], proposer: 'maintainer'
  }
  const initialCompany = execute('propose', companyDraft)
  assert.throws(() => execute('promote', { id: initialCompany.id, confirmation_ref: '批准' }), /审核/)
  assert.throws(() => execute('review', { id: initialCompany.id, decision: 'FAIL' }), /不通过原因/)
  const declined = execute('review', { id: initialCompany.id, decision: 'FAIL', evidence_ref: '初审' })
  assert.equal(declined.status, 'review_failed')
  assert.throws(() => execute('review', { id: initialCompany.id, decision: 'PASS' }), /重新送审/)
  const company = execute('propose', { ...companyDraft, supersedes_id:initialCompany.id, title:'公司关卡漏斗修订' })
  assert.equal(company.status, 'pending')
  assert.deepEqual(company.reviews, [])
  const supersededCompany = execute('history', {}).items.find(row=>row.id===initialCompany.id)
  assert.equal(supersededCompany.superseded_by, company.id)
  assert.equal(supersededCompany.reviews.at(-1).evidence_ref, '初审')
  const approved = execute('review', { id: company.id, reviewer: 'reviewer', decision: 'PASS', evidence_ref: '复审' })
  assert.equal(approved.status, 'confirmed')
  assert.equal(approved.confirmation_ref, '复审')
  assert.equal(approved.reviews.at(-1).channel, 'api')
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
  service.management.setAutomatic({...other,enabled:true})
  foreign('authorize', { authorization_ref: '隔离公司测试授权' })
  foreign('capture', { items: [
    { ...item, project_id: other.project_id, task_id: 'foreign', concept_key: 'another-project' }
  ] })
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
  const { batches:ordinaryRecall } = reopened.ordinaryDiagram.recall({ ...config, workspaces:reopened.workspaces() }, '主库完整正文', 5)
  assert.ok(ordinaryRecall.some(batch => batch.hits.some(hit => hit.title === '主库完整正文 2')))
  const { batches:mcpRecall } = reopened.ordinaryDiagram.recall({ ...config, workspaces:reopened.workspaces() }, '独立 MCP 默认库', 5)
  assert.ok(mcpRecall.flatMap(batch => batch.hits).some(hit => hit.workspace.startsWith('MCP 默认空间')))
  const { batches:namespaceRecall } = reopened.ordinaryDiagram.recall({ ...config, workspaces:reopened.workspaces() }, '普通分库记忆', 5)
  assert.ok(namespaceRecall.flatMap(batch => batch.hits).some(hit => hit.workspace.endsWith(' / notes')))
  assert.equal(catalog.items.length, 9)
  const mainItem = catalog.items.find(item => item.title === '主库完整正文 2')
  assert.equal(reopened.catalogSource(config, mainItem.id).text, '主库完整正文 2')
  const projectItem = catalog.items.find(item => item.title === 'another-project')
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
  assert.deepEqual(reopened.search({ ...query, ...secondContext, include_personal: false }).hits.map(hit => hit.level), ['project', 'company'])
  inSecondContext('capture', { items: [{ ...item, context_id: secondContext.context_id }] })
  const [secondCandidate] = inSecondContext('history', {}).items
  draftFromSecondContext.sources.push(secondCandidate.id)
  const future = inSecondContext('propose', draftFromSecondContext)
  const revokedFile = path.join(projects[0].project_path, 'memory-binding.json')
  const revoked = JSON.parse(fs.readFileSync(revokedFile))
  delete revoked.nebula
  fs.writeFileSync(revokedFile, JSON.stringify(revoked))
  assert.throws(() => inSecondContext('review', { id: future.id, reviewer: 'reviewer', decision: 'PASS', evidence_ref: '核对' }), /来源/)
  assert.deepEqual(inSecondContext('candidates', {}).items.find(row => row.id === future.id).reviews, [])
  assert.throws(() => inSecondContext('propose', draftFromSecondContext), /来源/)
  assert.deepEqual(reopened.management.boundDirectories(scope).map(item => [item.context_id, item.status]),
    [['C001','local_invalid'], ['C002','local_valid']])
  assert.throws(() => reopened.search(query), /撤回/)
  assert.throws(() => execute('capture', { items: [item] }), /撤回/)
  const retained = reopened.catalogOverview(config).items.find(entry => entry.title === item.concept_key)
  assert.match(reopened.catalogSource(config, retained.id).text, /关卡漏斗统计首次到达/)
  const finalBinding = path.join(projects[2].project_path, 'memory-binding.json')
  const originalSecond = JSON.parse(fs.readFileSync(finalBinding))
  const { nebula: _connection, ...identity } = originalSecond
  fs.writeFileSync(finalBinding, JSON.stringify(identity))
  assert.ok(reopened.management.boundDirectories(scope).every(item => item.status === 'local_invalid'))
  assert.equal(reopened.management.projects('alpha').items[0].contexts, 0)
  assert.ok(reopened.catalogOverview(config).items.some(entry => entry.id === retained.id))
  assert.throws(() => reopened.search({ ...query, ...secondContext }), /撤回/)
  fs.writeFileSync(finalBinding, JSON.stringify(originalSecond))
  reopened.registerDataAgent({ data_agent_root: platform, work_directory: projects[2].work_directory })
  assert.equal(reopened.management.projects('alpha').items[0].contexts, 1)
  const after = reopened.search({ ...query, ...secondContext, include_personal: false })
  assert.deepEqual(after.hits.map(hit => hit.level), ['project', 'project'])
  assert.equal(after.review_required[0].path, 'native/' + company.id)
  assert.equal(fs.existsSync(path.join(platform, 'knowledge')), false)
  const submit = (action, input) => reopened.workflow(action, { ...secondContext, ...input })
  submit('authorize', { authorization_ref:'MCP 测试授权' })
  const note = { title:'MCP 审核测试', concept_key:'mcp-note', applicability:'测试项目', text:'待确认业务定义' }
  const submitted = submit('submit-note', note)
  assert.equal(submitted.status, 'pending')
  assert.equal(submit('submit-note', note).id, submitted.id)
  assert.equal(reopened.search({ ...secondContext, query:note.text }).hits.length, 0)
  submit('confirm', { id:submitted.id, title:note.title, confirmation_ref:'测试确认' })
  assert.equal(reopened.search({ ...secondContext, query:note.text }).hits[0].title, note.title)
  const unconfirmed = submit('submit-note', { ...note, concept_key:'another' })
  submit('revoke', {})
  assert.throws(() => submit('confirm', { id:unconfirmed.id, title:note.title, confirmation_ref:'撤回后确认' }), /授权/)
  assert.throws(() => submit('submit-note', { ...note, concept_key:'new' }), /授权/)
})

test('memory management creates spaces and unbound projects and persists policies', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-settings-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const service = new ProjectMemory(root)
  const space = service.management.createWorkspace({ name: '测试公司' })
  assert.equal(service.management.createWorkspace({ name: '测试公司' }).workspace_id, space.workspace_id)
  const workspace_id = space.workspace_id
  const project = service.management.createProject({ workspace_id, name: '未接入的产品', project_type: 'product' })
  assert.deepEqual(service.management.projects(workspace_id).items, [{ ...project, contexts: 0, context_ids: [], auto_memory: true }])
  assert.deepEqual(service.projects(workspace_id), [])
  const renamedSpace = service.management.renameWorkspace({ workspace_id, name: '重命名后的空间' })
  assert.equal(renamedSpace.workspace_id, workspace_id)
  assert.equal(service.workspace(workspace_id).name, '重命名后的空间')
  service.management.createWorkspace({ name: '另一个空间' })
  assert.throws(() => service.management.renameWorkspace({ workspace_id, name: '另一个空间' }), /已被使用/)
  const renamedProject = service.management.renameProject({
    workspace_id, project_id: project.project_id, name: '重命名后的产品'
  })
  assert.equal(renamedProject.project_id, project.project_id)
  assert.equal(service.management.projects(workspace_id).items[0].name, '重命名后的产品')
  const values = { workspace_id, project_id: project.project_id }
  assert.equal(service.management.setAutomatic({ ...values, enabled: true }).enabled, true)
  assert.equal(service.management.projects(workspace_id).items[0].auto_memory, true)
  assert.equal(service.management.setAutomatic({ ...values, enabled: false }).enabled, false)
  assert.throws(() => service.management.setAutomatic({ ...values, project_id: 'P8888', enabled: true }), /当前空间/)
  assert.throws(() => service.management.createProject({ workspace_id, name: '重命名后的产品', project_type: 'scene' }), /类型/)
  const optOut = { workspace_id, name: '关闭自动记忆的项目', project_type: 'product' }
  const disabled = service.management.createProject({ ...optOut, auto_memory: false })
  assert.equal(disabled.auto_memory, false)
  assert.equal(service.native.load(workspace_id).policies[disabled.project_id], undefined)
  assert.deepEqual(service.management.createProject(optOut), disabled)
  const draft = { workspace_id, name: '新建时授权的场景', project_type: 'scene' }
  assert.throws(() => service.management.createProject({ ...draft, auto_memory:'true' }), /自动记忆/)
  const enabled = service.management.createProject({ ...draft, auto_memory:true })
  assert.equal(enabled.auto_memory, true)
  const reopened = new ProjectMemory(root)
  assert.equal(reopened.management.projects(workspace_id).items.find(item => item.project_id === enabled.project_id).auto_memory, true)
  const authorization = reopened.native.load(workspace_id).policies[enabled.project_id]
  assert.match(authorization.authorization_ref, /新建项目/)
  assert.equal(reopened.management.createProject({ ...draft, auto_memory:false }).auto_memory, true)
  assert.throws(() => reopened.management.createProject({
    workspace_id, name:'重命名后的产品', project_type:'product', auto_memory:true
  }), /项目设置/)
  assert.deepEqual(reopened.native.load(workspace_id).policies[enabled.project_id], authorization)
  assert.equal(reopened.native.load(workspace_id).policies[project.project_id].enabled, false)
  assert.throws(() => reopened.management.renameProject({ ...values, name:draft.name, auto_memory:true }), /同名/)
  assert.throws(() => reopened.management.renameProject({ ...values, name:'未保存设置', auto_memory:'true' }), /自动记忆/)
  assert.equal(reopened.native.load(workspace_id).policies[project.project_id].enabled, false)
  const settings = { ...values, name:'已保存项目设置' }
  assert.equal(reopened.management.renameProject({ ...settings, auto_memory:true }).auto_memory, true)
  const savedProject = new ProjectMemory(root).management.projects(workspace_id).items
    .find(item => item.project_id === project.project_id)
  assert.equal(savedProject.name, settings.name)
  assert.equal(savedProject.auto_memory, true)
  assert.equal(reopened.management.renameProject(settings).auto_memory, true)
  assert.equal(reopened.management.renameProject({ ...settings, auto_memory:false }).auto_memory, false)
  const disabledPolicy = new ProjectMemory(root).native.load(workspace_id).policies[project.project_id]
  assert.equal(disabledPolicy.enabled, false)
  assert.ok(disabledPolicy.revoked_at)
  assert.deepEqual(service.management.behavior(), { auto_strengthen: true, auto_forget: true })
  service.management.setBehavior({ auto_strengthen: true, auto_forget: false })
  const prefs = path.join(root, 'settings', 'memory-behavior.json')
  const paused = JSON.parse(fs.readFileSync(prefs, 'utf8')).auto_forget_paused_at
  assert.ok(Number.isFinite(paused))
  service.management.setBehavior({ auto_strengthen: false, auto_forget: false })
  assert.equal(JSON.parse(fs.readFileSync(prefs, 'utf8')).auto_forget_paused_at, paused)
  assert.deepEqual(new ProjectMemory(root).management.behavior(), { auto_strengthen: false, auto_forget: false })
})
