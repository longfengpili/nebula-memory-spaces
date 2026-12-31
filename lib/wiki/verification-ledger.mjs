import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {visibleEntry} from '../reviews/memory-revision-history.mjs'
import {requireReviewAdmin} from '../team/team-member-review.mjs'
import {activeDisputes,hitId} from '../relations/definition-governance.mjs'
import {memorySnapshot} from '../reviews/memory-revisions.mjs'

export const ledgerSchema=`
 CREATE TABLE IF NOT EXISTS verification_requirements(
   id TEXT PRIMARY KEY, actor TEXT NOT NULL, scope TEXT NOT NULL, task TEXT NOT NULL,
   fingerprint TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
   UNIQUE(actor,scope,task,fingerprint)) STRICT;
 CREATE TABLE IF NOT EXISTS verification_receipts(
   id TEXT PRIMARY KEY, requirement TEXT NOT NULL REFERENCES verification_requirements(id),
   fingerprint TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
   UNIQUE(requirement,fingerprint)) STRICT;
`
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const scopeKey=s=>JSON.stringify([s.workspace_id||'',s.project_id||'',s.context_id||''])
const task=s=>String(s.task_id||'')
const timestamp=()=>new Date().toISOString()
export function sourceId(hit,scope){
  if(hit.source_file && hit.path===hit.source_file.archive_id) return hit.path
  if(hit.path?.startsWith('source-archive:')) return hit.path
  return hitId(hit,scope)
}

function stamp(service,id,file){
  const db=service.database
  let revision
  if(id?.startsWith('business:')){
    const [space,path]=JSON.parse(id.slice(9))
    const row=db.db.prepare("SELECT entry_id FROM memory_entries WHERE record_id=? AND coalesce(workspace_id,'personal')=? AND status='published' AND entry_type='memory'").get(path.split('/')[1],space)
    if(!row) throw Error('来源不可用')
    const entry=db.memory(row.entry_id)
    const version=db.db.prepare('SELECT context_id,max(version) AS version FROM memory_revisions WHERE entry_id=? GROUP BY context_id ORDER BY context_id').all(row.entry_id)
    revision=hash([memorySnapshot(entry),version,entry.scope,entry.project_id,entry.context_id])
  } else if(id?.startsWith('source-archive:')){
    const [,archive,version]=id.split(':')
    const row=db.db.prepare('SELECT version,body,scope_json,provenance_json FROM source_archives WHERE id=? AND version=?').get(archive,version)
    if(!row || !file && JSON.parse(row.provenance_json??'{}')?.status!=='published') throw Error('归档来源不可用')
    revision=hash(row)
  } else throw Error('来源无效')
  if(file){
    const actual=service.sourceArchive.file(file.archive_id,String(file.index))
    if(actual.sha256!==file.sha256 || createHash('sha256').update(readFileSync(actual.path)).digest('hex')!==file.sha256)
      throw Error('原件已变化')
  } else if(!revision) throw Error('缺少原件版本')
  return revision ?? file.sha256
}

export function registerRequirement(service,input,result,actor='owner'){
  const db=service.database.db,scope=scopeKey(input)
  const query=String(input.query??input.q??'').trim()
  const ids=[...new Set([...(result.hits??[]),...(result.evidence?.citations??[])].map(h=>sourceId(h,input)).filter(Boolean))].sort()
  const data={query,ids,proposed_answer:input.proposed_answer||'',version:input.version||'',
    as_of:input.as_of||'',known_at:input.known_at||''}
  const args=[actor,scope,task(input),hash(data)]
  const found=db.prepare('SELECT id FROM verification_requirements WHERE actor=? AND scope=? AND task=? AND fingerprint=?').get(...args)
  if(found) return found.id
  const id=randomUUID()
  db.prepare('INSERT INTO verification_requirements VALUES(?,?,?,?,?,?)').run(id,...args,JSON.stringify({...data,at:timestamp()}))
  return id
}

// Caller supplies only a reference. Evidence must come from the server verifier.
export function issueClaimProofs(service,input,result,actor){
  const {evidence}=result
  if(evidence?.status!=='partial'||!evidence.claims?.length||evidence.claims.some(c=>c.status==='conflict')) return []
  return service.database.transaction(()=>evidence.claims.filter(c=>c.status==='verified').map(c=>{
    const refs=new Set(c.cites)
    const include=item=>{for(const id of item.depends_on){
      const parent=evidence.claims.find(p=>p.id===id && p.status==='verified')
      if(!parent)throw Error('依赖缺失')
      for(const ref of parent.cites)refs.add(ref)
      if(!visited.has(id)){visited.add(id);include(parent)}
    }}
    const visited=new Set()
    include(c)
    const citations=evidence.citations.filter(q=>refs.has(q.ref))
    if(!refs.size||citations.length!==refs.size) throw Error('缺少原文')
    const proof=issueProof(service,input,{evidence:{...evidence,answer:c.text,citations}},actor,'wiki_claim',c.id)
    return {claim_id:c.id,claim_receipt_id:proof.receipt_id,source_ids:proof.source_ids}
  }))
}

export function issueProof(service,input,result,actor='owner',method='wiki_ai',claimId){
  const {evidence}=result
  if(evidence?.status!==(method==='wiki_claim'?'partial':'sufficient')||!evidence.answer?.trim()||!evidence.citations?.length ||
      input.known_at||input.as_of||input.version) throw Error('没有可签发的现行证据')
  return service.database.transaction(()=>{
    const db=service.database.db
    const requirement=input.requirement_id || registerRequirement(service,input,result,actor)
    const row=db.prepare('SELECT value FROM verification_requirements WHERE id=? AND actor=? AND scope=? AND task=?').get(requirement,actor,scopeKey(input),task(input))
    if(!row) throw Error('核验要求不可用')
    const req=JSON.parse(row.value)
    if(req.query!==String(input.query??input.q).trim() || req.proposed_answer!==(input.proposed_answer||'') ||
        req.known_at||req.as_of||req.version) throw Error('核验目标已变化')
    const citations=evidence.citations.map(c=>{
      const id=sourceId(c,input)
      if(!c.quote?.trim()) throw Error('缺少原文引文')
      return {id,ref:c.ref,quote:c.quote,source_file:c.source_file,revision:stamp(service,id,c.source_file)}
    })
    if(activeDisputes(service.database.relationMaintenance,new Set(citations.map(c=>c.id))).length) throw Error('存在争议')
    const data={method,claim:evidence.answer,citations,...(claimId?{claim_id:claimId}:{}),...(method==='manual'?{reviewer:input.reviewer}: {})}
    const key=hash(data)
    const previous=db.prepare('SELECT id FROM verification_receipts WHERE requirement=? AND fingerprint=?').get(requirement,key)
    const id=previous?.id??randomUUID()
    if(!previous) db.prepare('INSERT INTO verification_receipts VALUES(?,?,?,?)').run(id,requirement,key,JSON.stringify({...data,at:timestamp()}))
    return {requirement_id:requirement,receipt_id:id,method,source_ids:[...new Set(citations.map(c=>c.id))]}
  })
}

export function readProof(service,input,actor='owner',allowed=()=>true){
  const row=service.database.db.prepare(`SELECT r.value,q.task,q.value AS request,q.id FROM verification_receipts r
    JOIN verification_requirements q ON q.id=r.requirement WHERE r.id=? AND q.actor=? AND q.scope=?`).get(input.receipt_id,actor,scopeKey(input))
  if(!row) throw Error('回执不可用')
  const data=JSON.parse(row.value)
  if(!data.citations.every(c=>allowed(c.id,c.source_file))) throw Error('回执不可用')
  let status=data.method==='wiki_claim'?'claim_verified':'verified'
  try {
    if(data.citations.some(c=>stamp(service,c.id,c.source_file)!==c.revision)) status='stale'
    if(activeDisputes(service.database.relationMaintenance,new Set(data.citations.map(c=>c.id))).length) status='disputed'
  } catch {status='stale'}
  return {...data,query:JSON.parse(row.request).query,task_id:row.task,requirement_id:row.id,receipt_id:input.receipt_id,status}
}

export function checkAdoption(service,input,actor='owner',allowed){
  if(!Array.isArray(input.items)||!input.items.length||input.items.length>100) throw Error('需要采用明细')
  return input.items.map(item=>{
    const proof=readProof(service,{...input,receipt_id:item.receipt_id},actor,allowed)
    if(proof.status==='claim_verified'){
      if(item.claim_id!==proof.claim_id || proof.task_id!==task(input) ||
         proof.requirement_id!==item.requirement_id || item.claim!==proof.claim ||
         !proof.citations.some(c=>c.id===item.memory_id)) throw Error('限定回执只能核对本任务原结论')
      return {receipt_id:proof.receipt_id,claim_id:item.claim_id,status:'claim_verified',adoption_allowed:false}
    }
    if(proof.status!=='verified'||item.claim!==proof.claim||!proof.citations.some(c=>c.id===item.memory_id))
      throw Error('核验回执与采用结论、来源或版本不符')
    if(proof.task_id!==task(input)||item.requirement_id && item.requirement_id!==proof.requirement_id){
      const current=service.database.db.prepare('SELECT value FROM verification_requirements WHERE actor=? AND scope=? AND task=? AND id=?')
        .get(actor,scopeKey(input),task(input),item.requirement_id)
      const req=current&&JSON.parse(current.value)
      if(!req||req.query!==proof.query||req.known_at||req.as_of||req.version||req.proposed_answer&&req.proposed_answer!==proof.claim)
        throw Error('需要本任务的同一核验要求')
    }
    return {receipt_id:proof.receipt_id,memory_id:item.memory_id,status:'verified'}
  })
}

export function manualProof(service,input,actor){
  requireReviewAdmin(actor)
  return service.database.transaction(()=>{
    const row=service.database.db.prepare('SELECT * FROM verification_requirements WHERE id=?').get(input.requirement_id)
    if(!row) throw Error('找不到核验要求')
    const req=JSON.parse(row.value)
    const [workspace_id,project_id,context_id]=JSON.parse(row.scope)
    const {memory_id,quote,claim}=input
    if(row.actor!=='owner'||!req.ids.includes(memory_id)||!memory_id.startsWith('business:')||
        typeof quote!=='string'||!quote.trim()||quote.length>2000||typeof claim!=='string'||!claim.trim()||claim.length>1200)
      throw Error('请选择本次命中并填写原文和结论')
    const source=visibleEntry(service,memory_id)
    if(!source?.body.includes(quote)||input.revision!==stamp(service,memory_id)) throw Error('来源已更新或引文不匹配')
    const proof=issueProof(service,{...req,workspace_id,project_id,context_id,task_id:row.task,
      requirement_id:row.id,reviewer:actor.actor_name},{evidence:{status:'sufficient',answer:claim,
        citations:[{id:memory_id,quote,ref:'人工核对'}]}},row.actor,'manual')
    const db=service.database
    const matches=db.db.prepare("SELECT id FROM search_history WHERE json_extract(value,'$.verification.requirement_id')=?").all(row.id)
    for(const {id} of matches){
      const history=db.readRecord('search_history','',id)
      if(history?.verification && !history.verification.receipt_id){
        Object.assign(history.verification,proof,{status:'verified',adoption_allowed:true,reason:'checked',next_action:'read_sources'})
        db.writeRecord('search_history','',id,history)
      }
    }
    return proof
  })
}

export function sourceStatus(service,id){
  const db=service.database.db
  if(activeDisputes(service.database.relationMaintenance,new Set([id])).length) return 'disputed'
  const row=db.prepare(`SELECT r.id,q.scope FROM verification_receipts r JOIN verification_requirements q
    ON r.requirement=q.id WHERE q.actor='owner' AND json_extract(r.value,'$.method')!='wiki_claim' AND EXISTS(SELECT 1 FROM json_each(r.value,'$.citations') c
    WHERE json_extract(c.value,'$.id')=?) ORDER BY json_extract(r.value,'$.at') DESC LIMIT 1`).get(id)
  if(!row) return
  const [workspace_id,project_id,context_id]=JSON.parse(row.scope)
  return readProof(service,{workspace_id,project_id,context_id,receipt_id:row.id}).status
}

export function manualTargets(service,req){
  const stored=service.database.db.prepare('SELECT value FROM verification_requirements WHERE id=? AND actor=?').get(req,'owner')
  if(!stored) return []
  return JSON.parse(stored.value).ids.flatMap(id=>{
    if(!id.startsWith('business:')) return []
    try{return [{id,title:visibleEntry(service,id).title,revision:stamp(service,id)}]}catch{return []}
  })
}
