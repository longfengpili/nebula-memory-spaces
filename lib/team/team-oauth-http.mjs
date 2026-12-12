import {randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {OAuthError, oauthScope,businessScope} from './team-oauth.mjs'

const page = readFileSync(new URL('../../web/team-oauth.html',import.meta.url),'utf8')
const json = (res,status,body) => {
  res.writeHead(status,{'content-type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(body))
  return true
}
function params(values) {
  const result = Object.create(null)
  for (const [key,value] of values) {
    if (Object.hasOwn(result,key)) throw new OAuthError('invalid_request')
    result[key] = value
  }
  return result
}
async function body(req,format) {
  if (req.headers['content-type']?.split(';')[0].trim() !== format) throw new OAuthError('invalid_request')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 64*1024) throw new OAuthError('invalid_request')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString()
  if (format === 'application/json') return JSON.parse(raw)
  return params(new URLSearchParams(raw))
}

export async function handleOAuth({req,res,url,origin,oauth,closing,service,ownerSession=()=>false}) {
  const route = url.pathname
  const wellKnown = '/.well-known/oauth-protected-resource'
  if (!['/mcp',wellKnown,wellKnown+'/mcp','/.well-known/oauth-authorization-server'].includes(route) &&
      !route.startsWith('/oauth/')) return false
  res.setHeader('cache-control','no-store')
  res.setHeader('referrer-policy','no-referrer')
  res.setHeader('x-content-type-options','nosniff')
  if (closing) return json(res,503,{error:'temporarily_unavailable'})
  const get = req.method === 'GET'
  const post = req.method === 'POST'
  if (req.headers.origin && req.headers.origin !== origin && !(get && route === '/oauth/authorize')) return json(res,403,{error:'invalid_origin'})
  if (get && [wellKnown,wellKnown+'/mcp'].includes(route)) return json(res,200,{
    resource:origin+'/mcp',authorization_servers:[origin],scopes_supported:[oauthScope],bearer_methods_supported:['header']
  })
  if (get && route === '/.well-known/oauth-authorization-server') return json(res,200,{
    issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',
    registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
    code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:[oauthScope,businessScope]
  })
  if (route === '/mcp') {
    const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    const refreshPrincipal = () => oauth.authenticate(token,origin)
    const principal = refreshPrincipal()
    if (!principal) {
      res.setHeader('www-authenticate',`Bearer resource_metadata="${origin}${wellKnown}/mcp", scope="${oauthScope}"`)
      return json(res,401,{error:'invalid_token'})
    }
    const {handleRemoteMcp} = await import('./team-remote-mcp.mjs')
    await handleRemoteMcp({req,res,url,principal,service,refreshPrincipal})
    return true
  }
  try {
    if (post && route === '/oauth/register') return json(res,201,oauth.register(await body(req,'application/json')))
    if (post && route === '/oauth/token') return json(res,200,oauth.exchange(await body(req,'application/x-www-form-urlencoded'),origin))
    const cookie = 'nebula_oauth_flow'
    const cookieFlags = '; Path=/oauth/; HttpOnly; SameSite=Strict' + (origin.startsWith('https:') ? '; Secure' : '')
    if (get && route === '/oauth/authorize') {
      const request = params(url.searchParams)
      const flow = oauth.begin(request,origin)
      const nonce = randomBytes(16).toString('base64')
      res.setHeader('set-cookie',cookie+'='+flow+cookieFlags+'; Max-Age=600')
      res.setHeader('x-frame-options','DENY')
      res.setHeader('content-security-policy',`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`)
      res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
      const config = JSON.stringify({flow,client:oauth.flow(flow,origin).client,redirect:request.redirect_uri,
        member:oauth.teamEnabled() && request.resource===origin+'/mcp',signedIn:ownerSession()}).replaceAll('<','\\u003c')
      res.end(page.replace('NONCE',nonce).replace('PAGE_CONFIG',()=>config))
      return true
    }
    if (post && ['/oauth/preview','/oauth/approve','/oauth/approve-owner'].includes(route)) {
      if (req.headers.origin !== origin) return json(res,403,{error:'invalid_origin'})
      const id = (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)
      const data = await body(req,'application/json')
      if (!id || data?.flow !== id) return json(res,403,{error:'invalid_request'})
      if (route === '/oauth/preview') return json(res,200,oauth.preview(id,data.envelope,origin))
      const request = oauth.flow(id,origin).request
      const redirect = new URL(request.redirect_uri)
      const owner = route === '/oauth/approve-owner'
      if (owner && !ownerSession()) return json(res,401,{error:'login_required'})
      redirect.searchParams.set('code',oauth.approve(id,origin,owner))
      if (request.state != null) redirect.searchParams.set('state',request.state)
      res.setHeader('set-cookie',cookie+'='+cookieFlags+'; Max-Age=0')
      return json(res,200,{redirect:redirect.href})
    }
    return json(res,405,{error:'invalid_request'})
  } catch (error) {
    if (error instanceof OAuthError || error instanceof SyntaxError) return json(res,400,{error:error instanceof OAuthError ? error.message : 'invalid_request'})
    throw error
  }
}
