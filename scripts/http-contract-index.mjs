import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { routes } from '../lib/memory-http-routes.mjs'
import { runtimeRoutes } from '../lib/runtime/runtime-http-routes.mjs'

const index = new URL('../docs/http-contract-index.md', import.meta.url)
const server = new URL('../lib/runtime/server.mjs', import.meta.url)

// Every operation needs an explicit scope and storage owner. Adding a route
// without choosing one must fail the check, even if the document is regenerated.
const businessGroups = [
  ['实例', '空间登记', 'workspaces settings-workspace'],
  ['空间', '空间、项目及绑定登记', 'bindings settings-projects update-workspace settings-project'],
  ['项目', '项目设置', 'update-project settings-auto-memory'],
  ['实例', '召回设置或行为设置', 'settings-recall settings-behavior settings-smart-review'],
  ['实例', 'SQLite、备份目录及 Git 快照', 'settings-backup backup-inspect backup-initialize backup-run'],
  ['实例', '恢复状态、暂存快照和目标数据库', 'backup-restore-status backup-restore-snapshots backup-restore-download backup-restore-cancel backup-restore-apply'],
  ['实例或指定项目', 'SQLite 关系维护设置与任务队列', 'settings-relation-maintenance settings-relation-ai inspection-findings create-inspection-run'],
  ['实例', '本机模型凭据、模型设置和巡检运行记录', 'inspection-model-settings inspection-model-probe inspection-model-runs create-inspection-model-run'],
  ['实例', 'SQLite 巡检凭据与任务队列', 'inspection-authorization issue-inspection-authorization revoke-inspection-authorization relation-inspector-status relation-inspector-claim relation-inspector-finish'],
  ['实例或指定范围', 'SQLite AI Wiki 设置与发布版本', 'directory-settings directory-content directory-inspection'],
  ['授权范围','读取 Wiki 目录','wiki-index'],
  ['授权范围','展开 Wiki 主题','wiki-topic'],
  ['项目','主动核对 Wiki 来源','wiki-verify'],
  ['核验','管理员核对原文并签发回执','manual-proof'],
  ['核验','枚举要求中可核对的来源','manual-targets'],
  ['核验','读取当前身份与范围的核验结果','verification-receipt'],
  ['核验','检查任务与证据版本','validate-adoption report-input'],
  ['全局或指定范围', 'AI Wiki 概览与发布历史', 'directory-library'],
  ['项目上下文', '已发布项目记忆及内置模型运行记录', 'project-directory-draft'],
  ['目录绑定', '星域绑定撤销记录', 'settings-unbind'],
  ['全局或个人', '记忆目录、召回索引与检索历史', 'global-recall'],
  ['空间或项目', '业务记忆、召回索引与检索历史', 'overview-search'],
  ['项目上下文', '业务记忆、召回索引与检索历史', 'search'],
  ['项目或其目录上下文', '画像适用范围与总览', 'applicable-profile-scopes overview-profile'],
  ['个人、空间或项目', '画像条目、来源、历史修订与适用范围', 'list-profiles create-profile update-profile profile-revisions applicable-profiles'],
  ['个人、空间或项目', 'SQLite 画像转换回执、审核候选与正式记忆', 'convert-profile'],
  ['项目上下文', '项目记忆、来源与关联', 'link'],
  ['项目上下文', '自动记忆策略及授权记录', 'policy authorize revoke'],
  ['项目上下文', '候选、审核及发布记录', 'candidates history propose review promote submit-project-note'],
  ['项目上下文', 'SQLite 关系维护与 AI 任务', 'relation-pair relation-advice relation-ai-status relation-ai-claim relation-ai-finish'],
  ['项目上下文', 'data-agent 交付证据、归档及候选', 'capture'],
  ['项目', '业务记忆和原件归档', 'import-project-knowledge'],
  ['个人或项目上下文', '已收录口径与入库比对结果', 'compare-memory-candidate'],
  ['个人', '个人知识及原件归档', 'save-personal-memory'],
  ['可见审核记录', '审核队列、来源及审核决定', 'reviews review-detail review-source review-decision'],
  ['空间', '空间候选、来源、审核及发布记录', 'workspace-candidates import-workspace-candidate workspace-candidate-source review-workspace-candidate publish-workspace-candidate'],
  ['可见归档', '归档元数据和原件文件', 'archive-file legacy-archive-file'],
  ['可见记忆', '记忆目录、正文、修订及星图', 'catalog memory-updates catalog-source memory-merge memory-description memory-ranking memory-sources memory-revisions publish-memory-revision memory-revision graph'],
  ['可见记忆对', '记忆关系和关系说明', 'memory-relations confirm-relation relation-reason'],
  ['实例', '检索历史、快照及重跑目标库', 'search-history search-history-entry search-history-remove search-history-clear search-history-rerun recent-hit-queries recall-queries homepage-recall'],
  ['实例', '标记已定位的知识缺口，不执行模型调用', 'search-history-gap'],
  ['项目', '检索历史与 AI Wiki 证据', 'search-history-evidence'],
  ['已绑定任务', '交付物、引用记忆、候选与回执', 'homepage-delivery'],
  ['项目上下文', 'SQLite 交付回执、审核与记忆版本', 'capture-receipt'],
  ['实例', '空间目录与首页汇总', 'homepage-summary']
]

const runtimeGroups = [
  ['页面资源', '面板 HTML 与图标文件', '/ /index.html /icon.svg'],
  ['实例', '进程与引擎状态', '/healthz /api/runtime/version /api/runtime/state /api/runtime/engine /api/runtime/events'],
  ['实例', '本地引擎、可选 Hindsight 与检索历史', '/api/engine/recall'],
  ['实例', '进程内近期查询与内置建议', '/api/runtime/queries'],
  ['实例', 'worker-window.json 与本机调度', '/api/settings/worker'],
  ['实例', '本机调度与 Hindsight 任务状态', '/api/runtime/worker'],
  ['实例', 'cost-guard.state.json', '/api/runtime/quota'],
  ['本地引擎', '引擎记忆库', '/api/engine/compactions /api/engine/observations /api/engine/consolidations'],
  ['实例', 'Hindsight 探测（凭据仅用于本次请求）', '/api/integrations/hindsight/probes'],
  ['实例', '连接配置与凭据存储', '/api/settings/connections']
]

function expandGroups(groups, keys) {
  const metadata = new Map()
  for (const [scope, storage, names] of groups) {
    for (const key of names.split(' ')) {
      if (metadata.has(key)) throw new Error('重复契约 ' + key)
      metadata.set(key, { scope, storage })
    }
  }
  for (const key of keys) if (!metadata.has(key)) throw new Error('缺少契约 ' + key)
  for (const key of metadata.keys()) if (!keys.includes(key)) throw new Error('失效契约 ' + key)
  return metadata
}

const mcp = new Set('reviews review-detail review-source verification-receipt validate-adoption report-input wiki-verify global-recall overview-search search applicable-profiles submit-project-note create-profile save-personal-memory catalog-source catalog relation-inspector-status relation-inspector-claim relation-inspector-finish'.split(' '))
const dataAgent = new Set('report-input validate-adoption wiki-verify bindings settings-projects relation-inspector-status relation-inspector-claim relation-inspector-finish search compare-memory-candidate applicable-profiles catalog-source policy candidates history authorize revoke capture capture-receipt review-decision propose review promote update-project link relation-pair relation-advice relation-ai-status relation-ai-claim relation-ai-finish'.split(' '))

function businessAccess(operation, method) {
  if(['manual-proof','manual-targets'].includes(operation)) return '同源管理员网页'
  if(['verification-receipt','validate-adoption','report-input'].includes(operation)) return '本人连接或同源网页'
  if (method !== 'GET' && (operation.includes('inspection-model') || operation==='project-directory-draft')) return '本机网页同源（须带 Origin 与 Sec-Fetch-Site）'
  if (operation === 'search-history-evidence') return '本机网页同源和本次检索凭据'
  if (operation === 'create-inspection-run') return '本机同源；画像推荐须网页同源凭据'
  if (['publish-memory-revision','memory-ranking','memory-description','memory-merge'].includes(operation)) return '本机网页同源（须带 Origin 与 Sec-Fetch-Site）'
  if (operation === 'convert-profile') return '星域网页同源（须带 Origin 与 Sec-Fetch-Site），团队仅管理员'
  if (['reviews','review-detail','review-source'].includes(operation)) return '管理员或本人 API、MCP 连接只读，成员不可访问'
  if (operation === 'review-decision') return '按审核类型核对网页来源、项目绑定或关系范围'
  if (operation.startsWith('relation-inspector-')) return '本机同源 + 实例 ID、Bearer 巡检授权'
  if (method !== 'GET' && (operation.includes('backup') || ['issue-inspection-authorization','revoke-inspection-authorization'].includes(operation))) return '本机网页同源（须带 Origin 与 Sec-Fetch-Site）'
  if (operation === 'compare-memory-candidate') return '本机同源；项目须核验绑定与收录授权'
  if (['capture-receipt','homepage-delivery'].includes(operation)) return '本机同源 + 目录绑定核验'
  if (operation === 'capture') return '本机本人连接 + 目录绑定与版本化原件核验'
  if (['relation-pair','relation-advice','relation-ai-status','relation-ai-claim','relation-ai-finish'].includes(operation)) return '本机同源 + 原生空间目录绑定'
  if (operation === 'legacy-archive-file') return '仅历史归档链接；仍校验可见性'
  if (operation === 'archive-file') return '本机同源 + 归档可见性'
  if (operation === 'search-history-gap') return '管理员网页同源，仅历史中已登记的缺口'
  if (operation === 'search-history-clear') return '本机同源 + confirm=true'
  return '本机同源'
}

function clients(operation) {
  const names = ['HTTP']
  if (mcp.has(operation)) names.push('MCP')
  if (dataAgent.has(operation)) names.push('data-agent')
  if (['reviews','review-detail','review-decision'].includes(operation)) names.push('关系维护 CLI')
  return names.join('、')
}

export function contractEntries(business = routes, runtime = runtimeRoutes) {
  const businessMeta = expandGroups(businessGroups, Object.keys(business))
  const runtimeMeta = expandGroups(runtimeGroups, Object.keys(runtime))
  const entries = []
  for (const [operation, [methods, path]] of Object.entries(business)) {
    const { scope, storage } = businessMeta.get(operation)
    const path_parameters = [...path.matchAll(/:(\w+)/g)].map(match=>match[1])
    for (const method of methods.split(',')) entries.push({handler:'business',operation,method,path,path_parameters,
      scope, access:businessAccess(operation,method), storage, clients:clients(operation)})
  }
  for (const [pathname, methods] of Object.entries(runtime)) {
    const { scope, storage } = runtimeMeta.get(pathname)
    for (const method of methods) {
      let access = '服务监听范围'
      if (method !== 'GET' && ['/api/settings/connections','/api/settings/worker','/api/integrations/hindsight/probes'].includes(pathname)) access = '服务监听范围，核验已提供的 Origin'
      if (['/api/engine/observations','/api/engine/consolidations'].includes(pathname)) access = '普通引擎模式'
      const client = pathname === '/healthz' ? 'HTTP、DSH 插件' : 'HTTP'
      entries.push({ handler:'runtime', method, path:pathname, scope, access, storage, clients:client })
    }
  }
  return entries
}

export function renderIndex(business = routes, runtime = runtimeRoutes) {
  const entries = contractEntries(business,runtime)
  const rows = [
    '# 星域 HTTP 契约索引', '',
    '本页由 `node scripts/http-contract-index.mjs` 生成。运行 `node scripts/http-contract-index.mjs --check` 校验，使用 `--json` 输出机器可读的接口清单。', '',
    '业务表按客户端操作列出，共用搜索路径的三个操作由 scope 区分。已认领实例的网页请求须先通过管理员会话校验。本机同源是业务处理器的附加来源检查。本机工具经系统账号专用通道访问允许的业务操作，远程工具使用已授权的业务接口。提供记忆根目录指纹时必须匹配。调用方列中的 HTTP 包括网页及直接 HTTP 客户端。存储列标明处理该请求的数据或服务，不表示每次请求都会写入。', '',
    '## 业务接口', '',
    '| 操作 | 方法 | 路径 | 范围 | 访问条件 | 存储或服务 | 调用方 |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const {handler,operation,method,path,scope,access,storage,clients} of entries) {
    if (handler==='business') rows.push('| `' + operation + '` | ' + method + ' | `' + path + '` | ' +
      [scope,access,storage,clients].join(' | ') + ' |')
  }
  rows.push('', '## 服务直接处理的路径', '',
    '服务级 OPTIONS 预检单独处理。', '',
    '| 路径 | 方法 | 范围 | 访问条件 | 存储或服务 | 调用方 |',
    '| --- | --- | --- | --- | --- | --- |')
  for (const {handler,path,method,scope,access,storage,clients} of entries) {
    if (handler==='runtime') rows.push('| `' + path + '` | ' + method + ' | ' +
      [scope,access,storage,clients].join(' | ') + ' |')
  }
  return rows.join('\n') + '\n'
}

export function verifyServerPaths(source, runtime = runtimeRoutes) {
  const direct = new Set(Array.from(source.matchAll(/(?<![.\w])pathname\s*===\s*['"](\/[^'"]*)['"]/g), match => match[1]))
  for (const path of direct) if (!Object.hasOwn(runtime, path)) throw new Error('运行时路径未登记 ' + path)
  for (const path of Object.keys(runtime)) if (!direct.has(path)) throw new Error('运行时路径无处理分支 ' + path)
}

export function verifyGuide(html) {
  const methods = new Set(['GET','POST','PUT','PATCH','DELETE'])
  const expected = new Set(contractEntries().filter(row=>!['/','/index.html','/icon.svg'].includes(row.path))
    .map(row=>row.method+' '+row.path))
  const shown = new Set()
  for (const match of html.matchAll(/<span class="tag [^"]*">([^<]+)<\/span><code>([^<]+)<\/code>/g)) {
    if (methods.has(match[1])) shown.add(match[1]+' '+match[2])
  }
  for (const item of expected) if (!shown.has(item)) throw new Error('架构图缺少 '+item)
  for (const item of shown) if (!expected.has(item)) throw new Error('架构图含旧接口 '+item)
}

export function verifyDocument(actual, expected) {
  if (actual.replaceAll('\r\n', '\n') !== expected) throw new Error('契约文档未同步，请运行 node scripts/http-contract-index.mjs')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const document = renderIndex()
  verifyServerPaths(fs.readFileSync(server, 'utf8'))
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(contractEntries(),null,2)+'\n')
    process.exit(0)
  }
  if (process.argv.includes('--check')) {
    verifyDocument(fs.readFileSync(index, 'utf8'), document)
    verifyGuide(fs.readFileSync(new URL('../docs/api-architecture.html',import.meta.url),'utf8'))
  }
  else fs.writeFileSync(index, document)
  console.log('HTTP 契约索引已校验')
}
