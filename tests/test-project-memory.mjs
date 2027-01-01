import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ProjectMemory } from '../lib/project-memory.mjs'
import { personalProfileDirectory } from '../lib/storage-paths.mjs'

const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value))
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-spaces-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const service = new ProjectMemory(path.join(root, 'spaces'))
  function addCompany(name) {
    const home = path.join(root, name)
    const project = path.join(home, 'work')
    const records = path.join(project, '.data-agent')
    const platform = path.join(home, 'platform')
    const memory = path.join(platform, 'knowledge', 'memory', 'P001')
    fs.mkdirSync(memory, { recursive: true })
    fs.mkdirSync(records, { recursive: true })
    writeJson(path.join(platform, 'project-index.json'), { schema_version: 1, projects: [
      { work_directory: project, project_path: records }
    ] })
    writeJson(path.join(records, 'memory-binding.json'), { schema_version: 1, project_id: 'P001', context_id: 'C001' })
    service.createWorkspace({ workspace_id: name, name, data_agent_root: platform })
    service.bind({ workspace_id: name, work_directory: project })
    return { project, memory, platform, scope: { workspace_id: name, project_id: 'P001', context_id: 'C001' } }
  }
  return { root, service, addCompany }
}

function page(work, file, data = {}) {
  const p = path.join(work.memory, file + '.md')
  const attributes = {
    type: 'project_memory', status: 'confirmed', project_id: 'P001', context_ids: ['C001'],
    concept_key: 'funnel', scope: '注册后观察', confirmed_at: '2025-01-01',
    confirmation_ref: 'analysis-runs/R1/planning/confirmations.json', source_ids: ['S000001/v001'],
    aliases: ['注册漏斗', 'dws_funnel_di'], ...data
  }
  fs.writeFileSync(p, ['---', ...Object.entries(attributes).map(([key, value]) => key + ': ' + JSON.stringify(value)),
    '---', '# 注册漏斗', '## 口径', '使用用户注册时间计算观察窗口。'].join('\n'))
  return p
}

test('同名项目按公司和上下文隔离，画像仅取显式标记的确认页', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const b = addCompany('beta')
  page(a, 'current')
  page(a, 'timezone', { concept_key: 'timezone', project_profile: true })
  page(a, 'draft', { status: 'draft', project_profile: true })
  page(a, 'wrong-context', { context_ids: ['C002'] })
  page(b, 'different-company')
  assert.deepEqual(service.search({ ...a.scope, query: 'dws_funnel_di' }).hits.map(x => x.path),
    ['knowledge/memory/P001/current.md', 'knowledge/memory/P001/timezone.md'])
  assert.deepEqual(service.profile(a.scope).items.map(x => x.concept_key), ['timezone'])
  assert.throws(() => service.search({ ...a.scope, context_id: 'C002', query: '注册漏斗' }), /绑定/)
  assert.throws(() => service.bind({ workspace_id: 'beta', work_directory: a.project }), /登记/)
  assert.equal(service.search({ ...b.scope, query: 'dws_funnel_di' }).hits[0].path, 'knowledge/memory/P001/different-company.md')
})

test('版本冲突可见，检索不修改正式记忆，撤回立即生效', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const current = page(a, 'current', { versions: ['v2'] })
  page(a, 'old', { versions: ['v1'], scope: '历史窗口' })
  const query = { ...a.scope, query: '注册漏斗' }
  const original = fs.readFileSync(current)
  const first = service.search(query)
  assert.equal(first.conflicts[0].concept_key, 'funnel')
  assert.deepEqual(service.search(query), first)
  assert.deepEqual(fs.readFileSync(current), original)
  assert.equal(service.search({ ...query, version: 'v2' }).hits.length, 1)
  assert.deepEqual(service.search({ ...query, version: 'v3' }).hits, [])
  page(a, 'current', { status: 'withdrawn', versions: ['v2'] })
  assert.deepEqual(service.search({ ...query, version: 'v2' }).hits, [])
  assert.deepEqual(service.search({ ...query, query: 'unrelatedxyz' }).hits, [])
})

test('同一个已登记空间不能跨公司重复绑定，原文读取受上下文约束', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  page(a, 'current')
  page(a, 'wrong', { context_ids: ['C002'] })
  assert.throws(() => service.createWorkspace({
    workspace_id: 'beta', name: 'Another', data_agent_root: a.platform
  }), /归属/)
  assert.match(service.source({ ...a.scope, path: 'knowledge/memory/P001/current.md' }).text, /观察窗口/)
  assert.throws(() => service.source({ ...a.scope, path: 'knowledge/memory/P001/wrong.md' }), /不属于/)
  assert.throws(() => service.source({ ...a.scope, path: '../project-index.json' }), /不属于/)
})

test('HTTP、MCP 和 CLI 返回同一项目结果，MCP 旧入口走统一检索且遵守项目范围', async (t) => {
  const { root, service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const b = addCompany('beta')
  page(a, 'alpha-only')
  page(b, 'beta-only')
  const env = {
    ...process.env, NEBULA_SPACES_DIR: service.root, NEBULA_DATA_DIR: path.join(root, 'legacy'),
    MEMORY_NEBULA_DATA_DIR: path.join(root, 'http-legacy'), MEMORY_NEBULA_DISABLE_HINDSIGHT: '1',
    NEBULA_OWNER_DIRECTORY:path.join(root,'absent-owner'), HOME:path.join(root,'home'), USERPROFILE:path.join(root,'home'),
    NEBULA_WORKSPACE_ID: ''
  }
  // 原语义是未配置值走默认库。清掉宿主继承的设置。
  delete env.NEBULA_WORKSPACE_ID
  for(const key of ['NEBULA_TEAM_URL','NEBULA_TEAM_TOKEN','NEBULA_INSTANCE_ID']) delete env[key]
  fs.mkdirSync(env.NEBULA_DATA_DIR)
  const legacyLedger = path.join(env.NEBULA_DATA_DIR, 'nodes.jsonl')
  fs.writeFileSync(legacyLedger, '')
  const args = { ...a.scope, query: '注册漏斗' }
  const expected = service.search(args)
  const cli = execFileSync(process.execPath, ['bin/nebula.mjs', 'project', 'search', '--workspace', 'alpha',
    '--work-directory', a.project, '--query', args.query], { encoding: 'utf8', env })
  assert.deepEqual(JSON.parse(cli), expected)

  const oldRoot = process.env.NEBULA_SPACES_DIR
  process.env.NEBULA_SPACES_DIR = service.root
  const { handleProjectMemory } = await import('../lib/project-memory-http.mjs')
  const { MemoryNebulaServer } = await import('../lib/runtime/index.mjs')
  t.after(() => {
    if (oldRoot === undefined) delete process.env.NEBULA_SPACES_DIR
    else process.env.NEBULA_SPACES_DIR = oldRoot
  })
  const panel = Object.create(MemoryNebulaServer.prototype)
  panel.cfg = { personalProfileStore:true }
  panel.remember = async input => ({ received:input.kind })
  const server = http.createServer((req, res) => {
    if (req.url === '/') panel.servePanel(res)
    else if (req.url === '/api/profiles' && req.method === 'POST') panel.handle(req, res)
    else handleProjectMemory(req, res, new URL(req.url, 'http://127.0.0.1')).then(handled => {
      if (!handled) { res.writeHead(404); res.end() }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = 'http://127.0.0.1:' + server.address().port + '/api/memories/search?' + new URLSearchParams({ ...args, scope:'context' })
  let homepageFooter
  for (const current of ['/', '/memories', '/memory-reviews', '/memory-settings', '/memory-profiles']) {
    const response = await fetch(new URL(current, url))
    assert.equal(response.status, 200)
    const html = await response.text()
    const nav = html.match(/<nav class="site-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1]
    assert.ok(nav, `${current} 缺少统一导航`)
    if (current === '/' || current === '/memories') {
      assert.match(html,/role="tab"[^>]+aria-controls="memory-revisions"[^>]*>修订<\/button>/)
      assert.match(html,/id="memory-revisions"[^>]+role="tabpanel"/)
    }
    assert.deepEqual([...nav.matchAll(/href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(match => match.slice(1)), [
      ['/', '首页'], ['/memories', '记忆总览'], ['/memory-profiles', '画像管理'], ['/memory-reviews', '记忆审核'], ['/memory-settings', '设置'],
    ])
    assert.deepEqual([...nav.matchAll(/href="([^"]+)" aria-current="page"/g)].map(match => match[1]), [current])
    const header = html.match(/<header class="site-header">([\s\S]*?)<\/header>/)?.[1]
    assert.match(header, /id="tb-ver"[\s\S]*id="tb-mode"/)
    const footer = html.match(/<footer id="engine-footer"[^>]*>([\s\S]*?)<\/footer>/)?.[1]
    assert.match(footer, /id="quota-banner"[\s\S]*id="open-engine-diagnostics"[\s\S]*id="ws-btn"/)
    assert.doesNotMatch(footer, /id="tb-(ver|mode)"/)
    if (current === '/') homepageFooter = footer
    else assert.equal(footer, homepageFooter)
  }
  assert.equal((await fetch(url)).status, 200)
  assert.deepEqual(await (await fetch(url)).json(), expected)
  const allUrl = new URL('/api/memories/search', url)
  allUrl.searchParams.set('query', args.query)
  allUrl.searchParams.set('scope', 'global')
  assert.equal((await fetch(new URL('/api/project-memory/search', url))).status, 404)
  assert.equal((await fetch(new URL('/api/v1/memories/search', url))).status, 404)
  const invalidScope = new URL(allUrl)
  invalidScope.searchParams.set('project_id', args.project_id)
  assert.equal((await fetch(invalidScope)).status, 400)
  const mismatched = await fetch(allUrl, { headers:{ 'x-nebula-memory-root':'another-root' } })
  assert.equal(mismatched.status, 403)
  const historyUrl = new URL('/api/search-history', url)
  const historyTotal = async () => (await (await fetch(historyUrl)).json()).total
  const beforeRecall = await historyTotal()
  const global = await (await fetch(allUrl)).json()
  assert.ok(global.hits.some(hit => hit.title === expected.hits[0].title))
  assert.ok(global.recall.lexical.length)
  assert.equal(await historyTotal(), beforeRecall + 1)
  const globalHistory = (await (await fetch(historyUrl)).json()).items[0]
  const personalUrl = new URL(allUrl)
  personalUrl.searchParams.set('scope', 'personal')
  assert.equal((await fetch(personalUrl)).status, 200)
  assert.equal(await historyTotal(), beforeRecall + 2)
  const ledger = path.join(service.root, 'search-history', 'query.jsonl')
  const legacy = fs.readFileSync(ledger, 'utf8').trimEnd().split('\n').map(JSON.parse)
  legacy.find(row => row.id === globalHistory.id).operation = 'global-recall'
  fs.writeFileSync(ledger, legacy.map(row => JSON.stringify(row) + '\n').join(''))
  const rerunUrl = new URL('/api/search-history/'+globalHistory.id+'/reruns', url)
  const replayed = await fetch(rerunUrl, { method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({id:globalHistory.id}) })
  assert.deepEqual(await replayed.json(), global)
  const historyAfterReplay = await (await fetch(historyUrl)).json()
  assert.equal(historyAfterReplay.total, beforeRecall + 2)
  assert.equal(historyAfterReplay.items[0].id, globalHistory.id)
  assert.equal(historyAfterReplay.items[0].client, 'web')
  assert.equal(historyAfterReplay.items[0].operation, 'memory-search')
  const entryUrl = new URL('/api/search-history/'+globalHistory.id, url)
  const beforePreview = await (await fetch(entryUrl)).json()
  allUrl.searchParams.set('client_source', 'web')
  allUrl.searchParams.set('homepage_sample', 'true')
  assert.deepEqual(await (await fetch(allUrl)).json(), global)
  assert.equal(await historyTotal(), beforeRecall + 2)
  assert.deepEqual(await (await fetch(entryUrl)).json(), beforePreview)
  for (let i = 1; i <= 6; i++) {
    service.searchHistory.record({ query:'有命中的历史 ' + i, operation:'global-recall',
      scope:{kind:'all'}, hits:[{title:'记忆 ' + i}] })
  }
  service.searchHistory.record({ query:'最新但无命中', operation:'global-recall', scope:{kind:'all'}, hits:[] })
  const protectedPath = new URL('/api/search-history/recent-hits', url)
  assert.equal((await fetch(protectedPath,{method:'DELETE'})).status,405)
  const invalidClear = await fetch(historyUrl,{method:'DELETE',headers:{'content-type':'application/json'},body:'{}'})
  assert.equal(invalidClear.status,400)
  const removed = await fetch(entryUrl,{method:'DELETE'})
  assert.equal((await removed.json()).removed,1)
  const recent = await fetch(new URL('/api/search-history/recent-hits', url))
  assert.equal(recent.status, 200)
  assert.deepEqual((await recent.json()).queries, [6, 5, 4, 3, 2].map(i => '有命中的历史 ' + i))
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.test' } })).status, 403)
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
  const topLevelPanel = new URL('/projects', url)
  const former = await fetch(topLevelPanel, { redirect: 'manual', headers: { 'Sec-Fetch-Site': 'cross-site' } })
  assert.equal(former.status, 302)
  assert.equal(former.headers.get('location'), '/memories#search-form')
  const response = await fetch(new URL(former.headers.get('location'), url))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const overview = await response.text()
  assert.match(overview, /id="field"/)
  const form = /<form id="search-form">([\s\S]*?)<\/form>/.exec(overview)?.[1] ?? ''
  assert.match(form, /id="query"[\s\S]*id="workspace"[\s\S]*id="project"/)
  assert.doesNotMatch(form, /id="(?:context|version)"/)
  assert.doesNotMatch(overview, /<details[^>]+id="business-memory"/)
  assert.equal([...form.matchAll(/type="search"/g)].length, 1)
  assert.match(overview, /id="history-dialog"[\s\S]*name="query"/)
  const audit = await (await fetch(new URL('/memory-reviews',url))).text()
  assert.match(audit,/id="review-queue"/)
  assert.match(audit,/id="review-detail"/)
  assert.doesNotMatch(overview,/id="confirm-candidate"/)
  const homepage = await (await fetch(new URL('/', url))).text()
  assert.ok(/src="\/assets\/memory-api\.js"/.test(homepage), '首页应加载统一接口路由')
  assert.ok(/fetch\(nebulaMemoryRequest\('search-history-entry', \{id\}\)/.test(homepage),
    '首页点选历史记录应使用登记的详情路由')
  assert.ok(/id="home-recall-scroll"[^>]*tabindex="0"/.test(homepage), '首页召回片段应支持滚动')
  assert.match(homepage, /id="home-recall-out"[^>]*>\s*<button[^>]*id="home-recall-preview"/,
    '详情入口应位于召回预览的 OUT 区域')
  assert.match(homepage, /id="home-recall-out-scroll"[^>]*tabindex="0"/, 'OUT 列表应支持键盘滚动')
  assert.doesNotMatch(homepage, /首条命中/, '召回预览标题旁应去掉首条命中说明')
  assert.match(homepage, /<dialog[^>]*id="home-recall-detail-dialog"/,
    'OUT 应在首页打开检索详情弹窗')
  assert.match(homepage, /src="\/assets\/search-history\.js"/, '首页应复用检索详情渲染')
  assert.doesNotMatch(homepage, /location\.assign\('\/memories\?history=/, 'OUT 应留在首页')
  assert.ok(/const results = m\.results \?\? \[\];/.test(homepage), '动力学层应接收完整召回命中')
  assert.ok(/id="homepage-profile-status" role="status"/.test(homepage), '首页应显示三层适用画像')
  assert.ok(/nebulaMemoryRequest\('applicable-profiles',\{scope:'project',\.\.\.scope\}\)/.test(homepage),
    '首页画像计数应使用统一的项目适用画像接口')
  const detailMarkup = /<dialog class="memory-dialog" id="detail"[\s\S]*?<\/dialog>/
  assert.ok(detailMarkup.test(homepage), '首页应包含记忆总览的详情弹窗')
  assert.equal(homepage.match(detailMarkup)[0], overview.match(detailMarkup)[0])
  for (const html of [homepage, overview]) {
    assert.match(html, /src="\/assets\/katex\.min\.js"[\s\S]*src="\/assets\/markdown\.js"/)
  }
  const mathScript = await fetch(new URL('/assets/katex.min.js', url))
  assert.equal(mathScript.status, 200)
  assert.match(mathScript.headers.get('content-type'), /^text\/javascript/)
  assert.ok((await mathScript.text()).length > 0)
  const sharedController = await fetch(new URL('/assets/memory-detail.js', url))
  assert.equal(sharedController.status, 200)
  assert.match(await sharedController.text(), /function createMemoryDetail/)


  const post = (endpoint, body, headers={}) => fetch(new URL(endpoint, url), { method:'POST',
    headers:{'content-type':'application/json',...headers}, body:JSON.stringify(body) })
  assert.equal((await post('/api/memories', {
    title:'错范围', text:'应拒绝写入', scope:'business_knowledge'
  })).status, 400)
  assert.equal((await post('/api/memories',{title:'无范围',text:'须拒绝'})).status,400)
  assert.equal((await post('/api/memories',{scope:'personal',project_id:'P001',title:'错范围',text:'须拒绝'})).status,400)
  assert.equal((await fetch(new URL('/api/memories/ordinary/search?query=test',url))).status,404)
  const personal = await post('/api/memories', { scope:'personal',title:'接口手册', text:'提交验证用个人手册' })
  assert.equal(personal.status, 200)
  const { id:personalId } = await personal.json()
  const original = Buffer.from('# 归档依据\n')
  const upload = { filename:'evidence.md', base64:original.toString('base64'),
    sha256:createHash('sha256').update(original).digest('hex') }
  service.createWorkspace({ workspace_id:'native', name:'测试空间', storage:'native' })
  const { project_id:projectId } = service.management.createProject({
    workspace_id:'native', name:'测试项目', project_type:'product'
  })
  const projectUrl = '/api/workspaces/native/projects/' + projectId
  const patchManagement = (resource,body)=>fetch(new URL(resource,url),{method:'PATCH',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  assert.deepEqual(await (await fetch(new URL('/api/workspaces/native/bindings',url))).json(),{items:[]})
  const automatic = projectUrl+'/settings/automatic-memory'
  assert.equal((await (await fetch(new URL(automatic,url))).json()).enabled,true)
  assert.equal((await (await patchManagement(automatic,{enabled:false})).json()).enabled,false)
  assert.equal((await (await patchManagement(automatic,{enabled:true})).json()).enabled,true)
  assert.equal((await patchManagement(projectUrl,{name:'不应写入',settings:{automatic_memory:'false'}})).status,400)
  const projectsUrl = new URL('/api/workspaces/native/projects',url)
  assert.ok((await (await fetch(projectsUrl)).json()).items.some(item=>item.name==='测试项目' && item.auto_memory))
  const both = {name:'修改后的名称',settings:{automatic_memory:false}}
  for (let attempt=0;attempt<2;attempt++) {
    const changed = await (await patchManagement(projectUrl,both)).json()
    assert.equal(changed.name,both.name)
    assert.equal(changed.auto_memory,false)
  }
  assert.equal((await patchManagement(projectUrl,{name:'测试项目',settings:{automatic_memory:true}})).status,200)
  assert.equal((await patchManagement(projectUrl,{project_type:'scene'})).status,400)
  assert.equal((await patchManagement(projectUrl,{project_type:'scene',context_id:'C999'})).status,400)
  assert.equal((await patchManagement(projectUrl,{name:'忽略开关',auto_memory:false})).status,400)
  const unboundCapture = await post(projectUrl + '/captures', { context_id:'C001' })
  assert.equal(unboundCapture.status, 400)
  assert.match((await unboundCapture.json()).error, /未登记此项目上下文/)
  const imported = await post(projectUrl + '/imports', {
    import_key:'project-scope', confirm:true, confirmation_ref:'已确认',
    notes:[{ title:'项目接口手册', concept_key:'project-api', definition:'项目验证口径', scope:'测试项目' }], original:upload
  })
  assert.equal(imported.status, 200, await imported.clone().text())
  const { ids:[importedId], archive_id:originalArchive } = await imported.json()
  const importedMemory = new URL('/api/memories/' + encodeURIComponent(
    'business:' + JSON.stringify(['native','native/' + importedId])), url)
  const readImported = async () => (await fetch(importedMemory)).json()
  const downloadGuideVersion = archive => fetch(new URL('/api/sources/' + encodeURIComponent(archive) + '/files/0', url))
  const beforeGuide = await readImported()
  assert.equal(beforeGuide.archive_id, originalArchive)
  const manifest = service.sourceArchive.manifest(originalArchive)
  const guide = path.join(root, 'reading-guide.md')
  fs.writeFileSync(guide, beforeGuide.text)
  service.sourceArchive.save({id:manifest.id,version:'v002',title:'中文导读',scope:manifest.scope,
    files:[{source:guide,name:'reading-guide.md'}]})
  service.sourceArchive.save({id:manifest.id,version:'v003',title:'错误项目',scope:{...manifest.scope,project_id:'P999999'},
    files:[{source:guide,name:'reading-guide.md'}]})
  service.sourceArchive.save({id:manifest.id,version:'v004',title:'其他目录',scope:{...manifest.scope,context_id:'C999999'},
    files:[{source:guide,name:'reading-guide.md'}]})
  assert.notEqual((await downloadGuideVersion('source-archive:' + manifest.id + ':v004')).status, 200)
  const afterGuide = await readImported()
  assert.equal(afterGuide.text, beforeGuide.text)
  assert.equal(afterGuide.archive_id, 'source-archive:' + manifest.id + ':v002')
  assert.equal(afterGuide.files[0].name, 'reading-guide.md')
  assert.equal(await (await downloadGuideVersion(afterGuide.archive_id)).text(), afterGuide.text)
  assert.deepEqual(Buffer.from(await (await downloadGuideVersion(originalArchive)).arrayBuffer()), original)
  assert.notEqual((await downloadGuideVersion('source-archive:' + manifest.id + ':v003')).status, 200)
  const report = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">' +
    '<title>研究</title><style>body{color:#123}</style><main><h1>研究</h1><p>中文证据</p>' +
    '<a href="https://example.com/">来源</a></main></html>'
  const importReport = (text,filename='research-zh-cn.html',key='html-report') => post(projectUrl + '/imports', {
    import_key:key, confirm:true, confirmation_ref:'已确认',
    notes:[{title:'离线研究',concept_key:key,definition:'中文证据',scope:'研究'}],
    original:{filename,base64:Buffer.from(text).toString('base64'),
      sha256:createHash('sha256').update(text).digest('hex')}
  })
  for (const unsafe of ['<script>alert(1)</script>','<p onclick="alert(1)">点此</p>',
    '<iframe src="https://example.org/"></iframe>', '<a href="javascript:alert(1)">测试</a>',
    '<img src="https://example.org/pixel">','<style>@import url(https://example.org/);</style>']) {
    const rejected = await importReport(report.replace('</main>',unsafe + '</main>'))
    assert.equal(rejected.status,400)
    assert.match(await rejected.text(),/离线报告含未支持的内容/)
  }
  for (const invalid of [report.replace(/<title>.*<\/main>/s,'</main>'), report.replace('<main>',''),
    report.replace(/<p>[^<]*<\/p>/g,''),report.replace('Content-Security-Policy','other'),
    report.replace('<h1>','<h2>'),Buffer.concat([Buffer.from(report),Buffer.from([255])])]) {
    assert.equal((await importReport(invalid)).status,400)
  }
  assert.equal((await importReport(report,'ordinary.html')).status,400)
  for (const href of ['https://?', 'https://user&commat;example.com/', 'https://user&#64;example.com/',
    'https://user:pass@example.com/', 'http://example.org:99999/']) {
    const invalid = await importReport(report.replace(/href="[^"]+"/, 'href="' + href + '"'))
    assert.equal(invalid.status,400)
    assert.match(await invalid.text(),/离线报告来源无效/)
  }
  const tableOnly = report.replace(/<a [^>]+>[^<]+<\/a>/g,'').replace(/<table>.*?<\/table>/gs,'')
    .replace('</main>','<table><tr><th>指标</th><td>说明</td><td><a href="https://example.org/">来源</a></td></tr></table></main>')
  const tableImport = await importReport(tableOnly,'research-zh-cn.html','table-only')
  assert.equal(tableImport.status,200,await tableImport.clone().text())
  const importedReport = await importReport(report)
  assert.equal(importedReport.status,200,await importedReport.clone().text())
  const {ids:[reportId]} = await importedReport.json()
  const catalogId = 'business:' + JSON.stringify(['native','native/' + reportId])
  const metadata = await fetch(new URL('/api/memories/' + encodeURIComponent(catalogId),url))
  assert.equal(metadata.status,200)
  const {archive_id:reportArchive} = await metadata.json()
  const reportDownload = await fetch(new URL('/api/sources/'+encodeURIComponent(reportArchive)+'/files/0',url))
  assert.equal(reportDownload.status,200)
  assert.match(reportDownload.headers.get('content-disposition'),/^attachment;/)
  assert.equal(reportDownload.headers.get('x-content-type-options'),'nosniff')
  assert.deepEqual(Buffer.from(await reportDownload.arrayBuffer()),Buffer.from(report,'utf8'))
  const projectSearch = await fetch(new URL('/api/memories/search?' + new URLSearchParams({
    scope:'project', workspace_id:'native', project_id:projectId, query:'项目接口手册'
  }), url))
  assert.equal(projectSearch.status, 200)
  assert.ok((await projectSearch.json()).hits.some(hit => hit.title === '项目接口手册'))
  const candidateUrl = '/api/workspaces/native/memory-candidates'
  const draft = { import_key:'workspace-api', concept_key:'workspace-api', title:'跨项目接口手册',
    scope:'全空间', definition:'候选正文', proposer:'Author', target_scope:'all_projects', original:upload }
  assert.equal((await post(candidateUrl, { ...draft, workspace_id:'alpha' })).status, 400)
  const submitted = await post(candidateUrl, draft)
  assert.equal(submitted.status, 200, await submitted.clone().text())
  const { id:candidateId } = await submitted.json()
  const candidate = candidateUrl + '/' + candidateId
  const reviewQueue = async status => {
    const response = await fetch(new URL('/api/reviews?' + new URLSearchParams({
      workspace_id:'native', project_id:projectId, status
    }), url))
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.json()).items
  }
  assert.ok((await reviewQueue('pending')).some(item => item.id === candidateId))
  service.createWorkspace({ workspace_id:'other-native', name:'另一空间', storage:'native' })
  const otherCandidate = await post('/api/workspaces/other-native/memory-candidates', draft)
  assert.equal(otherCandidate.status, 200, await otherCandidate.clone().text())
  const { id:otherCandidateId } = await otherCandidate.json()
  for (const kind of ['wiki','description']) {
    const endpoint=new URL('/api/reviews?kind='+kind,url)
    const api=await fetch(endpoint)
    assert.equal(api.status,200)
    const web=await fetch(endpoint,{headers:{'sec-fetch-site':'same-origin'}})
    assert.deepEqual((await api.json()).items.map(r=>r.review_id),(await web.json()).items.map(r=>r.review_id))
  }
  const allReviews = await fetch(new URL('/api/reviews', url))
  assert.equal(allReviews.status, 200, await allReviews.clone().text())
  const {items:allPending} = await allReviews.json()
  assert.ok(allPending.some(item => item.id === candidateId && item.workspace_id === 'native'))
  assert.ok(allPending.some(item => item.id === otherCandidateId && item.workspace_name === '另一空间'))
  assert.ok(allPending.every(item => item.review_state === 'pending'))
  const otherReview = allPending.find(item=>item.id===otherCandidateId)
  assert.equal(otherReview.review_type,'workspace')
  assert.deepEqual(otherReview.allowed_actions,[])
  const resource = '/api/reviews/' + encodeURIComponent(otherReview.review_id)
  const webHeaders = {origin:new URL(url).origin,'sec-fetch-site':'same-origin'}
  const detail = await fetch(new URL(resource,url),{headers:webHeaders})
  assert.deepEqual((await detail.json()).allowed_actions,['PASS','FAIL'])
  const webReview = resource+'/decisions'
  const panelPost = (endpoint,body)=>post(endpoint,body,webHeaders)
  assert.equal((await post(webReview,{decision:'PASS'})).status,403)
  assert.equal((await panelPost(webReview,{decision:'unknown'})).status,400)
  assert.equal((await panelPost(webReview, { workspace_id:'native', decision:'PASS' })).status, 400)
  assert.equal((await panelPost(webReview, { workspace_id:'other-native', decision:'FAIL' })).status, 400)
  const webPassed = await panelPost(webReview, { workspace_id:'other-native', decision:'PASS', channel:'api' })
  assert.equal(webPassed.status, 200, await webPassed.clone().text())
  const webPublished = await webPassed.json()
  assert.equal(webPublished.status, 'confirmed')
  assert.equal(webPublished.reviews.at(-1).channel, 'web')
  assert.equal(Object.hasOwn(webPublished.reviews.at(-1), 'reviewer'), false)
  assert.equal(Object.hasOwn(webPublished.reviews.at(-1), 'evidence_ref'), false)
  assert.ok(webPublished.reviews.at(-1).at)
  const webRetry = await panelPost(webReview, { workspace_id:'other-native', decision:'PASS' })
  assert.deepEqual(await webRetry.json(), webPublished)
  assert.ok(!(await reviewQueue('pending')).some(item => item.id === otherCandidateId))
  const nativeReview = allPending.find(item=>item.id===candidateId)
  const reviewSource = await fetch(new URL('/api/reviews/'+encodeURIComponent(nativeReview.review_id)+'/source', url))
  assert.equal(reviewSource.status, 200, await reviewSource.clone().text())
  const archived = await reviewSource.json()
  assert.equal(archived.files[0].name,'evidence.md')
  // An older D manifest without an owner must remain inaccessible even if its ID is known.
  const missingOwnerId = 'D'+'a'.repeat(32)
  const fixtureFile = path.join(root,'orphan-evidence.md')
  fs.writeFileSync(fixtureFile,'测试用无归属原件')
  service.sourceArchive.save({id:missingOwnerId,version:'v001',title:'旧交付原件',files:[{name:'old.md',source:fixtureFile}]})
  const orphan = encodeURIComponent('source-archive:'+missingOwnerId+':v001')
  for (const endpoint of ['/api/memories/'+orphan,'/api/memories/'+orphan+'/sources',
    '/api/sources/'+orphan+'/files/0','/api/sources/files?id='+orphan+'&file=0']) {
    const denied = await fetch(new URL(endpoint,url))
    assert.equal(denied.status,400,await denied.clone().text())
  }
  const catalogRows = await (await fetch(new URL('/api/memories',url))).json()
  assert.ok(!catalogRows.items.some(row=>row.id===decodeURIComponent(orphan)))
  const filePath = '/api/sources/'+encodeURIComponent(archived.archive_id)+'/files/0'
  const pendingFile = await fetch(new URL(filePath+'?'+new URLSearchParams({workspace_id:'native',review_id:candidateId}),url))
  assert.equal(pendingFile.status,200,await pendingFile.clone().text())
  assert.deepEqual(Buffer.from(await pendingFile.arrayBuffer()),original)
  assert.equal((await fetch(new URL(filePath,url))).status,400)
  assert.equal((await fetch(new URL(filePath+'?'+new URLSearchParams({workspace_id:'other-native',review_id:otherCandidateId}),url))).status,400)
  const reviewDownload = await fetch(new URL('/api/sources/files?' + new URLSearchParams({
    workspace_id:'native', review_id:candidateId, file:'0'
  }), url))
  assert.equal(reviewDownload.status, 200)
  assert.deepEqual(Buffer.from(await reviewDownload.arrayBuffer()), original)
  assert.equal((await fetch(new URL(candidate + '/source', url))).status, 200)
  const download = await fetch(new URL('/api/sources/files?' + new URLSearchParams({
    workspace_id:'native', candidate_id:candidateId, file:'0'
  }), url))
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), original)
  const approval = { confirm:true, confirmation_ref:'用户确认' }
  assert.equal((await post(candidate + '/publish', approval)).status, 400)
  const rejection = await post(candidate + '/reviews', {
    decision:'FAIL', evidence_ref:'适用范围需补充', channel:'web'
  })
  assert.equal(rejection.status, 200)
  const rejectedCandidate = await rejection.json()
  assert.equal(rejectedCandidate.status, 'review_failed')
  assert.equal(rejectedCandidate.reviews.at(-1).channel, 'api')
  assert.ok(!(await reviewQueue('pending')).some(item => item.id === candidateId))
  const failed = (await reviewQueue('review_failed')).find(item => item.id === candidateId)
  assert.equal(failed.reviews.at(-1).evidence_ref, '适用范围需补充')
  const refusedOriginal = await fetch(new URL('/api/sources/files?' + new URLSearchParams({
    workspace_id:'native', review_id:candidateId, file:'0'
  }), url))
  assert.deepEqual(Buffer.from(await refusedOriginal.arrayBuffer()), original)
  const legacyState = service.native.load('native')
  const legacyFailed = legacyState.items.find(item=>item.id===candidateId)
  legacyFailed.status = 'pending'
  delete legacyFailed.review_decided_at
  service.native.save('native',legacyState)
  assert.ok(!(await reviewQueue('pending')).some(item=>item.id===candidateId))
  assert.ok((await reviewQueue('review_failed')).some(item=>item.id===candidateId))
  const approvalReview = { decision:'PASS', evidence_ref:'已核对原件和范围' }
  assert.equal((await post(candidate + '/reviews', approvalReview)).status, 400)
  const revised = await post(candidateUrl, {
    ...draft, import_key:'workspace-api-revision', definition:'修订候选正文', supersedes_id:candidateId
  })
  assert.equal(revised.status, 200, await revised.clone().text())
  const {id:revisedCandidateId} = await revised.json()
  assert.ok((await reviewQueue('pending')).some(item=>item.id===revisedCandidateId && item.reviews.length===0))
  assert.ok((await reviewQueue('superseded')).some(item=>item.id===candidateId && item.reviews.at(-1).decision==='FAIL'))
  const revisedReview = candidateUrl + '/' + revisedCandidateId + '/reviews'
  const reviewed = await post(revisedReview, approvalReview)
  assert.equal(reviewed.status, 200, await reviewed.clone().text())
  const publishedCandidate = await reviewed.json()
  assert.equal(publishedCandidate.status, 'confirmed')
  const retried = await post(revisedReview, approvalReview)
  assert.equal(retried.status, 200)
  assert.deepEqual(await retried.json(), publishedCandidate)
  assert.ok(!(await reviewQueue('pending')).some(item => item.id === candidateId))
  assert.ok((await reviewQueue('confirmed')).some(item => item.id === revisedCandidateId && item.reviews.at(-1).decision === 'PASS'))
  const personalSource = await fetch(new URL('/api/memories/'+encodeURIComponent(personalId),url))
  assert.equal((await personalSource.json()).text, '提交验证用个人手册')
  const localId = 'business:'+JSON.stringify(['native','native/'+revisedCandidateId])
  const memoryPath = '/api/memories/'+encodeURIComponent(localId)
  const originalFiles = await fetch(new URL(memoryPath+'/sources',url))
  assert.equal(originalFiles.status,200,await originalFiles.clone().text())
  const memorySources = await originalFiles.json()
  assert.equal(memorySources.files[0].name,'evidence.md')
  const protectedUrl = memoryPath+'?'+new URLSearchParams({...a.scope,scope:'context'})
  assert.equal((await fetch(new URL(protectedUrl,url))).status,400)
  const boundId = 'business:'+JSON.stringify([a.scope.workspace_id,expected.hits[0].path])
  const boundPath = '/api/memories/'+encodeURIComponent(boundId)
  const scoped = await fetch(new URL(boundPath+'?'+new URLSearchParams({...a.scope,scope:'context'}),url))
  assert.equal(scoped.status,200,await scoped.clone().text())
  assert.deepEqual((await scoped.json()).scope,a.scope)
  const globalGraph = await fetch(new URL('/api/graph',url))
  assert.ok(Array.isArray((await globalGraph.json()).nodes))
  for (const query of ['scope=unknown','project_id=other','scope=context','scope=global&workspace_id=native']) {
    assert.equal((await fetch(new URL('/api/graph?'+query,url))).status,400)
  }
  const localGraph = await fetch(new URL('/api/graph?'+new URLSearchParams({...a.scope,scope:'context'}),url))
  assert.deepEqual((await localGraph.json()).scope,a.scope)
  const newEdge = await post('/api/relations',{from:localId,to:personalId,type:'reference'})
  assert.equal(newEdge.status,200,await newEdge.clone().text())
  const {relation_id} = await newEdge.json()
  const annotation = '/api/relations/'+encodeURIComponent(relation_id)+'/annotations'
  assert.equal((await post(annotation,{from:'outside',reason:'测试'})).status,400)
  assert.equal((await post(annotation,{reason:'可复核的来源'})).status,200)
  const edgeList = await fetch(new URL(memoryPath+'/relations',url))
  assert.ok((await edgeList.json()).relations.some(edge=>edge.relation_id===relation_id && edge.reason==='可复核的来源'))


  env.MEMORY_NEBULA_PORT = String(server.address().port)
  const child = spawn(process.execPath, ['bin/nebula.mjs','mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  t.after(async () => {
    if (child.exitCode === null) {
      const closed = once(child, 'exit')
      child.stdin.end()
      await closed
    }
  })
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id: ++id, params }) + '\n')
    const { value } = await replies.next()
    const message = JSON.parse(value)
    assert.equal(message.id, id)
    assert.equal(message.error, undefined, JSON.stringify(message.error))
    return message.result
  }
  const call = async (name, arguments_) => (await request('tools/call', { name, arguments: arguments_ })).content[0].text
  assert.equal((await request('initialize')).serverInfo.name, 'agent-memory')
  const registeredTools = (await request('tools/list')).tools
  const names = registeredTools.map(tool => tool.name)
  assert.deepEqual(registeredTools.find(tool=>tool.name==='claim_inspection_task').inputSchema.properties.capabilities.items.enum,
    ['match_new','discover_existing','review_existing','recommend_profile'])
  await assert.rejects(call('claim_inspection_task',{capabilities:['promote_workspace']}),/支持关系巡检和画像推荐/)
  assert.deepEqual(names.sort(), [
    'claim_inspection_task', 'create_profile', 'get_applicable_profiles', 'get_inspection_queue', 'get_memory',
    'get_memory_source', 'get_memory_stats', 'get_review', 'get_review_source', 'get_verification_receipt', 'get_wiki_index', 'get_wiki_topic',
    'list_reviews', 'report_memory_input', 'search_memories', 'submit_inspection_result', 'submit_memory', 'validate_memory_adoption', 'verify_wiki_evidence'
  ])
  const mcpPage=JSON.parse(await call('list_reviews',{status:'pending'}))
  const webPage=await (await fetch(new URL('/api/reviews?status=pending&limit=50',url),{headers:webHeaders})).json()
  assert.deepEqual(mcpPage.items.map(r=>r.review_id),webPage.items.map(r=>r.review_id))
  assert.equal(JSON.parse(await call('get_review',{review_id:otherReview.review_id})).permissions.decide,false)
  assert.ok(Array.isArray(JSON.parse(await call('get_review_source',{review_id:otherReview.review_id})).files))
  const personalText={layer:'personal',source_type:'text',title:'MCP 个人画像',text:'MCP 正文'}
  assert.deepEqual(JSON.parse(await call('create_profile',personalText)),{received:'profile'})
  for (const forbidden of [{layer:'workspace'},{layer:'project'},{source_type:'memory'},
    {workspace_id:'native'},{project_id:'P001'},{context_id:'C001'},{work_directory:a.project},{enabled:true}]) {
    await assert.rejects(call('create_profile',{...personalText,...forbidden}),/仅允许创建个人文本画像/)
  }
  await assert.rejects(call('submit_memory',{scope:'personal_profile',text:'旧画像写入'}),/分类/)
  for (const retired of ['forget','restore','compact']) {
    await assert.rejects(call(retired,{}),/已停用/)
  }
  assert.deepEqual(JSON.parse(await call('search_memories', args)), expected)
  const datedArgs = { ...args, mode:'hybrid', as_of:'2026-10-01' }
  const datedUrl = new URL(url)
  datedUrl.searchParams.set('as_of', datedArgs.as_of)
  datedUrl.searchParams.set('mode', datedArgs.mode)
  const dated = await (await fetch(datedUrl)).json()
  assert.equal(dated.as_of,datedArgs.as_of)
  assert.equal(dated.hits.length,0)
  assert(dated.validity_unverified.length>0)
  assert.deepEqual(JSON.parse(await call('search_memories',datedArgs)),dated)
  const datedHistory = (await (await fetch(historyUrl)).json()).items.find(item=>item.options.as_of===datedArgs.as_of)
  assert(datedHistory)
  const datedReplay = await fetch(new URL('/api/search-history/'+datedHistory.id+'/reruns',url),{method:'POST'})
  assert.equal(datedReplay.status,200)
  assert.deepEqual(await datedReplay.json(),dated)
  const scopedQuery = '截至 2026 年 10 月 1 日 注册漏斗'
  service.searchHistory.record({ operation:'search',query:scopedQuery,scope:{kind:'directory',...a.scope},
    hits:[{ id:'fixture',title:'注册漏斗' }] })
  const suggestions = await (await fetch(new URL('/api/search-history/suggestions',url))).json()
  assert(!suggestions.queries.includes(scopedQuery))
  for (const retired of ['get_project_applicable_profiles','get_project_profile','get_workspace_profile']) {
    await assert.rejects(call(retired,{}),/未知 MCP 工具/)
  }
  for (const target of [{scope:'global'},{scope:'personal'},{scope:'workspace',workspace_id:'alpha'},
    {scope:'project',workspace_id:'alpha',project_id:'P001'},{scope:'context',...a.scope}]) {
    const options={...target,query:args.query,mode:'hybrid',top_k:3}
    const httpResult=await (await fetch(new URL('/api/memories/search?'+new URLSearchParams(options),url))).json()
    assert.equal(httpResult.error,undefined)
    assert.deepEqual(Object.keys(httpResult.recall).sort(),['graph','lexical','profile','time'])
    assert.deepEqual(JSON.parse(await call('search_memories',options)),httpResult)
  }
  const stats=JSON.parse(await call('get_memory_stats',{workspace_id:'alpha'}))
  assert(stats.nodes>0)
  assert(Number.isInteger(stats.edges))
  await assert.rejects(call('search_memories',{...args,scope:'global'}),/范围/)
  await assert.rejects(call('search_memories', { ...args, context_id:'C999' }), /绑定/)
  await assert.rejects(call('search_memories', { query:args.query, namespace:'notes' }), /命名空间/)
  await assert.rejects(call('submit_memory', { text:'缺少分类' }), /分类/)
  await assert.rejects(call('submit_memory', { scope:'project', text:'缺少绑定' }), /绑定/)
  for (const retired of ['recall', 'remember', 'project_memory_search', 'project_profile_get', 'search_project_memories','stats']) {
    assert.ok(!names.includes(retired))
    await assert.rejects(call(retired, {}), /未知 MCP 工具/)
  }
  const knowledge = { scope:'personal', title:'MCP 测试笔记', text:'本地索引校验 unifiedfixture' }
  for (const obsolete of ['personal_knowledge','business_knowledge']) {
    await assert.rejects(call('submit_memory',{...knowledge,scope:obsolete}),/分类/)
  }
  const saved = JSON.parse(await call('submit_memory', knowledge))
  assert.equal(saved.scope,'personal')
  const reused = JSON.parse(await call('submit_memory',knowledge))
  assert.equal(reused.id,saved.id)
  assert.equal(reused.status,'reused')
  const variant = {...knowledge,text:'同标题的另一套本地索引处理方式'}
  const preview = await (await post('/api/memories/comparisons',variant)).json()
  const held = JSON.parse(await call('submit_memory',variant))
  assert.equal(held.status,'confirmation_pending')
  const direct = await (await post('/api/memories',variant)).json()
  assert.deepEqual(held,direct)
  assert.equal(held.comparison.fingerprint,preview.fingerprint)
  assert.equal(held.comparison.matches[0].id,saved.id)
  const confirmed = JSON.parse(await call('submit_memory',{...variant,confirm_comparison:held.comparison.fingerprint}))
  assert.equal(confirmed.status,'published')
  assert.notEqual(confirmed.id,saved.id)
  assert(JSON.parse(await call('search_memories',{query:'unifiedfixture'})).hits.some(hit=>hit.id===saved.id))
  assert.equal(fs.readFileSync(legacyLedger, 'utf8'), '')
  assert.equal(fs.readdirSync(env.NEBULA_DATA_DIR).length, 1)

  const recallSettings = '/api/settings/recall'
  for (const view of ['summary','list','detail','enhancements']) {
    const descriptions=new URL(recallSettings+'?description_view='+view,url)
    assert.equal((await fetch(descriptions)).status,403)
  }
  for(const key of ['description_edit','description_decision']){
    const request=await fetch(new URL(recallSettings,url),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({[key]:{}})})
    assert.equal(request.status,403)
  }
  const { graph_weights, ...defaultConfig } = await (await fetch(new URL(recallSettings,url))).json()
  assert(graph_weights.source>graph_weights.related)
  assert.equal((await post(recallSettings,defaultConfig)).status,405)
  assert.equal((await (await patchManagement(recallSettings,{recent:true})).json()).graph_hops,defaultConfig.graph_hops)
  assert.equal((await (await patchManagement('/api/settings/memory-behavior',{auto_strengthen:false})).json()).auto_forget,true)
  assert.deepEqual(defaultConfig,{ bm25f:false, weak_retry:false, recent:false, graph:true, graph_hops:2, profiles:true,
    scoring:{feedback_enabled:false,decay_enabled:false,feedback_max:.06,feedback_half:3,decay_max:.04,decay_days:90} })
  assert.equal((await patchManagement(recallSettings,{...defaultConfig,graph_hops:7})).status,400)
  const enabled = {...defaultConfig,bm25f:true,weak_retry:true,recent:true,graph:false,profiles:false}
  assert.deepEqual(await (await patchManagement(recallSettings,enabled)).json(),enabled)
  const scopedWithSettings = await (await fetch(new URL(url))).json()
  assert.equal(scopedWithSettings.recall_run.lexical.algorithm,'bm25f')
  assert.equal(scopedWithSettings.recall_run.graph.enabled,false)
  const historicalGlobal=new URL(allUrl)
  historicalGlobal.searchParams.set('known_at','2026-07-02T04:00:00Z')
  assert.equal((await fetch(historicalGlobal)).status,400)
  const globalWithSettings = await (await fetch(allUrl)).json()
  assert.equal(globalWithSettings.recall_run.lexical.algorithm,'bm25f')
  assert.deepEqual(globalWithSettings.recall.graph,[])
  assert.deepEqual(globalWithSettings.recall.profile,[])
  assert.match(globalWithSettings.hits[0].reason,/BM25F/)
  const weakQuery = '两组均值差异检验需要哪些参数'
  const weakUrl = new URL(allUrl)
  weakUrl.searchParams.set('query',weakQuery)
  weakUrl.searchParams.set('homepage_sample','true')
  weakUrl.searchParams.set('top_k','1')
  const weakBefore = (await (await fetch(weakUrl)).json()).recall_run.lexical.retry
  assert.deepEqual(weakBefore,{query:'样本量输入',queries:['样本量估算','样本量输入'],
    reason:'弱命中补查：两组均值比较 · 样本量输入',returned:0,added:0})
  for (const text of ['均值比较用于验证输入甲。','均值比较用于验证输入乙。']) {
    const input = {scope:'personal',title:'样本量估算',text}
    const receipt = await (await post('/api/memories',input)).json()
    if (receipt.status==='confirmation_pending') {
      const saved = await (await post('/api/memories',{...input,confirm_comparison:receipt.comparison.fingerprint})).json()
      assert.equal(saved.status,'published')
    } else assert.equal(receipt.status,'published')
  }
  const weakAfter = await (await fetch(weakUrl)).json()
  assert.deepEqual(weakAfter.recall_run.lexical.retry,{query:'样本量估算',queries:['样本量估算'],
    reason:'弱命中补查：两组均值比较 · 样本量估算',returned:2,added:2})
  assert.deepEqual(weakAfter.query_analysis.weak_retry,weakAfter.recall_run.lexical.retry)
  assert.equal(weakAfter.hits.length,1)
  assert.equal(weakAfter.hits[0].title,'样本量估算')
  await patchManagement(recallSettings,defaultConfig)
  const legacyWrite = await post('/api/profiles', { layer:'personal',source_type:'text',title:'画像', text:'个人画像原有写入' })
  assert.equal(legacyWrite.status, 200)
  assert.deepEqual(await legacyWrite.json(), {received:'profile'})
  const personalDir = personalProfileDirectory(service.root)
  fs.mkdirSync(personalDir, {recursive:true})
  fs.writeFileSync(path.join(personalDir, 'nodes.jsonl'), [
    {id:'selected-personal',kind:'profile',text:'正式分析先给结论',ts:Date.now()},
    {id:'other-personal',kind:'profile',text:'日常聊天偏好',ts:Date.now()},
    ...['证据清单','统一术语','原文查证'].map((text,index)=>({id:'profile-' + index,kind:'profile',text,ts:Date.now()}))
  ].map(row => JSON.stringify(row) + '\n').join(''))
  const profileManager = await fetch(new URL('/api/profiles?scope=personal', url))
  assert.equal(profileManager.status, 200)
  const { entries } = await profileManager.json()
  assert.equal(entries.length, 5)
  const selectedPersonal = entries.find(row => row.id.endsWith(':selected-personal'))
  assert.equal((await post('/api/profiles', {layer:'personal',source_type:'memory',source_id:selectedPersonal.id,expected_revision:selectedPersonal.source.revision})).status, 200)
  const otherSelected = entries.filter(row=>/:profile-[0-9]$/.test(row.id))
  for (const item of otherSelected) {
    assert.equal((await post('/api/profiles',{layer:'personal',source_type:'memory',source_id:item.id,expected_revision:item.source.revision})).status,200)
  }
  const profileQuery = '?' + new URLSearchParams({ scope:"project", ...a.scope })
  const initialAnalysis = await fetch(new URL('/api/profiles/applicable' + profileQuery, url))
  assert.equal(initialAnalysis.status, 200)
  const initialProfiles = await initialAnalysis.json()
  assert.deepEqual(new Set(initialProfiles.personal.map(item=>item.id)), new Set([selectedPersonal.id,...otherSelected.map(item=>item.id)]))
  assert.equal(initialProfiles.personal[0].applicability.policy,'personal_default')
  assert.ok(initialProfiles.personal[0].source.revision)
  assert.equal(initialProfiles.project.length, 0)
  const projectSources=await (await fetch(new URL('/api/profiles?'+new URLSearchParams({scope:'project',...a.scope}),url))).json()
  const source=projectSources.entries.find(row=>row.path==='knowledge/memory/P001/alpha-only.md')
  assert.equal((await post('/api/profiles', {
    layer:'project',source_type:'memory',...a.scope,source_id:source.id,expected_revision:source.source.revision,confirmation_ref:'用户确认'
  })).status, 200)
  const analysis = await (await fetch(new URL('/api/profiles/applicable' + profileQuery,url))).json()
  assert.equal(analysis.project.length, 1)
  assert.equal(analysis.project[0].source.path, 'knowledge/memory/P001/alpha-only.md')
  assert.equal(analysis.project[0].applicability.context_id,a.scope.context_id)
  assert.equal(analysis.project[0].source.selection.confirmation_ref,'用户确认')
  assert.deepEqual(analysis.workspace, [])
  assert.deepEqual(JSON.parse(await call('get_applicable_profiles',{scope:'project',...a.scope})),analysis)
  const personalProfiles = JSON.parse(await call('get_applicable_profiles',{ scope:'personal' }))
  assert.deepEqual(personalProfiles.personal,analysis.personal)
  assert.equal(personalProfiles.workspace,undefined)
  assert.equal(personalProfiles.project,undefined)
  const projectOnly = JSON.parse(await call('get_applicable_profiles',{scope:'project',layer:'project',...a.scope}))
  assert.deepEqual(projectOnly.project,analysis.project)
  assert.equal(projectOnly.personal,undefined)
  assert.equal(projectOnly.workspace,undefined)
  await assert.rejects(call('get_applicable_profiles',{scope:'personal',workspace_id:a.scope.workspace_id}),/范围/)
  await assert.rejects(call('get_applicable_profiles',{scope:'workspace',layer:'project',workspace_id:a.scope.workspace_id}),/层/)
  await assert.rejects(call('get_applicable_profiles',{scope:'workspace',workspace_id:a.scope.workspace_id,context_id:a.scope.context_id}),/范围/)
  await assert.rejects(call('get_applicable_profiles',{}),/范围/)
  await assert.rejects(call('get_applicable_profiles',{scope:'project',...a.scope,context_id:''}),/上下文/)
  const blankContext = await fetch(new URL('/api/profiles/applicable?' +
    new URLSearchParams({scope:'project',...a.scope,context_id:''}),url))
  assert.equal(blankContext.status,400)
  const available = await (await fetch(new URL('/api/profiles/scopes' + profileQuery,url))).json()
  assert.equal(available.items[0].context_id,a.scope.context_id)
  await fetch(url)
  const profHistory = (await (await fetch(historyUrl)).json()).items.find(row=>row.query===args.query && row.scope.context_id===a.scope.context_id)
  const frozenUrl = new URL('/api/search-history/'+profHistory.id,url)
  const frozen = (await (await fetch(frozenUrl)).json()).applicable_profiles[0]
  assert.deepEqual(frozen.profile,analysis)
  fs.appendFileSync(path.join(personalDir, 'nodes.jsonl'),
    JSON.stringify({id:'selected-personal',kind:'profile',text:'正式分析先给结论',ts:Date.now(),archived:true}) + '\n')
  const afterArchive = await (await fetch(new URL('/api/profiles/applicable' + profileQuery,url))).json()
  assert.deepEqual(new Set(afterArchive.personal.map(item=>item.id)),new Set(otherSelected.map(item=>item.id)))
  await fetch(url)
  const historical = await (await fetch(frozenUrl)).json()
  assert.deepEqual(historical.applicable_profiles[0].profile,analysis)
  const published = await (await fetch(new URL('/api/profiles?workspace_id=native&scope=workspace',url))).json()
  assert.equal(published.entries.length, 1)
  assert.equal((await post('/api/profiles', {
    layer:'workspace',workspace_id:'native',source_type:'memory',source_id:published.entries[0].id,expected_revision:published.entries[0].source.revision, confirmation_ref:'用户确认'
  })).status, 200)
  const workspaceScope = { scope:'workspace',workspace_id:'native',project_id:projectId }
  const readWorkspace = JSON.parse(await call('get_applicable_profiles',workspaceScope))
  assert.equal(readWorkspace.workspace.length,1)
  assert.equal(readWorkspace.workspace[0].id,published.entries[0].id)
  assert.deepEqual(readWorkspace.personal,afterArchive.personal)
  assert.equal(readWorkspace.project,undefined)
  const spaceOnly = JSON.parse(await call('get_applicable_profiles',{...workspaceScope,layer:'workspace'}))
  assert.deepEqual(spaceOnly.workspace,readWorkspace.workspace)
  assert.equal(spaceOnly.personal,undefined)
  const selected=(await (await fetch(new URL('/api/profiles?workspace_id=native&scope=workspace',url))).json()).entries[0]
  const profileUrl=new URL('/api/profiles/'+encodeURIComponent(selected.profile_id),url)
  const patch=body=>fetch(profileUrl,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const change={enabled:false,expected_revision:selected.revision,confirmation_ref:'核对来源后取消'}
  const disabled=await patch(change)
  assert.equal(disabled.status,200,await disabled.clone().text())
  assert.equal((await patch(change)).status,409)
  const history=await (await fetch(new URL(profileUrl.pathname+'/revisions',url))).json()
  assert.deepEqual(history.revisions.map(row=>row.enabled),[false,true])
  assert.equal(history.revisions[0].revision,(await disabled.json()).revision)
  assert.equal(history.revisions[1].source_revision,selected.source.revision)
  assert.equal((await fetch(profileUrl,{method:'POST'})).status,405)
  assert.equal((await fetch(new URL('/api/personal/profile',url))).status,404)
})
test('画像标记与原文分开保存，原文修订后须重新指定画像', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const source = page(a, 'current', { aliases: [] })
  const bytes = fs.readFileSync(source)
  service.annotate({ ...a.scope, path: 'knowledge/memory/P001/current.md', project_profile: true,
    aliases: ['新人流程'] })
  assert.deepEqual(fs.readFileSync(source), bytes)
  assert.equal(service.profile(a.scope).items[0].concept_key, 'funnel')
  assert.equal(service.search({ ...a.scope, query: '新人流程' }).hits.length, 1)
  page(a, 'current', { aliases: [], scope: '已修订的窗口' })
  assert.equal(service.profile(a.scope).items.length, 0)
  assert.deepEqual(service.search({ ...a.scope, query: '新人流程' }).hits, [])
})

test('同一概念的冲突定义不会自动注入项目画像', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  page(a, 'current', { project_profile: true })
  page(a, 'conflict', { scope: '另一个业务场景' })
  const result = service.profile(a.scope)
  assert.deepEqual(result.items, [])
  assert.deepEqual(result.conflicts.map(item => item.concept_key), ['funnel'])
})
test('data-agent 授权的空间是接入真源，撤回后前台与查询立即失效', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const binding = path.join(a.project, '.data-agent', 'memory-binding.json')
  const identity = { schema_version: 1, project_id: 'P001', context_id: 'C001' }
  writeJson(binding, { ...identity, nebula: { workspace_id: 'alpha', port: 8898 } })
  const registered = service.registerDataAgent({ data_agent_root: a.platform, work_directory: a.project })
  assert.deepEqual(registered, a.scope)
  assert.equal(service.projects('alpha')[0].connection, 'data-agent')
  page(a, 'current')
  assert.equal(service.search({ ...a.scope, query: '注册漏斗' }).hits.length, 1)
  writeJson(binding, { ...identity, nebula: { workspace_id: 'beta', port: 8898 } })
  assert.equal(service.projects('alpha')[0].connection, 'needs_review')
  assert.throws(() => service.search({ ...a.scope, query: '注册漏斗' }), /绑定/)
})
test('分层检索只纳入明确关联、同公司共用和显式选择的个人经验', (t) => {
  const { service, addCompany } = setup(t)
  const a = addCompany('alpha')
  const b = addCompany('beta')
  page(a, 'product')
  page(b, 'other-company')
  const vault = path.join(a.platform, 'knowledge')
  const config = path.join(vault, 'memory-scopes')
  const write = (relative, value) => {
    const file = path.join(config, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writeJson(file, value)
  }
  const work = path.join(a.platform, '..', 'scene')
  const records = path.join(work, '.data-agent')
  fs.mkdirSync(records, { recursive: true })
  writeJson(path.join(records, 'memory-binding.json'), { schema_version: 1, project_id: 'P002', context_id: 'C001' })
  const index = path.join(a.platform, 'project-index.json')
  const data = JSON.parse(fs.readFileSync(index, 'utf8'))
  data.projects.push({ work_directory: work, project_path: records })
  writeJson(index, data)
  service.bind({ workspace_id: 'alpha', work_directory: work })
  const sceneDir = path.join(vault, 'memory', 'P002')
  fs.mkdirSync(sceneDir)
  const scenePage = page({ memory: sceneDir }, 'scene', { project_id: 'P002', applicable_projects: ['P001'] })
  page({ memory: sceneDir }, 'not-applicable', { project_id: 'P002', applicable_projects: ['P009'] })
  write('projects/P001.json', { workspace_id: 'alpha', project_id: 'P001', project_type: 'product' })
  write('projects/P002.json', { workspace_id: 'alpha', project_id: 'P002', project_type: 'scene' })
  write('links/P001_P002.json', { workspace_id: 'alpha', product_id: 'P001', scene_id: 'P002', exposures: [{ path: 'memory/P002/scene.md', product_context_id: 'C001', scene_context_ids: ['C001'], revision: createHash('sha256').update(fs.readFileSync(scenePage)).digest('hex') }] })
  const personal = path.join(service.root, 'personal-knowledge')
  fs.mkdirSync(personal, { recursive: true })
  writeJson(path.join(personal, 'methods.json'), { id: 'methods', status: 'confirmed', level: 'personal',
    title: '漏斗方法', concept_key: 'funnel-method', scope: '漏斗分析', definition: '核对注册漏斗分母。' })
  const company = { id: 'common', status: 'published', level: 'company', workspace_id: 'alpha',
    targets: ['P001'], title: '注册漏斗共用', concept_key: 'funnel', scope: '公司新用户',
    definition: '公司共用注册漏斗。', path: 'wiki/concepts/common.md',
    review_ref: 'curation/2025-01-01_001/review.md', fixed_ref: 'curation/2025-01-01_001/fixed.md.snapshot' }
  write('company/common.json', company)
  const refs = ['memory/P001/product.md', 'memory/P002/scene.md']
  write('drafts/common/draft.json', { ...company, sources: refs })
  const put = (relative, contents) => {
    const target = path.join(vault, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, contents)
    return target
  }
  refs.forEach((ref, index) => put('memory-scopes/drafts/common/source-' + index + '.snapshot',
    fs.readFileSync(path.join(vault, ref))))
  const pinned = '# 注册漏斗共用\n\n## 口径\n公司共用注册漏斗。'
  const published = put(company.path, pinned)
  const fixed = put(company.fixed_ref, pinned)
  put('memory-scopes/drafts/common/approved-wiki.snapshot', pinned)
  put('index.md', '[公司共用](' + company.path + ')')
  put('curation/2025-01-01_001/publish.md', company.path)
  const review = put(company.review_ref, 'Reviewer r1\n固定稿 PASS\n')
  writeJson(path.join(path.dirname(review), 'memory-approval.json'), {
    promotion_id: 'common', decision: 'PASS', confirmed: true, reviewer: 'r1', maintainer: 'm1',
    scope: company.scope, targets: company.targets, target: company.path
  })
  const input = { ...a.scope, query: '注册漏斗' }
  assert.equal(service.search(input).hits.length, 1)
  const result = service.search({ ...input, layered: true, include_personal: true })
  assert.deepEqual(result.hits.map(item => item.level), ['project', 'linked_scene', 'company', 'personal'])
  assert.ok(result.hits.every(hit => !/other-company|not-applicable/.test(hit.path)))
  assert.equal(service.search({ ...input, layered: true }).hits.length, 3)
  for (const file of [published, fixed]) fs.appendFileSync(file, '\n## 后加部分')
  let stale = service.search({ ...input, layered: true })
  assert.deepEqual(stale.review_required.map(item => item.level), ['company'])
  assert.deepEqual(stale.hits.map(item => item.level), ['project', 'linked_scene'])
  fs.writeFileSync(published, pinned)
  fs.writeFileSync(fixed, pinned)
  fs.appendFileSync(review, '固定稿 FAIL\n')
  stale = service.search({ ...input, layered: true })
  assert.deepEqual(stale.review_required.map(item => item.level), ['company'])
  fs.appendFileSync(scenePage, '\n更改场景口径')
  assert.deepEqual(service.search({ ...input, layered: true }).hits.map(item => item.level), ['project'])
})
