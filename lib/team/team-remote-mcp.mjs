import { Readable } from 'node:stream'
import { handleTeamOperation } from './team-operations.mjs'
import { teamToolOperation } from './team-mcp.mjs'
import { mcpTools } from './team-mcp-tools.mjs'

const versions=['2025-11-25','2025-06-18','2025-03-26']

const object=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const error=(id,code,message)=>({jsonrpc:'2.0',id,error:{code,message}})
const result=(id,result)=>({jsonrpc:'2.0',id,result})

function accepts(header,type) {
  return (header??'').split(',').some(item=>{
    const [media,...parameters]=item.toLowerCase().split(';').map(s=>s.trim())
    return media===type && parameters.every(s=>!/^q\s*=/.test(s) || Number(s.split('=')[1])>0)
  })
}

// 在进程内调用同一团队路由，沿用检索历史、审核回执、巡检领取和授权复核。
async function memberCall(name,args,context) {
  const {method,route,input}=teamToolOperation(name,args)
  const url=new URL('/api/team/'+route,'http://localhost')
  if(method==='GET'){
    for(const [key,value] of Object.entries(input)) if(value!==undefined) url.searchParams.set(key,String(value))
  }
  const req=Readable.from(method==='GET'?[]:[Buffer.from(JSON.stringify(input))])
  Object.assign(req,{method,url:url.pathname+url.search})
  let status,body
  const res={writeHead(code){status=code},end(value){body=JSON.parse(value)}}
  await handleTeamOperation({...context,req,res,url})
  if(status!==200) throw new Error(body?.error??'共享星域请求失败')
  return {content:[{type:'text',text:JSON.stringify(body)}]}
}

export async function handleRemoteMcp({req,res,principal,service,refreshPrincipal}) {
  function send(status,body,headers={}) {
    res.writeHead(status,{'cache-control':'no-store',...(body?{'content-type':'application/json; charset=utf-8'}:{}),...headers})
    res.end(body?JSON.stringify(body):undefined)
    return true
  }
  if(req.method!=='POST') return send(405,undefined,{allow:'POST'})
  if(!accepts(req.headers.accept,'application/json') || !accepts(req.headers.accept,'text/event-stream')){
    return send(406,error(null,-32000,'Accept 需要 application/json 和 text/event-stream'))
  }
  if((req.headers['content-type']??'').split(';')[0].trim().toLowerCase()!=='application/json'){
    return send(415,error(null,-32000,'需要 JSON 正文'))
  }
  const version=req.headers['mcp-protocol-version']
  if(version!==undefined && !versions.includes(version)) return send(400,error(null,-32600,'不支持的 MCP 协议版本'))
  const chunks=[]
  let bytes=0,msg
  try{
    for await(const chunk of req){
      bytes+=chunk.length
      if(bytes>1024*1024) return send(413,error(null,-32600,'请求正文过大'))
      chunks.push(chunk)
    }
    msg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  }catch{return send(400,error(null,-32700,'无效 JSON'))}
  if(refreshPrincipal) principal=refreshPrincipal()
  if(!principal) return send(401,error(null,-32000,'凭据已失效'))
  if(!object(msg) || msg.jsonrpc!=='2.0' || (Object.hasOwn(msg,'id') &&
      typeof msg.id!=='string' && !Number.isSafeInteger(msg.id))) return send(400,error(null,-32600,'无效请求'))
  const {id,method,params}=msg
  if(typeof method!=='string' || !method || (params!==undefined && !object(params))){
    return send(400,error(id??null,-32600,'无效请求'))
  }
  if(id===undefined) return send(202)
  if(method==='initialize'){
    if(typeof params?.protocolVersion!=='string' || !object(params.capabilities) || !object(params.clientInfo)){
      return send(200,error(id,-32602,'初始化参数无效'))
    }
    return send(200,result(id,{protocolVersion:versions.includes(params.protocolVersion)?params.protocolVersion:versions[0],
      serverInfo:{name:'nebula-team',version:'2.0.0'},capabilities:{tools:{}}}))
  }
  if(method==='ping') return send(200,result(id,{}))
  const tools=mcpTools(true,principal.reviewReader===true||principal.isAdmin===true)
  if(method==='tools/list') return send(200,result(id,{tools}))
  if(method!=='tools/call') return send(200,error(id,-32601,'未知 MCP 方法'))
  if(!tools.some(tool=>tool.name===params?.name) || (params.arguments!==undefined && !object(params.arguments))){
    return send(200,error(id,-32602,'工具名称或参数无效'))
  }
  try{
    return send(200,result(id,await memberCall(params.name,params.arguments??{},{principal,service,refreshPrincipal})))
  }catch(e){
    return send(200,result(id,{isError:true,content:[{type:'text',text:e.message}]}))
  }
}
