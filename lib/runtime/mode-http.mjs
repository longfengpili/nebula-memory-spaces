import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isInspectionCredentialRoute } from '../memory-http-routes.mjs'

const cookieName = 'nebula_mode_trial'
const windowMs = 5 * 60 * 1000
const pageFile = new URL('../../web/team-mode.html', import.meta.url)
const localNames = new Set(['127.0.0.1', '[::1]', 'localhost'])
const localPeers = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function reply(res, status, value) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store',
    'x-content-type-options':'nosniff'})
  res.end(JSON.stringify(value))
  return true
}

export function requestAddress(req) {
  const headers = req.headers
  const host = headers.host
  if (typeof host !== 'string' || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?$/i.test(host)) return {}
  const peer = localPeers.has(req.socket.remoteAddress)
  const forwarded = Object.keys(headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-real-ip' || key === 'via')
  const secure = req.socket.encrypted || (peer && headers['x-forwarded-proto'] === 'https')
  let url
  try { url = new URL((secure ? 'https://' : 'http://') + host) } catch { return {} }
  return {origin:url.origin, direct:peer && !forwarded && localNames.has(url.hostname), secure}
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw Error()
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw Error()
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString())
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
  return value
}

function trialInfo(pending) {
  if (!pending) return null
  const {id,mode,origin,expiresAt} = pending
  return {id,mode,origin,expiresAt}
}

function publicStatus(state) {
  const {mode,confirmed,managed,hasAdmin,origin} = state
  return {mode,confirmed,managed,hasAdmin,origin,trialReady:state.trialReady,pending:trialInfo(state.pending)}
}

export function createModeHttp(controller, authorizeManagement) {
  // 每个运行实例限制失败总数，反代传入的客户端地址不能重置计数。
  let failures = []
  const sessions = new Map()

  function authenticate(res, check) {
    const now = Date.now()
    failures = failures.filter(at => now - at < windowMs)
    if (failures.length >= 10) {
      res.setHeader('retry-after', String(Math.ceil((failures[0] + windowMs - now) / 1000)))
      reply(res, 429, {error:'尝试次数过多，请稍后再试'})
      return false
    }
    if (check()) return true
    failures.push(now)
    reply(res, 401, {error:'管理凭据无效'})
    return false
  }

  return async function handleMode(req, res, url) {
    const route = url.pathname
    const state = controller.status()
    const restricted = state.mode === 'setup' || Boolean(state.pending)
    const get = req.method === 'GET'
    const manage = route === '/team-mode' || route.startsWith('/api/mode/')
    const address = requestAddress(req)
    const reject = () => reply(res, 403, {error:'请通过已配置的服务地址访问'})
    if (get && route === '/healthz' ) {
      return reply(res, 200, {service:'dsh-nebula-memory', mode:state.mode})
    }
    const expected = state.pending?.origin || state.origin
    const local = address.direct
    const external = address.secure && address.origin && (expected ? address.origin === expected : state.mode === 'setup')
    if (!address.origin || (!local && !external)) return reject()
    if (!manage && !restricted) {
      if (expected && address.origin !== expected && !(local && isInspectionCredentialRoute(req,route))) return reject()
      if (local && (req.headers.origin && req.headers.origin !== address.origin || req.headers['sec-fetch-site'] === 'cross-site')) return reject()
      return false
    }
    if ((req.headers.origin && req.headers.origin !== address.origin) || req.headers['sec-fetch-site'] === 'cross-site') return reject()
    if (!manage) {
      if (get && route === '/') {
        res.writeHead(303, {location:'/team-mode', 'cache-control':'no-store'})
        res.end()
        return true
      }
      return reject()
    }
    if (state.hasAdmin && !state.pending && authorizeManagement && await authorizeManagement(req,res,url)) return true
    if (get && route === '/team-mode') {
      const embedded = url.searchParams.get('view') === 'dialog' && state.mode !== 'setup'
      const page = readFileSync(pageFile)
      res.writeHead(200, {'content-type':'text/html; charset=utf-8', 'cache-control':'no-store',
        'x-frame-options':embedded ? 'SAMEORIGIN' : 'DENY', 'referrer-policy':'no-referrer',
        'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors "+(embedded ? "'self'" : "'none'")+"; base-uri 'none'"})
      res.end(page)
      return true
    }
    if (get && route === '/api/mode/status') return reply(res, 200, publicStatus(state))
    if (!['/api/mode/stage', '/api/mode/login', '/api/mode/confirm'].includes(route)) return reply(res, 404, {error:'未知模式管理入口'})
    if (req.method !== 'POST') return reply(res, 405, {error:'请使用 POST'})
    if (req.headers.origin !== address.origin) return reject()
    if (!state.managed) return reply(res, 409, {error:'当前启动方式不支持网页切换模式'})
    let body
    try { body = await readBody(req) } catch { return reply(res, 400, {error:'请提供有效的 JSON 请求'}) }
    // 读取请求体期间可能发生另一请求的暂存、确认或回退。
    const current = controller.status()
    if (JSON.stringify(publicStatus(state)) !== JSON.stringify(publicStatus(current))) return reply(res, 409, {error:'模式已变化，请刷新页面'})
    if (route === '/api/mode/stage') {
      if (state.pending) return reply(res, 409, {error:'请先完成当前模式的确认'})
      if (state.hasAdmin) {
        if (!authenticate(res, () => typeof body.currentToken === 'string' && controller.verifyAdmin(body.currentToken))) return true
      } else if (state.mode === 'setup') {
        if (!authenticate(res, () => typeof body.setupCode === 'string' && controller.verifySetupCode(body.setupCode))) return true
      } else if (!local || state.mode !== 'standalone' || req.headers.authorization) return reject()
      if (!['standalone','team'].includes(body.mode)) return reply(res, 400, {error:'请选择单人或团队模式'})
      if (!local && (body.origin || address.origin) !== address.origin) return reject()
      let pending
      try { pending = await controller.stage({mode:body.mode,origin:body.origin || address.origin,adminToken:body.adminToken}) }
      catch (error) { return reply(res, 409, {error:error.message}) }
      res.once('finish', () => controller.restart())
      return reply(res, 202, {pending:trialInfo(pending)})
    }
    if (!state.pending) return reply(res, 409, {error:'当前没有待确认的模式'})
    if (state.pending.expiresAt <= Date.now()) return reply(res,410,{error:'试运行已过期，正在恢复原配置'})
    if (state.trialReady === false) {
      res.setHeader('retry-after','1')
      return reply(res,503,{error:'候选实例正在启动，请稍后重试'})
    }
    if (address.origin !== state.pending.origin) return reject()
    if (route === '/api/mode/login') {
      if (!authenticate(res, () => typeof body.currentToken === 'string' && controller.verifyAdmin(body.currentToken))) return true
      for (const [key, entry] of sessions) if (entry.until <= Date.now() || entry.id !== state.pending.id) sessions.delete(key)
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value)
      const key = randomBytes(32).toString('base64url')
      sessions.set(key, {id:state.pending.id, origin:address.origin, until:Date.now() + windowMs})
      res.setHeader('set-cookie', cookieName + '=' + key + '; Path=/api/mode; HttpOnly; SameSite=Strict; Max-Age=300' + (address.secure ? '; Secure' : ''))
      return reply(res, 200, {ok:true})
    }
    const key = (req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
    const session = sessions.get(key)
    if (!session || session.until <= Date.now() || session.id !== body.id || session.id !== state.pending.id || session.origin !== address.origin) {
      return reply(res, 401, {error:'请在候选服务地址登录管理员后确认'})
    }
    try {
      const status = await controller.confirm(body.id)
      sessions.delete(key)
      return reply(res, 200, {status:publicStatus(status)})
    } catch (error) { return reply(res, 409, {error:error.message}) }
  }
}
