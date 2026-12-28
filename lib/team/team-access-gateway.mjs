import {requestAddress} from '../runtime/mode-http.mjs'
import {isInspectionCredentialRoute} from '../memory-http-routes.mjs'
import {TeamOAuth} from './team-oauth.mjs'
import {OwnerConnections} from '../owner/owner-connections.mjs'
import {handleOAuth} from './team-oauth-http.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { TeamAccess, tokenHash } from './team-access.mjs'

const admin = Object.freeze({id:'administrator', actor_id:'administrator', actor_name:'管理员', client:'admin', isAdmin:true, grants:[]})
const sessionLifetime = 8 * 60 * 60 * 1000
const cookieName = 'nebula_team_session'

function json(res, status, value) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store'})
  res.end(JSON.stringify(value))
  return true
}

function download(res, envelope) {
  res.setHeader('content-disposition', 'attachment; filename="nebula-access.nebula"')
  return json(res, 201, envelope)
}

function page(res, name) {
  res.writeHead(200, {'content-type':'text/html; charset=utf-8', 'cache-control':'no-store',
    'x-frame-options':'DENY', 'referrer-policy':'no-referrer'})
  res.end(fs.readFileSync(new URL('../../web/' + name + '.html', import.meta.url)))
  return true
}

async function input(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new TypeError()
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 64 * 1024) throw new TypeError()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function teamOrigin(value, localOnly = false) {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || (localOnly && !loopback)) {
    throw new TypeError('请将 NEBULA_TEAM_ORIGIN 设为 HTTPS 来源地址；本机可使用 HTTP 回环地址')
  }
  return url.origin
}

function memberIdentity(service, principal) {
  const {id, actor_id, actor_name, client, client_type} = principal
  const grants = principal.grants.map(({layer, permissions, workspace_id, project_id}) => {
    const grant = {layer, permissions}
    if (!workspace_id) return grant
    grant.workspace_id = workspace_id
    if (project_id) grant.project_id = project_id
    // 授权可先于空间或项目登记。未登记时仍保留授权标识。
    let space
    try { space = service.workspace(workspace_id) }
    catch (error) {
      if (error.message === '工作空间 ID 无效' || error.message === '工作空间未登记：' + workspace_id) return grant
      throw error
    }
    grant.workspace_name = space.name
    if (project_id) {
      const projects = service.native.metadata(workspace_id).projects
      if (projects && Object.hasOwn(projects, project_id)) grant.project_name = projects[project_id].name
    }
    return grant
  })
  return {credential_id:id, actor_id, actor_name, client, client_type:client_type ?? null, grants,...(principal.reviewReader===true?{review_reader:true}:{})}
}

export class TeamGateway {
  constructor(root, service, env = process.env, adminDigest = null, mode=()=>'team', localAvailable=()=>false) {
    if (mode() === 'team' && !adminDigest && (!env.NEBULA_ADMIN_TOKEN || env.NEBULA_ADMIN_TOKEN.length < 8)) throw new Error('团队模式须配置至少 8 字符的 NEBULA_ADMIN_TOKEN')
    this.adminDigest = adminDigest ?? (env.NEBULA_ADMIN_TOKEN ? tokenHash(env.NEBULA_ADMIN_TOKEN) : null)
    this.origin = env.NEBULA_TEAM_ORIGIN ? teamOrigin(env.NEBULA_TEAM_ORIGIN) : null
    this.sessions = new Map()
    this.streams = new Map()
    this.service = service
    this.localAvailable = localAvailable
    // 授权库独立于记忆根目录，切换或恢复业务库时不会恢复已撤销凭据。
    this.access = new TeamAccess(path.join(path.resolve(root) + '.team-access', 'credentials.sqlite3'))
    this.teamEnabled = () => mode() === 'team'
    this.owners = new OwnerConnections(this.access.db,service)
    this.oauth = new TeamOAuth(this.access,{owners:this.owners,teamEnabled:this.teamEnabled})
  }

  async handle(req, res, url, closing = false) {
    if (this.closed) return json(res, 503, {error:'服务正在关闭'})
    const route = url.pathname
    const get = req.method === 'GET'
    if (get && route === '/healthz') return json(res, 200, {service:'dsh-nebula-memory', mode:this.teamEnabled()?'team':'single'})
    let origin = this.origin
    if (!origin) {
      try { origin = teamOrigin((req.socket.encrypted ? 'https://' : 'http://') + req.headers.host, true) }
      catch { return json(res, 400, {error:'请配置团队服务来源地址'}) }
    }
    const session = (req.headers.cookie || '').split(';').map(entry => entry.trim()).find(entry => entry.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
    const address = requestAddress(req)
    const localOwner = !this.teamEnabled() && address.direct && origin.startsWith('http://') && address.origin === origin
    const ownerSession = () => !req.headers.authorization && (localOwner || this.sessions.get(session) > Date.now())
    if (await handleOAuth({req,res,url,origin,oauth:this.oauth,closing,service:this.service,ownerSession})) return true
    const secure = origin.startsWith('https://') ? '; Secure' : ''
    const sameOrigin = req.headers.origin ? req.headers.origin === origin :
      Boolean(req.headers.referer && URL.canParse(req.headers.referer) && new URL(req.headers.referer).origin === origin)
    if ((req.headers.origin && !sameOrigin) || req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, {error:'请求来源不匹配'})
    if (isInspectionCredentialRoute(req,route)) {
      if (!address.direct) return json(res,403,{error:'巡检凭证仅限本机直连'})
      if (closing) return json(res,503,{error:'记忆库正在切换'})
      // The instance inspection handler validates its own Bearer token and instance.
      return false
    }
    if (get && route === '/team-login') return page(res, 'team-login')
    if (route === '/api/team/login') {
      if (req.method !== 'POST' || !sameOrigin) return json(res, 403, {error:'请从本服务登录'})
      let body
      try { body = await input(req) } catch { return json(res, 400, {error:'无效的登录请求'}) }
      if(typeof body?.token!=='string') return json(res,401,{error:'登录凭据无效'})
      const owner=this.adminDigest && timingSafeEqual(tokenHash(body.token),this.adminDigest)
      if(!owner) return json(res,401,{error:'管理员凭证无效'})
      for (const [key, expiry] of this.sessions) if (expiry <= Date.now()) this.sessions.delete(key)
      const session = randomBytes(32).toString('base64url')
      this.sessions.set(session, Date.now() + sessionLifetime)
      res.setHeader('set-cookie', cookieName + '=' + session + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' + secure)
      return json(res, 200, {ok:true})
    }
    if (route === '/api/team/activate' || route === '/api/team/activation-preview') {
      if (!this.teamEnabled()) return json(res,403,{error:'当前为单人模式，成员接入已暂停'})
      if (req.method !== 'POST') return json(res, 405, {error:'不支持此方法'})
      if (closing) return json(res, 503, {error:'记忆库正在切换'})
      let body
      try { body = await input(req) } catch { return json(res, 400, {error:'无效的激活请求'}) }
      if (!this.teamEnabled()) return json(res,403,{error:'当前为单人模式，成员接入已暂停'})
      const result = route === '/api/team/activate' ? this.access.activate(body, origin) : this.access.preview(body, origin)
      return result ? json(res, 200, result) : json(res, 401, {error:'激活文件无效、已使用、已过期或已撤销'})
    }
    const bearer = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1]
    const toolPrincipal = () => this.owners.authenticate(bearer) || (this.teamEnabled() ? this.access.authenticate(bearer) : null)
    let principal
    if (bearer) principal = toolPrincipal()
    else if (ownerSession()) {
      if (!get && !sameOrigin) return json(res, 403, {error:'请从本服务操作'})
      principal = admin
    }
    if (!principal) {
      if (get && ['/', '/team-access', '/owner-connections', '/team-mode', '/memory-settings', '/memories', '/memory-reviews', '/memory-profiles'].includes(route) && !req.headers.authorization) {
        res.writeHead(303, {location:'/team-login', 'cache-control':'no-store'})
        res.end()
        return true
      }
      return json(res, 401, {error:'凭据无效或已撤销'})
    }
    if (closing && route !== '/api/restores/status') return json(res, 503, {error:'记忆库正在切换'})
    if (route === '/owner-connections' || route === '/api/owner-connections' || route.startsWith('/api/owner-connections/')) {
      if (!ownerSession()) return json(res,403,{error:'请用管理员网页登录'})
      if (get && route === '/owner-connections') return page(res,'owner-connections')
      if (get && route === '/api/owner-connections') return json(res,200,{items:this.owners.list(),local_available:this.localAvailable(),local_clients:this.owners.localActivity()})
      const match = /^\/api\/owner-connections\/([a-f0-9-]{36})$/.exec(route)
      if (match && req.method === 'DELETE') {
        const revoked = this.owners.revoke(match[1])
        return json(res,revoked ? 200 : 404,{revoked})
      }
      return json(res,405,{error:'不支持此方法'})
    }
    if (route === '/api/team/identity') {
      if (principal.isAdmin) return json(res, 403, {error:'需要成员凭据'})
      if (!get) return json(res, 405, {error:'不支持此方法'})
      return json(res, 200, memberIdentity(this.service, principal))
    }
    if (route === '/team-access' || route === '/api/team/logout' || route === '/api/team/grants' || route.startsWith('/api/team/grants/')) {
      if (!principal.isAdmin) return json(res, 403, {error:'需要管理员权限'})
      if (route !== '/api/team/logout' && !this.teamEnabled()) return json(res,403,{error:'成员授权仅在团队模式开放'})
      if (get && route === '/team-access') return page(res, 'team-access')
      if (req.method === 'POST' && route === '/api/team/logout') {
        this.sessions.delete(session)
        for (const stream of this.streams.get(session) ?? []) stream.end()
        res.setHeader('set-cookie', cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secure)
        return json(res, 200, {ok:true})
      }
      if (route === '/api/team/grants') {
        if (get) return json(res, 200, {items:this.access.list()})
        if (req.method === 'POST') {
          let issued
          try { issued = this.access.issueActivation(await input(req), origin) }
          catch (e) {
            if (!(e instanceof SyntaxError || e instanceof TypeError)) throw e
            return json(res, 400, {error:'请检查成员信息、范围和权限'})
          }
          return download(res, issued)
        }
      }
      const replacement = /^\/api\/team\/grants\/([a-f0-9-]{36})\/reissue$/.exec(route)
      if (replacement && req.method === 'POST') {
        try {
          const result = this.access.reissue(replacement[1], await input(req), origin)
          return result.envelope ? download(res, result.envelope) : json(res, result.status, {error:result.error})
        } catch (error) {
          if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
          return json(res, 400, {error:'请检查有效时间和接入类型'})
        }
      }
      if (/^\/api\/team\/grants\/[a-f0-9-]{36}$/.test(route)) {
        const id = route.split('/').pop()
        if (req.method === 'DELETE') {
          const revoked = this.access.revoke(id)
          return json(res, revoked ? 200 : 404, {revoked})
        }
        if (req.method === 'PATCH') {
          try {
            const credential = this.access.update(id, (await input(req))?.grants)
            return json(res, credential ? 200 : 404, {credential})
          } catch (e) {
            if (!(e instanceof SyntaxError || e instanceof TypeError)) throw e
            return json(res, 400, {error:'请检查范围和权限'})
          }
        }
      }
      return json(res, 405, {error:'不支持此方法'})
    }
    if (route.startsWith('/api/team/')) {
      try {
        const {handleTeamOperation} = await import('./team-operations.mjs')
        await handleTeamOperation({req, res, url, principal, service:this.service, refreshPrincipal:()=>principal.isAdmin ? principal : toolPrincipal()})
      } catch {
        if (res.headersSent) res.end()
        else json(res, 500, {error:'团队请求处理失败'})
        return true
      }
      if (!res.headersSent) json(res, 404, {error:'未找到入口'})
      return true
    }
    if (!principal.isAdmin) return json(res, 403, {error:'需要管理员权限'})
    if (!localOwner && session && !bearer && get && route === '/api/runtime/events') {
      const streams=this.streams.get(session) ?? new Set()
      this.streams.set(session, streams)
      streams.add(res)
      const timer=setTimeout(()=>res.end(), Math.max(0,this.sessions.get(session)-Date.now()))
      timer.unref()
      res.once('close',()=>{
        clearTimeout(timer)
        streams.delete(res)
        if (!streams.size) this.streams.delete(session)
      })
    }
    return false
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.access.close()
    for (const streams of this.streams.values()) for(const stream of streams) stream.end()
    this.streams.clear()
    this.sessions.clear()
  }
}
