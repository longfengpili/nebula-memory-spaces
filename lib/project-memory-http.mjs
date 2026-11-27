import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectMemory } from './project-memory.mjs'

const pages = new Map([
  ['/projects', new URL('./project-memory.html', import.meta.url)],
  ['/memories', new URL('./memory-overview.html', import.meta.url)]
])
const service = new ProjectMemory()

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const operations = new Set(['policy', 'candidates', 'history', 'authorize', 'revoke',
  'capture', 'confirm', 'propose', 'review', 'promote', 'project-type', 'link'])
const readOperations = new Set(['policy', 'candidates', 'history'])

async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error('请求内容过大')
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('请求须为 JSON 对象')
  delete data.work_directory
  return data
}

export async function handleProjectMemory(req, res, url, diagramConfig) {
  const panel = pages.get(url.pathname)
  if (!panel && !url.pathname.startsWith('/api/project-memory/')) return false
  const isPanel = Boolean(panel)
  const host = req.headers.host ?? ''
  const origin = req.headers.origin
  const peer = req.socket.remoteAddress ?? ''
  if (!/^(?:(?:::ffff:)?127\.|::1$)/i.test(peer) ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
      (!isPanel && ((origin && origin !== 'http://' + host) || req.headers['sec-fetch-site'] === 'cross-site'))) {
    json(res, 403, { error: '项目记忆仅接受同源本地请求' })
    return true
  }
  const operation = url.pathname.slice('/api/project-memory/'.length)
  const mutation = operations.has(operation) && !readOperations.has(operation)
  if (req.method !== (mutation ? 'POST' : 'GET')) {
    json(res, 405, { error: '请求方法不适用于此入口' })
    return true
  }
  if (mutation && req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    json(res, 415, { error: '写入须使用 application/json' })
    return true
  }
  if (isPanel) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'" })
    res.end(fs.readFileSync(panel))
    return true
  }
  const args = Object.fromEntries(url.searchParams)
  // 接口只接收已登记的逻辑 ID，避免把文件系统路径带进浏览器请求。
  delete args.work_directory
  delete args.rebuild
  try {
    if (operations.has(operation)) {
      const input = mutation ? await body(req) : args
      const scope = { workspace_id: input.workspace_id, project_id: input.project_id, context_id: input.context_id }
      json(res, 200, { scope, result: service.workflow(operation, input) })
      return true
    }
    const graphConfig = {
      ...diagramConfig,
      mcpDirs: [process.env.NEBULA_DATA_DIR, process.env.MEMORY_NEBULA_DATA_DIR,
        path.join(os.homedir(), '.agent-memory')]
    }
    const handlers = {
      workspaces: () => service.workspaces(),
      projects: () => service.projects(args.workspace_id),
      profile: () => service.profile(args),
      search: () => service.search(args),
      source: () => service.source(args),
      graph: () => service.graph(args),
      diagram: () => service.diagram(graphConfig),
      catalog: () => service.catalogOverview(graphConfig),
      'catalog-source': () => service.catalogSource(graphConfig, args.id),
      'diagram-personal-source': () => service.diagramSource({ path: args.path })
    }
    if (!Object.hasOwn(handlers, operation)) json(res, 404, { error: '未知项目记忆入口' })
    else json(res, 200, handlers[operation]())
  } catch (error) {
    json(res, 400, { error: error.code ? '读取项目资料失败，请核对工作空间配置与本机文件' : error.message })
  }
  return true
}
