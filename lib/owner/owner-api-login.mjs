import {createServer} from 'node:http'
import {randomBytes,createHash} from 'node:crypto'
import {once} from 'node:events'

async function submit(origin,route,data,form=false) {
  const response = await fetch(origin+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'content-type':form ? 'application/x-www-form-urlencoded' : 'application/json'},
    body:form ? new URLSearchParams(data) : JSON.stringify(data)})
  if (!response.ok) throw new Error('星域登录失败（HTTP '+response.status+'）')
  return response.json()
}

export async function browserApiGrant(origin,showUrl) {
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const callback = Promise.withResolvers()
  const server = createServer((req,res)=>{
    const url = URL.parse(req.url,'http://127.0.0.1')
    const codes = url?.searchParams.getAll('code')
    if (req.method !== 'GET' || url?.pathname !== '/callback' || codes.length !== 1 || !codes[0] ||
        url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) {
      res.writeHead(400).end()
      return
    }
    res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer'})
    res.end('授权已返回客户端，可关闭本页。')
    callback.resolve(codes[0])
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  let timeout
  try {
    const redirect_uri = 'http://127.0.0.1:'+server.address().port+'/callback'
    const {client_id} = await submit(origin,'/oauth/register',{client_name:'API 客户端',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})
    if (typeof client_id !== 'string' || !client_id) throw new Error('星域未返回有效的客户端编号')
    const request = {client_id,redirect_uri,resource:origin+'/api/team'}
    const query = new URLSearchParams({...request,scope:'nebula.business',client_type:'api',response_type:'code',
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),state})
    showUrl(origin+'/oauth/authorize?'+query)
    timeout = setTimeout(()=>callback.reject(new Error('浏览器登录超时，请重新发起连接')),600000)
    const code = await callback.promise
    return await submit(origin,'/oauth/token',{...request,grant_type:'authorization_code',code,code_verifier:verifier},true)
  } finally {
    clearTimeout(timeout)
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
}
