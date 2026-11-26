import fs from 'node:fs'
import { ProjectMemory } from './project-memory.mjs'

const panel = new URL('./project-memory.html', import.meta.url)
const service = new ProjectMemory()

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export async function handleProjectMemory(req, res, url) {
  if (url.pathname !== '/projects' && !url.pathname.startsWith('/api/project-memory/')) return false
  const isPanel = url.pathname === '/projects'
  const host = req.headers.host ?? ''
  const origin = req.headers.origin
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
      (!isPanel && ((origin && origin !== 'http://' + host) || req.headers['sec-fetch-site'] === 'cross-site'))) {
    json(res, 403, { error: '项目记忆仅接受同源本地请求' })
    return true
  }
  if (req.method !== 'GET') {
    json(res, 405, { error: '项目记忆 HTTP 入口仅供读取' })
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
    const operation = url.pathname.slice('/api/project-memory/'.length)
    const handlers = {
      workspaces: () => service.workspaces(),
      projects: () => service.projects(args.workspace_id),
      profile: () => service.profile(args),
      search: () => service.search(args),
      source: () => service.source(args),
      graph: () => service.graph(args)
    }
    if (!Object.hasOwn(handlers, operation)) json(res, 404, { error: '未知项目记忆入口' })
    else json(res, 200, handlers[operation]())
  } catch (error) {
    json(res, 400, { error: error.code ? '读取项目资料失败，请核对工作空间配置与本机文件' : error.message })
  }
  return true
}
