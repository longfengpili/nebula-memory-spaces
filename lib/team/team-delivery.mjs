import { createHash } from 'node:crypto'
import { captureCandidate, compareCapture } from '../delivery/capture-comparison.mjs'
import { verifyDeliveryEvidence } from '../delivery/delivery-evidence.mjs'
import { captureDelivery, listCaptureReceipts } from '../delivery/capture-receipts.mjs'
import {validateDelivery} from '../delivery/adoption-gate.mjs'
import { deliverySourceId } from '../storage/source-archive.mjs'
import { recordTeamEvent } from './team-provenance.mjs'
import { allowsTeamAccess } from './team-access.mjs'
import { permittedArchive } from './team-wiki-evidence.mjs'
import { teamRows } from './team-catalog.mjs'
import { recordAcceptedMemoryUsage, scoreMemoryId } from '../recall/recall-scoring.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const localId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

function bind(service, scope, grantId, id) {
  if (!localId.test(id)) throw new Error('本机项目 UUID 无效')
  return service.database.transaction(()=>{
    const metadata = service.native.load(scope.workspace_id)
    const context_id = 'C'+BigInt('0x'+digest(JSON.stringify([grantId,scope.workspace_id,scope.project_id,id])).slice(0,24))
    metadata.team_contexts ??= {}
    if (!Object.hasOwn(metadata.team_contexts,context_id)) {
      metadata.team_contexts[context_id]={grant_id:grantId,project_id:scope.project_id,context_id}
      service.native.save(scope.workspace_id,metadata)
    }
    return {scope:{...scope,context_id},result:{connected:true}}
  })
}

export function teamDelivery({service,scope:requested,grantId,principal,operation,input}) {
  const {workspace_id,project_id,context_id}=requested
  const scope={workspace_id,project_id,...(context_id?{context_id}:{})}
  if (!service.database || !grantId || service.workspace(workspace_id).storage!=='native' ||
      !Object.hasOwn(service.native.metadata(workspace_id).projects??{},project_id)) throw new Error('团队项目无效')
  if (operation==='bind') return bind(service,{workspace_id,project_id},grantId,input.local_project_id)
  const check=()=>{
    const registration=service.native.metadata(workspace_id).team_contexts?.[context_id]
    const mayReadReceipt=operation==='receipt' && principal && allowsTeamAccess(principal,'read_receipt',
      {layer:'project',workspace_id,project_id})
    if (!registration || registration.project_id!==project_id || registration.grant_id!==grantId && !mayReadReceipt) {
      throw Object.assign(new Error('当前授权与项目绑定不一致'),{status:403})
    }
    return registration
  }
  check()
  const rows=service.native.metadata(workspace_id).team_contexts??{}
  const contexts=[...service.bindings(workspace_id),...Object.values(rows)].filter(r=>r.project_id===project_id)
  const captureCheck=filters=>{
    const pages=service.native.projectPages(scope,{projectWide:true}).filter(p=>!p.superseded_by)
    return service.compareVisiblePages(filters,{scope,native:true,pages},new Map(pages.map(p=>[p.path,p])),
      new Set(contexts.map(row=>row.context_id)))
  }
  const scoped={database:service.database,native:service.native,captureCheck}
  if (operation==='policy') {
    const {enabled,project_enabled,binding_enabled,mode,receipt_version,accepted_usage_evidence}=service.native.run('policy',scope,{},contexts)
    return {scope,result:{enabled,project_enabled,binding_enabled,mode,receipt_version,accepted_usage_evidence}}
  }
  if (operation==='lookup') return captureCheck(input)
  if (operation==='compare') return compareCapture(scoped,captureCandidate({...input,...scope},'project'),null,{terms:input.terms})
    .then(result=>({...result,scope}))
  if (operation==='receipt') {
    const {kind,task_id,receipt_id}=input
    const result=listCaptureReceipts(scoped,scope,[{kind,task_id,receipt_id}],check).get(JSON.stringify([kind,task_id]))
    if (!result || result.grant_id!==check().grant_id) throw Object.assign(new Error('回执不存在'),{status:404})
    return {scope,result}
  }
  if (operation!=='deliver') throw new Error('未知团队交付操作')
  const verified=verifyDeliveryEvidence(scope,input)
  const {files,buffers,adopted,used}=verified
  const {task_id,kind}=input
  const archive={id:deliverySourceId(scope,task_id,kind),version:'v001',title:'交付原件 · '+task_id,scope,files}
  const result=service.database.transaction(()=>{
    validateDelivery(service,scope,input,verified,'team:'+(principal?.id??grantId),(id,file)=>{
      const current={...scope,layer:'project'}
      if(file){
        if(!permittedArchive(principal,current,service.sourceArchive.manifest(file.archive_id).scope)) return false
        if(file.archive_id===id) return true
      }
      return teamRows(service,principal,current,['memory'],true).some(row=>row.id===id ||
        row.record_id && scoreMemoryId(row,{path:(row.layer==='personal'?'personal/':'native/')+row.record_id,level:row.layer})===id)
    })
    const receipt=captureDelivery(scoped,scope,input,()=>{
      const batch=service.native.run('capture',scope,input,contexts)
      if (principal) {
        for (const row of batch.capturedRows) {
          recordTeamEvent(service.database,principal,JSON.stringify([workspace_id,row.id]),'created')
        }
        for (const decision of input.decisions.filter(d=>d.action==='reuse')) {
          const [space,path]=JSON.parse(decision.target_id.slice('business:'.length))
          recordTeamEvent(service.database,principal,JSON.stringify([space,path.slice('native/'.length)]),'reused')
        }
      }
      return batch
    },{grant_id:grantId,source_verification:'archive_sha256',review_attestation:'client_verify_delivery'})
    // Save and revalidate immutable bytes on every retry, even if the receipt already exists.
    service.sourceArchive.saveDatabase(archive,buffers)
    if (principal && used.length) {
      let rows
      try { rows=teamRows(service,principal,{...scope,layer:'project'},['memory'],true) }
      catch (error) { if (error.status!==403) throw error }
      const visible=new Map()
      for(const row of rows??[]){
        const page=row.record_id ? service.native.page({...row.record,id:row.record_id,
          level:row.layer==='workspace'?'company':row.layer,project_id:row.project_id,
          title:row.title,definition:row.text,confirmed_at:row.record.confirmed_at??''}) :
          {path:row.id,level:'personal_knowledge',title:row.title,definition:row.text,scope:'个人知识',versions:[]}
        visible.set(scoreMemoryId(row,page),page)
      }
      const accepted=adopted.filter(id=>visible.has(id))
      recordAcceptedMemoryUsage(service,scope,receipt,accepted,used.filter(id=>visible.has(id)),
        accepted.map(id=>visible.get(id)))
    }
    return receipt
  })
  return {scope,result}
}
