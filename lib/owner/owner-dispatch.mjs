import {Readable} from 'node:stream'
import {resolveProjectContext} from '../projects/project-scope.mjs'
import {memoryRootFingerprint} from '../storage-paths.mjs'
import {resolveMemoryRoute} from '../memory-http-routes.mjs'
import {ownerPrincipal} from './owner-principal.mjs'
import {handleTeamOperation} from '../team/team-operations.mjs'
import {recordTeamEvent} from '../team/team-provenance.mjs'

const nativeBusiness = new Set([
  'global-recall','overview-search','search','applicable-profiles','list-profiles','overview-profile',
  'catalog-source','catalog','policy','candidates','history','capture','capture-receipt',
  'compare-memory-candidate','save-personal-memory','submit-project-note','create-profile'
])

export function ownerDispatch({service,port,closing,native,onBusinessUse}) {
  return async ({client,method,target,body,headers={}})=>{
    if(closing()) return {status:503,value:{error:'星域正在切换'}}
    if(!['api','data-agent','mcp'].includes(client) || typeof target!=='string' || !target.startsWith('/api/') ||
        !['GET','POST','PATCH'].includes(method)) return {status:403,value:{error:'仅限业务工具操作'}}
    const url=new URL(target,'http://127.0.0.1:'+port)
    if(headers['x-nebula-memory-root'] && headers['x-nebula-memory-root']!==memoryRootFingerprint(service.root))
      return {status:403,value:{error:'本机星域的记忆根目录与当前选择不匹配'}}
    if(method==='GET' && ['mcp','data-agent'].includes(client) && url.pathname==='/api/owner/context')
      return {status:200,value:resolveProjectContext(service,Object.fromEntries(url.searchParams)).scope}
    if(method==='GET' && client==='mcp' && url.pathname==='/api/owner/workspace')
      return {status:200,value:{workspace_id:service.workspace(url.searchParams.get('workspace_id')).workspace_id}}
    const team=url.pathname.startsWith('/api/team/')
    const operation=team?url.pathname.slice(10):resolveMemoryRoute(url.pathname,method)?.operation
    if(team ? !/^(identity|search|profiles|stats|detail|source|graph|revisions|memories|bindings|policy|receipts|capture-check|comparisons|deliveries|history)$/.test(operation) :
       !nativeBusiness.has(operation)) return {status:403,value:{error:'此操作需要单独授权'}}
    const principal=ownerPrincipal(service,{id:'instance-owner',client:'local-'+client,client_type:client})
    if(team && operation==='identity') {
      if(method!=='GET') return {status:405,value:{error:'不支持此方法'}}
      return {status:200,value:{credential_id:principal.id,actor_id:principal.actor_id,actor_name:principal.actor_name,
        client:principal.client,client_type:client,grants:principal.grants.map(g=>{
          const workspace_name=g.workspace_id?service.workspace(g.workspace_id).name:undefined
          const project_name=g.project_id?service.native.metadata(g.workspace_id).projects[g.project_id].name:undefined
          return {...g,workspace_name,project_name}
        })}}
    }
    // 保留已登记目录的原生返回结构；服务端自行生成请求头，客户端不能指定身份或管理会话。
    const bytes=body===undefined?Buffer.alloc(0):Buffer.from(JSON.stringify(body))
    const req=Readable.from(bytes.length?[bytes]:[])
    req.method=method
    req.url=target
    req.ownerClient=client
    req.socket={localPort:port,remoteAddress:'127.0.0.1'}
    req.headers={host:'127.0.0.1:'+port,'content-type':'application/json','content-length':String(bytes.length)}
    if(typeof headers['x-nebula-memory-root']==='string') req.headers['x-nebula-memory-root']=headers['x-nebula-memory-root']
    const result={}
    const res={writeHead(status){result.status=status},end(data){result.value=JSON.parse(data)}}
    if(team) await handleTeamOperation({req,res,url,principal,service,refreshPrincipal:()=>closing()?null:principal})
    else {
      url.searchParams.set('client_source',client)
      await native(req,res,url)
      if(method!=='GET' && result.status>=200 && result.status<300)
        recordTeamEvent(service.database,principal,String(result.value?.id || operation),'local-'+operation)
    }
    if (result.status >= 200 && result.status < 300) onBusinessUse?.(client)
    return result
  }
}
