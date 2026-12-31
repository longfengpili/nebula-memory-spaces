import { teamOrigin } from '../team-client.mjs'
// stdio 客户端仅使用配置的星域地址。业务范围由服务端核验。
const endpoints = new Map([
  ['get_wiki_index',['GET','wiki/index']], ['get_wiki_topic',['GET','wiki/topics']],
  ['get_memory',['GET','detail']], ['get_memory_source',['GET','source']],
  ['report_memory_input',['POST','memory-input-reports']],
  ['get_verification_receipt',['GET','verification-receipts']], ['validate_memory_adoption',['POST','memory-adoptions/validate']],
  ['verify_wiki_evidence',['POST','wiki/verify']],
  ['search_memories', ['GET','search']], ['get_applicable_profiles',['GET','profiles']],
  ['create_profile',['POST','profiles']], ['submit_memory',['POST','memories']],
  ['get_memory_stats',['GET','stats']], ['get_inspection_queue',['GET','inspections']],
  ['claim_inspection_task',['POST','inspections/claims']], ['submit_inspection_result',['POST','inspections/results']]
])

export function teamToolOperation(name,args={}) {
  if(name==='list_reviews') return {method:'GET',route:'reviews',input:{limit:50,...args}}
  if(name==='get_review'||name==='get_review_source'){
    const {review_id,...input}=args
    if(typeof review_id!=='string'||!/^[a-z]+:[A-Za-z0-9_-]+$/.test(review_id)) throw Error('审核编号无效')
    return {method:'GET',route:'reviews/'+encodeURIComponent(review_id)+(name==='get_review_source'?'/source':''),input}
  }
  const mapping=endpoints.get(name)
  if (!mapping) throw new Error('未知 MCP 工具')
  if (args.work_directory || args.namespace) throw new Error('共享接入请使用已授权的空间和项目 ID')
  const [method,route]=mapping
  const input={...args}
  if (name==='search_memories') {
    input.q=input.query
    input.layer=input.scope ?? (input.project_id?'project':input.workspace_id?'workspace':'global')
    if(input.layer==='context') input.layer='project'
    input.top_k=input.top_k ?? input.limit
    delete input.query; delete input.limit; delete input.scope
  }
  if(name==='get_applicable_profiles'){
    input.applicable=true
    if(input.layer) input.filter_layer=input.layer
    input.layer=input.scope
    delete input.scope
  }
  if(name==='submit_memory'){
    if(!['personal','workspace','project'].includes(input.scope)) throw new Error('请选择个人、空间或项目记忆')
    input.layer=input.scope; delete input.scope
  }
  if(name==='create_profile'){
    const fields=['layer','workspace_id','project_id','source_type','title','text','tags','importance']
    if(!['personal','workspace','project'].includes(input.layer) || input.source_type!=='text' ||
        Object.keys(input).some(key=>!fields.includes(key))) throw new Error('请选择授权范围并提供文本画像')
  }
  if (name==='get_wiki_topic') {
    if (!/^[a-f0-9]{64}$/.test(input.topic_id)) throw Error('无效主题')
    return {method,route:route+'/'+input.topic_id,input}
  }
  return {method,route,input}
}

// 工具列表按已认证的连接展示。发现失败时只隐藏管理入口，实际请求仍由服务端复核。
export async function canListReviews({url,token}){
  try {
    const response=await fetch(new URL('/api/team/identity',teamOrigin(url)),{
      headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(3000)})
    return response.ok && (await response.json()).review_reader===true
  } catch { return false }
}

export async function teamToolCall(name,args,{url,token}) {
  if (!url || !token) throw new Error('共享接入需要同时配置 NEBULA_TEAM_URL 和 NEBULA_TEAM_TOKEN')
  const base = teamOrigin(url)
  const {method,route,input}=teamToolOperation(name,args)
  const target=new URL('/api/team/'+route,base)
  const headers={authorization:'Bearer '+token}
  let body
  if(method==='POST'){
    headers['content-type']='application/json'
    body=JSON.stringify(input)
  }else{
    for(const [key,value] of Object.entries(input)) if(value!==undefined) target.searchParams.set(key,String(value))
  }
  const response=await fetch(target,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(name==='verify_wiki_evidence'?200000:15000)})
  if(!response.ok) throw new Error('共享星域请求失败（HTTP '+response.status+'）')
  return response.json()
}
