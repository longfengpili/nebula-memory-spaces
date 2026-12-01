import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { routes } from '../lib/memory-http-routes.mjs'
import { runtimeRoutes } from '../lib/runtime-http-routes.mjs'

const index = new URL('../docs/http-contract-index.md', import.meta.url)
const server = new URL('../server.js', import.meta.url)

// Every operation needs an explicit scope and storage owner. Adding a route
// without choosing one must fail the check, even if the document is regenerated.
const businessGroups = [
  ['实例', '空间登记', 'workspaces settings-workspace'],
  ['空间', '空间、项目及绑定登记', 'projects settings-projects settings-workspace-rename settings-project'],
  ['项目', '项目设置', 'settings-project-rename settings-auto-memory'],
  ['实例', '召回设置或行为设置', 'settings-recall settings-behavior'],
  ['实例', 'SQLite、备份目录及 Git 快照', 'settings-backup backup-inspect backup-initialize backup-run'],
  ['实例', '恢复状态、暂存快照和目标数据库', 'backup-restore-status backup-restore-snapshots backup-restore-download backup-restore-cancel backup-restore-apply'],
  ['实例或指定项目', 'SQLite 关系维护设置与任务队列', 'settings-relation-maintenance settings-relation-ai relation-maintenance-queue audit-relations'],
  ['实例', 'SQLite 巡检凭据与任务队列', 'settings-relation-inspector relation-inspector-status relation-inspector-claim relation-inspector-finish'],
  ['目录绑定', '绑定登记及 data-agent 项目记录', 'settings-directories settings-unbind'],
  ['全局或个人', '记忆目录、召回索引与检索历史', 'global-recall'],
  ['空间或项目', '业务记忆、召回索引与检索历史', 'overview-search'],
  ['项目上下文', '业务记忆、召回索引与检索历史', 'search'],
  ['普通记忆库', '普通引擎与检索历史', 'ordinary-recall'],
  ['项目或其目录上下文', '项目画像与适用范围', 'profile set-project-profile applicable-profile-scopes overview-profile'],
  ['指定画像或层级', '画像正文、修订及适用范围', 'create-authored-profile update-authored-profile authored-profile-revisions applicable-profiles'],
  ['空间', '空间画像与适用范围', 'workspace-profile set-workspace-profile'],
  ['个人', '个人画像、修订及选择记录', 'personal-profile create-managed-personal-profile personal-profile-revisions revise-personal-profile set-personal-analysis-profile'],
  ['个人', '个人画像引擎', 'save-personal-profile'],
  ['项目上下文', '项目记忆、来源与关联', 'source graph project-type link'],
  ['项目上下文', '自动记忆策略及授权记录', 'policy authorize revoke'],
  ['项目上下文', '候选、审核及发布记录', 'candidates history confirm resolve-conflict propose review promote submit-project-note'],
  ['项目上下文', 'SQLite 关系维护与 AI 任务', 'relation-pair relation-advice relation-ai-status relation-ai-claim relation-ai-finish'],
  ['项目上下文', 'data-agent 交付证据、归档及候选', 'capture'],
  ['项目', '业务记忆和原件归档', 'import-project-knowledge'],
  ['个人', '个人知识及原件归档', 'save-personal-memory'],
  ['指定候选', 'SQLite 画像推荐队列', 'enqueue-profile-recommendations review-profile-recommendation'],
  ['可见审核记录', '审核队列、来源及审核决定', 'memory-review-queue memory-review-source memory-review-decision'],
  ['空间', '空间候选、来源、审核及发布记录', 'workspace-candidates import-workspace-candidate workspace-candidate-source review-workspace-candidate publish-workspace-candidate'],
  ['可见归档', '归档元数据和原件文件', 'archive-file'],
  ['可见记忆', '记忆目录、正文、修订及星图', 'catalog memory-updates catalog-source memory-revisions diagram'],
  ['可见记忆对', '记忆关系和关系说明', 'memory-relations confirm-relation relation-reason'],
  ['维护候选', 'SQLite 关系维护队列', 'relation-candidates relation-candidate review-relation-candidate'],
  ['个人', '个人记忆来源', 'diagram-personal-source'],
  ['实例', '检索历史、快照及重跑目标库', 'search-history search-history-entry search-history-remove search-history-clear search-history-rerun recent-hit-queries recall-queries homepage-recall'],
  ['实例', '空间目录与首页汇总', 'homepage-summary']
]

const runtimeGroups = [
  ['页面资源', '面板 HTML 与图标文件', '/ /index.html /icon.svg'],
  ['实例', '进程与引擎状态', '/healthz /version /state /engine-status /events'],
  ['实例', '本地引擎、可选 Hindsight 与检索历史', '/api/engine/recall'],
  ['实例', '进程内近期查询与内置建议', '/queries'],
  ['实例', 'worker-window.json 与本机调度', '/worker-settings'],
  ['实例', '本机调度与 Hindsight 任务状态', '/worker-status'],
  ['实例', 'cost-guard.state.json', '/quota-status'],
  ['个人', '个人画像引擎', '/api/personal/profile'],
  ['本地引擎', '引擎记忆库', '/compact /observe /consolidate'],
  ['实例', 'Hindsight 探测（凭据仅用于本次请求）', '/hindsight-probe'],
  ['实例', '连接配置与凭据存储', '/connection-settings']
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

const mcp = new Set('global-recall overview-search search applicable-profiles submit-project-note save-personal-profile save-personal-memory catalog-source catalog relation-inspector-status relation-inspector-claim relation-inspector-finish'.split(' '))
const dataAgent = new Set('projects settings-projects relation-inspector-status relation-inspector-claim relation-inspector-finish search profile applicable-profiles source policy candidates history authorize revoke capture confirm propose review promote project-type link relation-pair relation-advice relation-ai-status relation-ai-claim relation-ai-finish'.split(' '))

function businessAccess(operation, method) {
  if (operation.startsWith('relation-inspector-')) return '本机同源 + 实例 ID、Bearer 巡检授权'
  if (method === 'POST' && (operation.includes('backup') || operation === 'settings-relation-inspector' ||
      operation.includes('profile-recommendation'))) return '本机网页同源（须带 Origin 与 Sec-Fetch-Site）'
  if (operation === 'ordinary-recall') return '本机同源，仅兼容普通记忆库（SQLite 返回 404）'
  if (operation === 'capture') return '本机同源 + 绑定核验与 data-agent 交付证据'
  if (['relation-pair','relation-advice','relation-ai-status','relation-ai-claim','relation-ai-finish'].includes(operation)) return '本机同源 + 原生空间目录绑定'
  if (operation === 'archive-file') return '本机同源 + 归档可见性'
  if (operation === 'search-history-clear') return '本机同源 + confirm=true'
  return '本机同源'
}

function clients(operation) {
  const names = ['HTTP']
  if (mcp.has(operation)) names.push('MCP')
  if (dataAgent.has(operation)) names.push('data-agent')
  if (['relation-candidates','relation-candidate','review-relation-candidate'].includes(operation)) names.push('关系维护 CLI')
  return names.join('、')
}

export function renderIndex(business = routes, runtime = runtimeRoutes) {
  const businessMeta = expandGroups(businessGroups, Object.keys(business))
  const runtimeMeta = expandGroups(runtimeGroups, Object.keys(runtime))
  const rows = [
    '# 星域 HTTP 契约索引', '',
    '本页由 `node scripts/http-contract-index.mjs` 生成。运行 `node scripts/http-contract-index.mjs --check` 校验。', '',
    '业务表按客户端操作列出，共用搜索路径的三个操作由 scope 区分。本机同源指仅接受回环连接和本机 Host，并核验浏览器来源。提供记忆根目录指纹时必须匹配。调用方列中的 HTTP 包括网页及直接 HTTP 客户端。存储列标明处理该请求的数据或服务，不表示每次请求都会写入。', '',
    '## 业务接口', '',
    '| 操作 | 方法 | 路径 | 范围 | 访问条件 | 存储或服务 | 调用方 |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const [operation, [methods, template]] of Object.entries(business)) {
    const { scope, storage } = businessMeta.get(operation)
    for (const method of methods.split(',')) rows.push(
      '| `' + operation + '` | ' + method + ' | `' + template + '` | ' +
      [scope, businessAccess(operation, method), storage, clients(operation)].join(' | ') + ' |')
  }
  rows.push('', '## 服务直接处理的路径', '',
    '个人画像 POST 先经过业务路由的本机来源检查，再交给引擎处理。服务级 OPTIONS 预检单独处理。', '',
    '| 路径 | 方法 | 范围 | 访问条件 | 存储或服务 | 调用方 |',
    '| --- | --- | --- | --- | --- | --- |')
  for (const [pathname, methods] of Object.entries(runtime)) {
    const { scope, storage } = runtimeMeta.get(pathname)
    for (const method of methods) {
      let access = '服务监听范围'
      if (pathname === '/api/personal/profile') access = '本机同源、个人画像范围'
      if (method === 'POST' && ['/connection-settings','/hindsight-probe'].includes(pathname)) access = '服务监听范围，核验已提供的 Origin'
      if (['/observe','/consolidate'].includes(pathname)) access = '普通引擎模式'
      const client = pathname === '/api/personal/profile' ? 'HTTP、MCP' : pathname === '/healthz' ? 'HTTP、DSH 插件' : 'HTTP'
      rows.push('| `' + pathname + '` | ' + method + ' | ' + [scope, access, storage, client].join(' | ') + ' |')
    }
  }
  return rows.join('\n') + '\n'
}

export function verifyServerPaths(source, runtime = runtimeRoutes) {
  const direct = new Set(Array.from(source.matchAll(/(?<![.\w])pathname\s*===\s*['"](\/[^'"]*)['"]/g), match => match[1]))
  for (const path of direct) if (!Object.hasOwn(runtime, path)) throw new Error('运行时路径未登记 ' + path)
  for (const path of Object.keys(runtime)) if (!direct.has(path)) throw new Error('运行时路径无处理分支 ' + path)
}

export function verifyDocument(actual, expected) {
  if (actual.replaceAll('\r\n', '\n') !== expected) throw new Error('契约文档未同步，请运行 node scripts/http-contract-index.mjs')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const document = renderIndex()
  verifyServerPaths(fs.readFileSync(server, 'utf8'))
  if (process.argv.includes('--check')) verifyDocument(fs.readFileSync(index, 'utf8'), document)
  else fs.writeFileSync(index, document)
  console.log('HTTP 契约索引已校验')
}
