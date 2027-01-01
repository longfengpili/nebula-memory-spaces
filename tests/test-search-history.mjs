import { usageTrace } from '../lib/decisions/context.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SearchHistory, businessSearchSnapshot, historySignals, wikiContribution } from '../lib/recall/search-history.mjs'
import { recallProject } from '../lib/recall/project-recall.mjs'

const snapshotFile = history => path.join(history.root, 'query.jsonl')
const legacyFile = (history, id) => path.join(history.root, id + '.json')
const snapshotRows = history => fs.readFileSync(snapshotFile(history), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)

test('检索快照保留实际命中和分路记录，不存记忆正文', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const snapshot = businessSearchSnapshot({
    hits:[{ path:'native/first', title:'分母口径', definition:'不应落盘的正文', level:'project' }],
    profile:{ items:[{ path:'native/profile', title:'背景知识' }] },
    recall:{ lexical:[{ path:'native/first', reason:'标题命中' }], profile:[{ path:'native/profile', reason:'画像' }] }
  }, { workspace_id:'studio', project_id:'P1', context_id:'C1' })
  const row = history.record({ query:'关卡', client:'data-agent', operation:'search',
    scope:{ kind:'project', workspace_id:'studio', project_id:'P1' }, options:{ top_k:5 }, ...snapshot })
  const other = history.record({ query:'无命中', client:'web', operation:'global-recall',
    scope:{ kind:'all' }, hits:[] })
  assert.equal(history.list({ workspace_id:'studio' }).total, 1)
  assert.equal(history.list({ query:'无命中' }).items[0].status, 'miss')
  const reopened = new SearchHistory(root).get(row.id)
  assert.equal(reopened.recall.profile[0].title, '背景知识')
  assert.equal(reopened.hits[0].title, '分母口径')
  assert.ok(!JSON.stringify(reopened).includes('不应落盘的正文'))
  assert.equal(snapshotRows(history).length, 2)
  assert.throws(() => history.remove('../elsewhere'), /编号/)
  assert.equal(history.remove(other.id), true)
  assert.equal(history.clear(), 1)
})

test('两跳召回保存实际经过的中间节点', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-path-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const seed = { path:'native/seed', title:'直接命中' }
  const via = { path:'native/via', title:'中间节点', source_ids:[seed.path] }
  const target = { path:'native/target', title:'两跳结果', source_ids:[via.path] }
  const pages = [seed, via, target]
  const index = { search:() => [{ page:seed, quality:6, exact:true, score:1, reason:'标题精确匹配' }] }
  const { hits } = recallProject(index, pages, pages, { query:'直接命中' })
  const graph = hits.filter(hit => hit.signals.graph).map(hit => ({
    path:hit.page.path, reason:hit.signals.graph, graph_path:hit.graph_path
  }))
  assert.ok(!graph.some(hit => hit.path === seed.path), '直接命中的起点不应被反向扩散标成两跳')
  assert.deepEqual(graph.find(hit => hit.path === target.path).graph_path, [seed.path, via.path, target.path])
  const scope = { workspace_id:'studio' }
  const snapshot = businessSearchSnapshot({ hits:[seed, target], recall:{ graph } }, scope)
  const recorded = history.record({ query:'直接命中', operation:'search', scope, ...snapshot })
  const expected = [seed, via, target].map(page => 'business:' + JSON.stringify(['studio', page.path]))
  assert.deepEqual(new SearchHistory(root).get(recorded.id).recall.graph.find(hit => hit.id === expected[2]).graph_path,
    expected)
})

test('历史最多保留最近九十天内的一千条', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-retention-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  fs.mkdirSync(history.root)
  const now = Date.now()
  const id = stamp => stamp + '-00000000-0000-0000-0000-000000000000'
  const expired = id(now - 91 * 24 * 60 * 60 * 1000)
  for (let offset = 0; offset < 1001; offset++) {
    const key = id(now - offset)
    fs.writeFileSync(legacyFile(history, key), JSON.stringify({ id:key, query:'记录 ' + offset, scope:{kind:'all'} }))
  }
  fs.writeFileSync(legacyFile(history, expired), '{}')
  const latest = history.record({ query:'最新查询', operation:'search', scope:{kind:'all'}, hits:[] })
  const remaining = snapshotRows(history).map(row => row.id)
  assert.equal(remaining.length, 1000)
  assert.equal(remaining[0], latest.id)
  assert.ok(!remaining.includes(expired))
  assert.ok(!remaining.includes(id(now - 1000)))
  assert.ok(fs.existsSync(legacyFile(history, expired)))
})

test('首页只从有命中的真实检索历史提取去重问题', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-questions-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const record = (query, overrides = {}) => history.record({ query, client:'web',
    operation:'global-recall', scope:{kind:'all'}, hits:[{title:'召回结果'}], ...overrides })
  assert.deepEqual(history.recallQueries(), [])
  record('内置试题', { options:{ homepage_sample:true } })
  record('长'.repeat(2001))
  record('无命中', { hits:[] })
  record('部分来源不可用且无命中', { hits:[], unavailable:['项目'] })
  assert.deepEqual(history.recallQueries(), [])
  record('  真实查询  ')
  record('真实查询')
  record('同事提交的口径', { unavailable:['资料原件'] })
  assert.deepEqual(history.recallQueries().sort(), ['同事提交的口径', '真实查询'])
  record('真实查询', { hits:[] })
  assert.deepEqual(history.recallQueries(), ['同事提交的口径'])
})

test('首页回显最近真实命中，重复查询的零命中和试跑都不覆盖', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-homepage-recall-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const record = (query, overrides = {}) => history.record({ query, client:'mcp',
    operation:'mcp-recall', scope:{kind:'ordinary'}, hits:[{id:'one', title:'真实片段'}], ...overrides })
  assert.equal(history.latestHit(), null)
  record('较早的命中')
  const scope = {kind:'project',workspace_id:'team',project_id:'P1',workspace:'空间',project:'项目'}
  const options = {mode:'hybrid',top_k:15}
  const hit = record('最新真实命中', { scope,options,analysis:{intent:'definition'},recall:{ graph:[{id:'one'}] } })
  record('试跑', { options:{homepage_sample:true} })
  record('其他零命中', { hits:[] })
  record(hit.query, { scope,options,hits:[] })
  record(hit.query, { scope,options,hits:[] })
  const reopened = new SearchHistory(root)
  assert.equal(reopened.list({query:hit.query}).total, 1)
  assert.equal(reopened.list({query:hit.query}).items[0].status, 'miss')
  assert.equal(reopened.list({query:hit.query}).items[0].last_hit, undefined)
  const latest = reopened.latestHit()
  assert.equal(latest.query, hit.query)
  assert.equal(latest.at, hit.at)
  assert.equal(latest.hits[0].title, '真实片段')
  assert.equal(latest.recall.graph[0].id, 'one')
  assert.deepEqual(latest.scope, scope)
  assert.deepEqual(latest.options, options)
  assert.deepEqual(latest.analysis, {intent:'definition'})
  assert.equal(latest.status, 'hit')
  const newer = record('更新的命中', { client:'web' })
  assert.equal(reopened.latestHit().id, newer.id)
})

test('重复检索更新旧编号和快照，并按最新检索时间排序和保留', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-repeat-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const now = Date.now()
  const legacyTime = now - 60 * 24 * 60 * 60 * 1000
  const entry = { query:'关卡', client:'web', operation:'search',
    scope:{kind:'directory', workspace_id:'studio', project_id:'P1', context_id:'C1', workspace:'原名称'},
    options:{mode:'hybrid', top_k:5}, hits:[{title:'旧结果'}], recall:{lexical:[{title:'旧明细'}]} }
  const legacy = {
    ...entry, id:legacyTime + '-00000000-0000-0000-0000-000000000000',
    at:new Date(legacyTime).toISOString()
  }
  fs.mkdirSync(history.root)
  fs.writeFileSync(legacyFile(history, legacy.id), JSON.stringify(legacy))
  const otherId = (now - 1000) + '-00000000-0000-0000-0000-000000000000'
  fs.writeFileSync(legacyFile(history, otherId), JSON.stringify({
    ...entry, id:otherId, at:new Date(now - 1000).toISOString(), query:'别的查询'
  }))

  const fresh = history.record({ ...entry, query:'  关卡  ', client:'cli',
    scope:{...entry.scope, workspace:'新名称'}, options:{top_k:5, mode:'hybrid'},
    hits:[{title:'新结果'}], recall:{graph:[{title:'新明细'}]} })
  assert.equal(fresh.id, legacy.id)
  assert.ok(Date.parse(fresh.at) > Date.parse(legacy.at))
  const reopened = new SearchHistory(root)
  assert.deepEqual(reopened.list().items.map(item => item.id), [legacy.id, otherId])
  assert.equal(reopened.list({from:new Date(now).toISOString()}).total, 1)
  assert.equal(reopened.get(legacy.id).hits[0].title, '新结果')
  assert.equal(reopened.get(legacy.id).recall.graph[0].title, '新明细')
  assert.deepEqual(reopened.get(legacy.id).recall.lexical, [])
  assert.equal(reopened.get(legacy.id).scope.workspace, '新名称')
  assert.equal(reopened.get(legacy.id).client, 'cli')
  assert.ok(reopened.rows(now + 40 * 24 * 60 * 60 * 1000).some(row => row.id === legacy.id))

  const project = reopened.record({...entry, scope:{kind:'project', workspace_id:'studio', project_id:'P1'}})
  const version = reopened.record({...entry, options:{...entry.options, version:'1.2'}})
  const directory = reopened.record({...entry, scope:{...entry.scope, context_id:'C2'}})
  assert.equal(new Set([legacy.id, project.id, version.id, directory.id]).size, 4)
  assert.equal(reopened.record({...entry, options:{top_k:5, version:'1.2', mode:'hybrid'}}).id, version.id)
  assert.equal(reopened.list().total, 5)
  assert.equal(snapshotRows(reopened).length, 5)
  assert.equal(reopened.clear(), 5)
  assert.deepEqual(snapshotRows(reopened), [])
  assert.equal(new SearchHistory(root).list().total, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(legacyFile(history, legacy.id), 'utf8')), legacy)
})

test('多个进程写入同一个历史文件，独立查询不丢失，共用查询保持一条', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-lock-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const worker = `
    import { SearchHistory } from ${JSON.stringify(new URL('../lib/recall/search-history.mjs', import.meta.url).href)}
    import { once } from 'node:events'
    const [root, label] = process.argv.slice(1)
    await once(process.stdin, 'data')
    const history = new SearchHistory(root)
    for (let index = 0; index < 12; index++) {
      const entry = { client:'cli', operation:'search', scope:{kind:'all'}, hits:[] }
      history.record({...entry, query:label + '-' + index })
      history.record({...entry, query:'共用查询' })
    }
  `
  const children = Array.from({ length:4 }, (_, label) =>
    spawn(process.execPath, ['--input-type=module', '-e', worker, root, String(label)], {
      stdio:['pipe', 'ignore', 'pipe']
    }))
  const failures = []
  for (const child of children) child.stderr.on('data', chunk => failures.push(chunk.toString()))
  const exits = children.map(child => once(child, 'close'))
  for (const child of children) child.stdin.end('start')
  assert.deepEqual((await Promise.all(exits)).map(([code]) => code), [0, 0, 0, 0])
  assert.equal(failures.join(''), '')
  const rows = snapshotRows(new SearchHistory(root))
  assert.equal(rows.length, 49)
  assert.equal(rows.filter(row => row.query === '共用查询').length, 1)
})

test('扫描检索历史锁遇到 Windows 临时共享冲突时继续获取锁', { skip:process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-sharing-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const history = new SearchHistory(root)
  const lock = path.join(history.root, '.query.jsonl.lock')
  const rename = fs.renameSync
  const scan = fs.readdirSync
  let attempts = 0, scans = 0
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === lock && attempts++ === 0) throw Object.assign(new Error('模拟占锁冲突'), { code:'EPERM' })
    return rename(from,to)
  })
  t.mock.method(fs, 'readdirSync', (directory, options) => {
    if (directory === lock && scans++ === 0) throw Object.assign(new Error('模拟扫描锁冲突'), { code:'EPERM' })
    return scan(directory,options)
  })
  assert.equal(history.withWriteLock(() => '已获得锁'), '已获得锁')
  assert.equal(attempts,2)
  assert.equal(scans,1)
  assert.equal(fs.existsSync(lock),false)
})

test('进程退出后遗留的写锁可恢复', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-history-abandoned-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
  assert.deepEqual(await once(child, 'exit'), [0, null])
  const history = new SearchHistory(root)
  const lock = path.join(history.root, '.query.jsonl.lock')
  fs.mkdirSync(lock, { recursive:true })
  fs.writeFileSync(path.join(lock, 'owner-' + child.pid + '-00000000-0000-0000-0000-000000000000'), '')
  history.record({ query:'恢复后查询', operation:'search', scope:{kind:'all'}, hits:[] })
  assert.equal(snapshotRows(history)[0].query, '恢复后查询')
  assert.equal(fs.existsSync(lock), false)
})


test('SQLite 只更新本次检索，保留其他历史原行', t=>{
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history = new SearchHistory(undefined,database)
  const search = query=>history.record({ query,client:'web',operation:'global-recall',scope:{ kind:'all' },hits:[] })
  const first = search('回归样本甲')
  const second = search('回归样本乙')
  database.db.exec(`
    CREATE TABLE history_updates (id TEXT);
    CREATE TRIGGER track_history_updates AFTER UPDATE ON search_history
    BEGIN INSERT INTO history_updates VALUES (NEW.id); END;
  `)
  assert.equal(search('回归样本甲').id,first.id)
  assert.deepEqual(database.db.prepare('SELECT id FROM history_updates').all().map(row=>row.id),[first.id])
  assert.equal(history.get(second.id).query,'回归样本乙')
  assert.equal(history.remove(second.id),true)
  assert.equal(history.clear(),1)
})

test('新检索令牌保护已重跑记录，列表只读状态，详情保留证据链',t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history=new SearchHistory(undefined,database)
  const input={query:'原问',scope:{kind:'all'},options:{},client:'data-agent',operation:'search',hits:[]}
  const old=history.record({...input,evidence_request:'old'})
  const current=history.record({...input,evidence_request:'current'})
  assert.equal(current.id,old.id)
  assert.equal(history.saveEvidence(old.id,'old',{status:'sufficient'}),false)
  const evidence={status:'partial',trace:{queries:['原问','补查词'],reads:[]}}
  assert.equal(history.saveEvidence(current.id,'current',evidence),true)
  assert.equal(history.saveEvidence(current.id,'current',{status:'insufficient'}),false)
  assert.deepEqual(history.get(current.id).evidence,evidence)
  const [summary]=history.list({}).items
  assert.equal(summary.evidence,undefined)
  assert.equal(summary.evidence_request,undefined)
  assert.equal(summary.evidence_status,'partial')
})

test('历史命中、引文和过程链接使用各自记录的修订，旧引文不借用命中版号',async ()=>{
  const {runInNewContext}=await import('node:vm')
  const element=tag=>({tag,children:[],get childElementCount(){return this.children.length},
    append(...children){this.children.push(...children)},replaceChildren(...children){this.children=children},
    addEventListener(_,handler){this.click=handler}})
  const context={document:{getElementById:()=>null,createElement:element},formatNebulaTime:()=>'',nebulaRevisionLabel:String,
    NebulaApplicableProfiles:{choicesFrom:()=>[]},NebulaGalaxy:{memoryCategory:()=>'',categoryLabels:{}}}
  runInNewContext(fs.readFileSync(new URL('../web/shared/search-history.js',import.meta.url),'utf8'),context)
  const pane=element('section')
  const source={id:'business:["studio","native/a"]',title:'检索时标题',revision_id:'["a","memory",1]',revision_number:1}
  const current={...source,title:'当前标题',revision_id:'["a","memory",2]',revision_number:2}
  const buttons=node=>node.tag==='button' ? [node] : node.children.flatMap(buttons)
  function render(read,cited=true,preview=false) {
    const opened=[]
    const evidence={status:'partial',citations:cited ? [{...read,quote:'旧正文'}] : [],trace:{reads:[read]}}
    context.NebulaSearchHistory.renderDetail(pane,{hits:[source],evidence},{
      preview,getItem:()=>current,openHit:item=>opened.push(item)})
    buttons(pane).forEach(link=>link.click())
    return opened.map(item=>[item.history_revision_id,item.revision_number])
  }
  const old=[source.revision_id,1]
  assert.deepEqual(render(source),[old,old,old])
  assert.deepEqual(render(current,false),[[current.revision_id,2],old])
  const legacy={id:source.id,title:source.title,version:'wiki-fingerprint'}
  assert.deepEqual(render(legacy),[old])
  assert.match(JSON.stringify(pane),/未记录修订编号/)
  assert.deepEqual(render(legacy,false),[old])
  assert.equal(render(legacy,true,true).length,3)
  const opened=[]
  context.NebulaSearchHistory.renderDetail(pane,{hits:[source],recall:{
    lexical:[{id:source.id,reason:'正文或范围多词匹配：活跃、用户 · 关联表达：日活 · BM25F'}],
    time:[{id:source.id,reason:'最近收录：2026-12-01'}]
  }},{getItem:()=>current,openHit:item=>opened.push(item.history_revision_id)})
  const compactPane=element('section')
  context.NebulaSearchHistory.renderDetail(compactPane,{
    hits:[source,{id:'second',title:'未返回的候选'}],total:2,
    replay:{compact:true,candidate_count:7,returned:{hits:[source],status:'partial',citation_positions:[2],citations:1}},
    evidence:{answer:'未返回的结论',citations:[{...source,quote:'未返回的长引文'},{...source,quote:'实际短引文'}]}
  },{getItem:()=>current,openHit:()=>{}})
  const content=node=>[node.textContent,...node.children.map(content)].join(' ')
  function replayText(trace,usage_trace) {
    const stagePane=element('section')
    context.NebulaSearchHistory.renderDetail(stagePane,{hits:[],recall:{},usage_trace,replay:{trigger:'ordinary'},
      ...(trace ? {evidence:{trace,status:'incomplete'}} : {})},{getItem:()=>null})
    return content(stagePane)
  }
  assert.match(replayText(null,{source_reads:0}),/客户端读取原文 0 次/)
  assert.match(replayText(null,{source_reads:null}),/客户端读取未回报/)
  assert.match(replayText(null,{source_reads:60}),/客户端读取原文 60 次/)
  assert.match(replayText(null,{source_reads:1,source_reads_lower_bound:true}),/至少 1 次.*导航明细可能已截断/)
  assert.match(replayText(),/纯本地.*模型调用 0 次/)
  assert.match(replayText({model_calls:6,decisions:[{verification:'supported'}]}),/AI 参与.*模型尝试 6 次.*旧记录仅保存/)
  assert.match(replayText({model_calls:0,model_steps:[{purpose:'judge',sent:false,result:'budget'}]}),
    /模型调用 0 次.*未发出.*判断证据.*额度不足/)
  assert.match(replayText({model_calls:1,model_steps:[{purpose:'verify',sent:true,result:'failed',elapsed_ms:1250}]}),
    /AI 参与.*模型调用 1 次.*复核结论.*执行失败.*1.25 秒/)
  const flow=content(compactPane)
  assert.match(flow,/01 检索条件.*02 四路召回.*03 合并与排序.*截断前 7 条候选.*未返回的候选.*04 .*05 最终返回结果.*实际短引文/)
  assert.doesNotMatch(flow.split('05 最终返回结果')[1],/未返回的/)
  const groups=pane.children.find(node=>node.children[0]?.textContent==='02 四路召回明细').children.filter(node=>node.tag==='section')
  assert.equal(groups.length,4)
  assert.deepEqual(groups.map(group=>buttons(group).length),[1,1,0,0])
  assert.match(JSON.stringify(groups[0]),/命中词.*活跃.*用户.*关联表达.*匹配算法.*BM25F/)
  assert.match(JSON.stringify(groups[1]),/收录时间.*2026-12-01/)
  for(const group of groups) for(const link of buttons(group)) link.click()
  assert.deepEqual(opened,[source.revision_id,source.revision_id])
})

test('历史修订不可见时展示读取失败原因，不改读当前正文',async ()=>{
  const {runInNewContext}=await import('node:vm')
  const context={document:{createElement:()=>({setAttribute(){}})}}
  runInNewContext(fs.readFileSync(new URL('../web/shared/memory-revision-view.js',import.meta.url),'utf8'),context)
  const requests=[]
  let message
  const view=context.createMemoryRevisionView({replaceChildren(){}},async (operation,args)=>{
    requests.push([operation,args.id,args.revision_id])
    throw Error('来源已不可见')
  },(_,error)=>{message=error})
  view.reset({id:'fixture',history_revision_id:'old'},new AbortController().signal)
  await view.load()
  assert.deepEqual(requests,[['memory-revision','fixture','old']])
  assert.match(message,/检索时的修订.*来源已不可见/)
})

test('证据不足时仍提供已核对原文链接', async () => {
  const {runInNewContext}=await import('node:vm')
  const element=tag=>({tag,children:[],append(...children){this.children.push(...children)},
    replaceChildren(...children){this.children=children},addEventListener(_,handler){this.click=handler}})
  const context={document:{getElementById:()=>null,createElement:element}}
  runInNewContext(fs.readFileSync(new URL('../web/shared/search-history.js',import.meta.url),'utf8'),context)
  const original={id:'business:fixture',title:'原始口径',route:'original'}
  const pane=element('section')
  let opened
  context.NebulaSearchHistory.renderEvidence(pane,{status:'insufficient',gap:'缺少分子定义',citations:[],
    trace:{reads:[original]}},source=>{opened=source})
  assert.match(JSON.stringify(pane),/已核对原文/)
  const list=pane.children.find(child=>child.tag==='ul')
  const sourceButton=list.children[0].children[0]
  assert.equal(sourceButton.textContent,'查看原文 · 原始口径')
  sourceButton.click()
  assert.equal(opened,original)
})

test('SQLite 写入用查询键定位历史，保留旧编号、顺序和上次命中', t=>{
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history = new SearchHistory(undefined,database)
  const now = Date.parse('2026-12-09T08:00:00.000Z')
  t.mock.method(Date,'now',()=>now)
  const search = { query:'目录和口径',client:'web',operation:'global-recall',
    scope:{ kind:'all' },hits:[{ id:'known',title:'旧命中' }] }
  const legacyId = (now-1000)+'-00000000-0000-0000-0000-000000000000'
  database.writeRecord('search_history','',legacyId,{
    ...search,id:legacyId,query:'\u3000目录和口径\u00a0',at:new Date(now-1000).toISOString()
  })
  const newer = history.record({ ...search,query:'较新的查询' })

  const readRows = history.rows
  history.rows = ()=>assert.fail('SQLite 写入不能读取整份历史')
  const miss = history.record({ ...search,hits:[] })
  history.rows = readRows

  assert.equal(miss.id,legacyId)
  assert.equal(miss.sequence,(newer.sequence ?? 0)+1)
  assert.deepEqual(history.rows().map(row=>row.id),[legacyId,newer.id])
  assert.equal(history.get(legacyId).last_hit.hits[0].title,'旧命中')
  assert.equal(history.latestHit().id,newer.id)
})

test('SQLite 写入回收过期历史、超限记录及不再被任何命中引用的画像', t=>{
  const database = new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history = new SearchHistory(undefined,database)
  const now = Date.parse('2026-12-09T08:00:00.000Z')
  t.mock.method(Date,'now',()=>now)
  const search = { query:'保留画像',client:'web',operation:'global-recall',
    scope:{ kind:'all' },hits:[{title:'已命中'}] }
  const profile = label=>({ name:label,profile:{ scope:{kind:'project'},label } })
  const hit = history.record({ ...search,profiles:[profile('快照')] })
  const kept = hit.profile_snapshots[0].key
  const orphan = history.storeProfile({scope:{kind:'project'},label:'孤立快照'})
  database.transaction(()=>{
    database.writeRecord('search_history','','expired',{...search,id:'expired',at:'2020-01-01T00:00:00.000Z'})
    for(let pos=1;pos<=1000;pos++){
      const id='other-'+String(pos).padStart(4,'0')
      database.writeRecord('search_history','',id,{...search,id,query:id,at:new Date(now-pos).toISOString()})
    }
  })
  const miss = history.record({ ...search,hits:[],profiles:[profile('快照')] })
  assert.equal(miss.id,hit.id)
  assert.equal(miss.last_hit.profile_snapshots[0].key,kept)
  assert.equal(history.rows().length,1000)
  assert.equal(database.readRecord('search_history','','expired'),undefined)
  assert.equal(database.readRecord('search_history','','other-1000'),undefined)
  assert.notEqual(database.readRecord('search_profile_snapshots','',kept),undefined)
  assert.equal(database.readRecord('search_profile_snapshots','',orphan),undefined)
})

test('历史先按核验途径、结果、补查和零命中过滤再分页，摘要不返回原文', t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history=new SearchHistory(undefined,database)
  const add=(query,evidence,extra={})=>{
    const row=history.record({query,scope:{kind:'all'},options:{},client:'web',operation:'search',
      hits:[],recall:{},evidence_request:'private',...extra})
    if(evidence) assert.ok(history.saveEvidence(row.id,'private',evidence))
  }
  add('选页',{status:'partial',answer:'保密正文',citations:[{route:'directory'}],trace:{queries:['甲','乙']}})
  add('无证据',{status:'insufficient',trace:{directory:[{step:'topic',selection:null}]}})
  add('原件',{status:'sufficient',trace:{decisions:[{verification:'archived_sql'}],directory:[]}})
  add('补查',null,{analysis:{weak_retry:{query:'乙'}},hits:[{id:'a'}]})
  for(let i=0;i<26;i++) add('普通'+i,null)
  const wiki=history.list({method:'wiki'})
  assert.equal(wiki.total,2)
  assert.doesNotMatch(JSON.stringify(wiki),/保密正文|private/)
  assert.equal(history.list({verdict:'partial',retry:'1',zero:'1'}).items[0].signals.wiki_citations,1)
  assert.equal(history.list({method:'sql'}).total,1)
  assert.equal(history.list({verdict:'unknown',retry:'1'}).total,1)
  assert.equal(history.list({method:'recall',zero:'1',page:2}).items.length,1)
})

test('Wiki 按来源去重，区分已读、引用及跨空间同路径，快照不足时不推测新增',()=>{
  const a={id:'a',path:'same',title:'原有',route:'directory'}
  const b={...a,id:'b',title:'另一个空间'}
  const row={hits:[a],total:1,evidence:{trace:{reads:[a,b,{id:'c',route:'original'}]},citations:[b,b]}}
  assert.deepEqual(wikiContribution(row),[
    {title:'原有',state:'overlap',cited:false},{title:'另一个空间',state:'added',cited:true}])
  assert.equal(wikiContribution({...row,total:2})[1].state,'unknown')
  assert.equal(wikiContribution({hits:[],evidence:{trace:{route:'archived_sql'}}}),undefined)
})

test('精简响应只存实际返回的引用与命中标识，重查后过期回写不能覆盖新记录',t=>{
  const database=new MemoryDatabase(new DatabaseSync(':memory:'))
  t.after(()=>database.close())
  const history=new SearchHistory(undefined,database)
  const input={query:'查验',scope:{kind:'all'},options:{},client:'api',operation:'search',
    hits:[{id:'a',score:0,versions:['v3'],validity:{from:'2025-01-01'},definition:'敏感正文'},{id:'b'}]}
  const first=history.record({...input,context:{compact:true}})
  const last=history.record({...input,context:{compact:true}})
  const original={evidence:{citations:[{quote:'敏感正文'},{quote:'短句'}]}}
  const response={truncated:true,hits:[{id:'a',definition:'敏感正文'}],evidence:{status:'incomplete',citations:[original.evidence.citations[1]]}}
  assert.equal(history.saveCompact(first,response),false)
  assert.equal(history.saveCompact(last,response,original),true)
  assert.equal(history.saveCompact(last,response),false)
  const row=history.get(last.id)
  assert.deepEqual(row.replay.returned.citation_positions,[2])
  assert.deepEqual(row.replay.returned.hits,[{id:'a'}])
  assert.equal(row.hits[0].score,0)
  assert.deepEqual(row.hits[0].versions,['v3'])
  assert.equal(row.hits[0].validity.from,'2025-01-01')
  assert.doesNotMatch(JSON.stringify(row),/敏感正文/)
  assert.equal(history.list().items[0].replay,undefined)
})

test('Wiki 复选首篇按来源计重合，精简回执只统计实际引用，旧同名来源不猜测',()=>{
  const a={id:'a',range:'project',title:'口径',route:'original'}
  const b={...a,id:'b',route:'directory'}
  const trace={directory:[{step:'source',range:'project',selection:'口径'}],reads:[a]}
  const row={total:1,hits:[a],evidence:{trace,citations:[a,a]}}
  assert.deepEqual(wikiContribution(row),[{title:'口径',state:'overlap',cited:true}])
  assert.equal(historySignals(row).wiki_citations,2)
  trace.reads.push(b)
  assert.equal(wikiContribution(row).length,1)
  a.wiki_selected=true
  row.evidence.citations=[a,b]
  row.replay={compact:true,returned:{citation_positions:[2],hits:[]}}
  assert.equal(historySignals(row).wiki_citations,1)
  assert.deepEqual(wikiContribution(row),[
    {title:'口径',state:'overlap',cited:false},{title:'口径',state:'added',cited:true}])
  a.wiki_selected=false
  trace.reads=[a]
  assert.equal(wikiContribution(row).length,1)
})

for (const sqlite of [true,false]) test(`自主 Wiki 核验延续同任务客户端阅读，独立统计 Wiki 读取与输入回执（${sqlite?'SQLite':'文件'}）`,t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wiki-read-'))
  const db=sqlite ? new MemoryDatabase(new DatabaseSync(':memory:')) : undefined
  t.after(()=>{db?.close();fs.rmSync(root,{recursive:true,force:true})})
  const h=new SearchHistory(root,db)
  const input={client:'data-agent',operation:'search',query:'新增活跃人均广告展示',task_id:'T002',
    scope:{kind:'directory',workspace_id:'w',project_id:'p',context_id:'c'},hits:[]}
  const run=(agentVerification,extra={})=>h.record({...input,...extra,context:{navigation:true,agentVerification}})
  const first=run(false)
  const ref=first.id+'.'+first.replay.run
  for(const action of ['index','source','topic','source']) assert.ok(h.recordNavigation(ref,action,1))
  h.updateRun(first.id,row=>{row.input_reports=[{positions:[],citation_positions:[]}];return true})
  const checked=run(true,{evidence_request:'token'})
  assert.equal(checked.id,first.id)
  assert.equal(h.recordNavigation(ref,'source',1),false)
  assert.ok(h.saveEvidence(checked.id,'token',{trace:{reads:[{id:'a'}]},citations:[]}))
  const usage=()=>usageTrace(h.get(first.id))
  assert.equal(usage().source_reads,2)
  assert.equal(usage().wiki_reads,1)
  assert.equal(usage().client_input,null)
  assert.equal(usage().task_match_count,null)
  assert.ok(h.recordNavigation(checked.id+'.'+checked.replay.run,'source',1))
  assert.equal(usageTrace(run(true,{task_id:'T003'})).source_reads,null)
  assert.equal(usageTrace(run(true,{scope:{...input.scope,context_id:'other'}})).source_reads,null)
  run(true,{evidence_request:'retry'})
  assert.ok(h.saveEvidence(first.id,'retry',{trace:{reused:true,reads:[{id:'a'}]},citations:[]}))
  assert.equal(usage().source_reads,3)
  assert.equal(usage().wiki_reads,0)
  run(false)
  assert.equal(usage().source_reads,null)
  for(const extra of [{client:'web',task_id:'T002'},{task_id:undefined}]) {
    const other=run(false,extra)
    assert.ok(h.recordNavigation(other.id+'.'+other.replay.run,'source',1))
    assert.equal(usageTrace(run(true,{task_id:extra.task_id})).source_reads,null)
  }
})

test('目录轨迹按检索运行隔离，重复检索不继承前一轮访问',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wiki-history-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const h=new SearchHistory(root)
  const run=()=>h.record({query:'知识',client:'web',operation:'global-recall',scope:{kind:'all'},hits:[],context:{navigation:true}})
  const row=run(),ref=row.id+'.'+row.replay.run
  assert.equal(h.recordNavigation(ref,'index',10),true)
  assert.equal(h.get(row.id).navigation[0].count,10)
  run()
  assert.equal(h.recordNavigation(ref,'source',1),false)
})

test('同名旧来源不猜测，跨空间同路径按标识区分，重复引文按实际回执统计',()=>{
  const a={id:'a',path:'same',range:'r',title:'同名',route:'directory'}
  const b={id:'b',path:'same',range:'r',title:'同名'}
  const row={hits:[b],total:1,evidence:{trace:{reads:[a,b],directory:[{step:'source',range:'r',selection:'同名'}]},
    citations:[a,a]},replay:{compact:true}}
  assert.equal(historySignals(row).citations,null)
  assert.deepEqual(wikiContribution(row),[{title:'同名',state:'added',cited:false}])
  row.replay.returned={citation_positions:[1,2]}
  assert.equal(historySignals(row).wiki_citations,2)
  assert.deepEqual(wikiContribution(row),[{title:'同名',state:'added',cited:true}])
})
