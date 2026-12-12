import { createHash } from 'node:crypto'
import { captureCandidate, compareCapture } from '../delivery/capture-comparison.mjs'
import { captureDelivery, listCaptureReceipts } from '../delivery/capture-receipts.mjs'
import { deliverySourceId } from '../storage/source-archive.mjs'
import { recordTeamEvent } from './team-provenance.mjs'
import { allowsTeamAccess } from './team-access.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const taskId = /^[a-zA-Z0-9_-]{1,120}$/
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

function evidence(scope, input) {
  const {kind,task_id,task_summary:summary,originals,items}=input
  if (!taskId.test(task_id) || !['formal','calculation'].includes(kind) || summary?.task_id!==task_id ||
      summary.kind!==kind || !Array.isArray(summary.evidence) || summary.evidence.length>200 ||
      !Array.isArray(originals) || !Array.isArray(items) || !Array.isArray(summary.deliverables) ||
      !summary.deliverables.length || !['self_checked','independent_reviewed'].includes(summary.review_status)) {
    throw new Error('交付摘要无效')
  }
  const prefix=(kind==='formal'?'analysis-runs':'calculations')+'/'+task_id+'/'
  const hashes=new Map(), names=new Set()
  for (const {ref,sha256} of summary.evidence) {
    if (typeof ref!=='string' || ref.length>800 || !ref.startsWith(prefix) ||
        ref.split('/').some(p=>!p || p==='.' || p==='..' || /[<>:"\\|?*\x00-\x1f]/.test(p)) ||
        names.has(ref.toLowerCase()) || !/^[a-f\d]{64}$/.test(sha256)) throw new Error('交付证据路径或摘要无效')
    names.add(ref.toLowerCase())
    hashes.set(ref,sha256)
  }
  const expected=new Set([summary.review_ref,...summary.deliverables])
  for (const item of items) {
    if (item.project_id!==scope.project_id || item.context_id!==scope.context_id || item.review_ref!==summary.review_ref ||
        item.review_status!==summary.review_status || !Array.isArray(item.evidence_refs)) throw new Error('候选与交付审核或范围不符')
    for (const ref of item.evidence_refs) expected.add(ref)
  }
  if (originals.length!==expected.size) throw new Error('提交的证据原件数量不符')
  const files=[], buffers=[]
  let total=0
  for (const {ref,base64} of originals) {
    if (!expected.delete(ref) || typeof base64!=='string' || base64.length>12*1024*1024) throw new Error('原件范围或大小无效')
    const bytes=Buffer.from(base64,'base64'), sha256=digest(bytes)
    total+=bytes.length
    if (total>8*1024*1024 || bytes.toString('base64')!==base64 || hashes.get(ref)!==sha256) throw new Error('原件摘要或大小不符')
    files.push({index:files.length,name:ref,size:bytes.length,sha256})
    buffers.push(bytes)
  }
  const read=name=>buffers[files.find(f=>f.name===name)?.index]?.toString('utf8')
  if (kind==='calculation') {
    const result=prefix+'result.md', review=prefix+'review.md'
    const statuses=[...read(result)?.matchAll(/^\s*-\s*状态\s*[：:]\s*([^\r\n]+)/gm)??[]]
    if (summary.deliverables.length!==1 || summary.deliverables[0]!==result || statuses.length!==1 ||
        !['已自检，未独立审核','独立复核通过'].includes(statuses[0][1].trim().replace(/[。.]+$/,''))) throw new Error('计算交付物的状态无效')
    if (summary.review_status==='self_checked') {
      if (summary.review_ref!==result || !statuses[0][1].includes('未独立审核')) throw new Error('计算自检依据无效')
    } else {
      const reviewText=read(review)??''
      const verdicts=[...reviewText.matchAll(/^-?\s*(?:审核结论|结论|审核决定)\s*[：:]\s*\x60?(PASS|FAIL|BLOCKED)\b/gm)]
      const fingerprints=[...reviewText.matchAll(/^-?\s*(?:结果|审核对象|被审)\s*SHA256\s*[：:]\s*\x60?([0-9a-f]{64})\b/gim)]
      if (summary.review_ref!==review || verdicts.at(-1)?.[1]!=='PASS' || fingerprints.length!==1 ||
          fingerprints[0][1].toLowerCase()!==hashes.get(result)) throw new Error('计算复核记录与交付原件不符')
    }
  } else {
    if (summary.review_ref!==prefix+'state.json' || summary.review_status!=='independent_reviewed') throw new Error('正式交付审核引用无效')
    const state=JSON.parse(read(summary.review_ref)), approval=state.report_review
    const ref=summary.deliverables[0]
    if (state.task_id!==task_id || state.status!=='completed' || approval?.status!=='passed' || !approval.reviewer ||
        summary.deliverables.length!==1 || approval.report!==ref || state.report?.[ref]!==hashes.get(ref) ||
        approval.fingerprints?.[ref]!==hashes.get(ref)) throw new Error('正式报告与归档审核状态不符')
  }
  return {files,buffers}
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
    const {enabled,project_enabled,binding_enabled,mode,receipt_version}=service.native.run('policy',scope,{},contexts)
    return {scope,result:{enabled,project_enabled,binding_enabled,mode,receipt_version}}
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
  const {files,buffers}=evidence(scope,input)
  const {task_id,kind}=input
  const archive={id:deliverySourceId(scope,task_id,kind),version:'v001',title:'交付原件 · '+task_id,scope,files}
  const result=service.database.transaction(()=>{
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
    return receipt
  })
  return {scope,result}
}
