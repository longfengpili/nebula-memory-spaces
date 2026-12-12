import { createHmac, timingSafeEqual } from 'node:crypto'

const tasks=['match_new','discover_existing','review_existing','recommend_profile']
const routes=new Map([
  ['/api/team/inspections','GET'],['/api/team/inspections/claims','POST'],['/api/team/inspections/results','POST']
])

export function publicLease(grantId,lease) {
  return createHmac('sha256',lease).update(grantId).digest('hex')
}

function ranges(principal) {
  const grants=principal.grants.filter(g=>g.permissions.includes('inspect'))
  return grants.map(g=>({workspace_id:g.workspace_id||'',project_id:g.project_id||''}))
}

export function inspectionSelection(jobs,principal,capabilities=tasks){
  return jobs.selection(null,true,capabilities,undefined,{teamRanges:ranges(principal)})
}

async function input(req){
  const chunks=[]
  let bytes=0
  for await(const chunk of req){
    bytes+=chunk.length
    if(bytes>16384) throw new Error('巡检输入过长')
    chunks.push(chunk)
  }
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')
  if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('巡检输入无效')
  return value
}

export async function handleTeamInspection({req,res,url,principal,service,refreshPrincipal}){
  const method=routes.get(url.pathname)
  if(!method) return false
  const send=(code,body)=>{
    res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
    res.end(JSON.stringify(body))
    return true
  }
  if(req.method!==method) return send(405,{error:'方法不支持'})
  if(!ranges(principal).length) return send(403,{error:'没有巡检授权'})
  const m=service.database.relationMaintenance
  try{
    const data=method==='GET'?{}:await input(req)
    if (refreshPrincipal) principal=refreshPrincipal()
    if (!principal) return send(401,{error:'凭证已失效'})
    if (!ranges(principal).length) return send(403,{error:'没有巡检授权'})
    const capabilities=data.capabilities??tasks
    if(!Array.isArray(capabilities)||!capabilities.length||!capabilities.every(t=>tasks.includes(t))) return send(400,{error:'不支持的巡检任务'})
    const {condition,keys}=inspectionSelection(m.aiJobs,principal,capabilities)
    if(method==='GET'){
      const rows=m.aiJobs.log.withConnection(db=>db.prepare('SELECT status,count(*) AS n FROM relation_ai_jobs WHERE '+condition+' GROUP BY status').all(...keys),{readOnly:true})
      return send(200,{counts:Object.fromEntries(rows.map(r=>[r.status,r.n]))})
    }
    if(url.pathname.endsWith('/claims')){
      const job=m.claimAiInstance(Date.now(),service.profileRecommendations,capabilities,undefined,{teamRanges:ranges(principal)})
      return send(200,{job:job?{...job,lease:publicLease(principal.id,job.lease)}:null})
    }
    if(typeof data.id!=='string'||typeof data.lease!=='string'||!/^[a-f0-9]{64}$/.test(data.lease)) return send(400,{error:'领取信息无效'})
    const row=m.aiJobs.log.withConnection(db=>db.prepare('SELECT lease FROM relation_ai_jobs WHERE id=? AND '+condition).get(data.id,...keys),{readOnly:true})
    if(!row?.lease || !timingSafeEqual(Buffer.from(publicLease(principal.id,row.lease)),Buffer.from(data.lease))) return send(403,{error:'无法核验该接入的任务领取记录'})
    const result=m.finishAiInstance({id:data.id,lease:row.lease,result:data.result,retry:data.retry},Date.now(),service.profileRecommendations)
    return send(200,result)
  }catch{return send(400,{error:'巡检请求未完成，请核对任务与领取状态'})}
}
