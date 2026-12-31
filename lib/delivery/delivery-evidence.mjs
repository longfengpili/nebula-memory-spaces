import {validateDelivery} from './adoption-gate.mjs'
import { createHash } from 'node:crypto'
import { deliverySourceId } from '../storage/source-archive.mjs'
import { recordAcceptedMemoryUsage, scoreMemoryId } from '../recall/recall-scoring.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const taskId = /^[a-zA-Z0-9_-]{1,120}$/
export const deliveryRequestLimit = 12 * 1024 * 1024

export function verifiedAdoptedMemoryIds(text,workspace,includePartial=false) {
  const usage=/^##[ \t]+已发布知识的使用[ \t]*\r?\n([\s\S]*?)(?=^#{1,2}[ \t]|$(?![\s\S]))/m.exec(text)?.[1]
  const ids=new Set()
  for (const line of usage?.split(/\r?\n/) ?? []) {
    const cells=line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim())
    if(cells.length!==7) continue
    const decision=cells[5].replace(/[*\x60]/g,'').trim()
    if(decision!=='采用' && !(includePartial && decision==='部分采用')) continue
    const id=adoptedId(cells[0],workspace)
    if(id) ids.add(id)
    else if(includePartial) throw Error('正式采用的记忆标识无效')
  }
  return [...ids]
}

function adoptedId(source,workspace) {
  const url=/[?&]memory=([^&\s)]+)/.exec(source)
  if (url) {
    try { source=decodeURIComponent(url[1]) } catch { return }
  }
  const archive=/source-archive:[\w-]+:v\d+\b/.exec(source)
  if(archive) return archive[0]
  const identifier='[a-f\\d]{8}(?:-[a-f\\d]{4}){3}-[a-f\\d]{12}'
  const trimmed=source.replace(/^[\x60\s]+|[\x60\s]+$/g,'')
  const team=new RegExp('^\\[\\s*"([^"]+)"\\s*,\\s*"('+identifier+')"\\s*\\]$','i').exec(trimmed)
  if (team) {
    if (team[1]===workspace) return 'business:'+JSON.stringify([workspace,'native/'+team[2]])
    return
  }
  if (new RegExp('^'+identifier+'$','i').test(trimmed)) {
    return 'business:'+JSON.stringify(['personal','personal/'+trimmed])
  }
  const business=/business:\[\s*"([^"\n]+)",\s*"((?:native|personal)\/[\w-]+)"\s*\]/.exec(source)
  const named=/(?<![\w/\\])((?:native|personal)\/[\da-fA-F-]{36})(?![\w/])/.exec(source)
  const path=business?.[2] ?? named?.[1]
  if(!path) return
  const owner=path.startsWith('personal/')?'personal':workspace
  if(!business || business[1]===owner) return 'business:'+JSON.stringify([owner,path])
}

// Windows Run records use native separators. Keep the signed state and wire paths unchanged.
function matchesStateHash(index,ref,hash) {
  if (!index || typeof ref!=='string' || !hash) return false
  const keys=[ref,ref.replaceAll('/','\\')].filter(key=>Object.hasOwn(index,key))
  return keys.length===1 && index[keys[0]]===hash
}

export function verifyDeliveryEvidence(scope, input) {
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
  const usageRef=prefix+'artifacts/orchestrator/knowledge-usage.md'
  if (kind==='formal' && hashes.has(usageRef) && originals.some(item=>item.ref===usageRef)) expected.add(usageRef)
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
  let adopted=[],used=[],usage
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
        summary.deliverables.length!==1 || typeof ref!=='string' ||
        (approval.report!==ref && approval.report!==ref.replaceAll('/','\\')) ||
        !matchesStateHash(state.report,ref,hashes.get(ref)) ||
        !matchesStateHash(approval.fingerprints,ref,hashes.get(ref))) throw new Error('正式报告与归档审核状态不符')
    if (read(usageRef) && matchesStateHash(approval.fingerprints,usageRef,hashes.get(usageRef))) {
      usage=read(usageRef)
      adopted=verifiedAdoptedMemoryIds(usage,scope.workspace_id)
      used=verifiedAdoptedMemoryIds(usage,scope.workspace_id,true)
    }
  }
  return {files,buffers,adopted,used,usage}
}

export function receiveLocalDelivery(service, scope, input) {
  const verified=verifyDeliveryEvidence(scope,input)
  const {files,buffers,adopted,used}=verified
  const {task_id,kind}=input
  const archive={id:deliverySourceId(scope,task_id,kind),version:'v001',title:'交付原件 · '+task_id,scope,files}
  return service.database.transaction(()=>{
    validateDelivery(service,scope,input,verified,'owner',(id,file)=>{
      if(file && id===file.archive_id){
        const origin=service.sourceArchive.manifest(id).scope
        return origin?.workspace_id===scope.workspace_id && (!origin.project_id||origin.project_id===scope.project_id) &&
          (!origin.context_id||origin.context_id===scope.context_id) &&
          service.sourceArchive.entries().some(row=>row.id===id && service.sourceVisibility()(row))
      }
      const resolved=service.resolve(scope,{projectWide:true})
      return service.layered({layered:true,include_personal:true},resolved).pages.some(p=>!p.superseded_by && scoreMemoryId(scope,p)===id)
    })
    const result=service.workflow('capture',input)
    const existing=service.sourceArchive.deliveryDocument(scope,task_id,kind)
    if (!existing.archive_id) {
      service.sourceArchive.saveDatabase(archive,buffers)
    } else {
      // Previous receipts can already have a smaller, immutable archive.
      if (!existing.files.every(file=>files.some(submitted=>submitted.name===file.name && submitted.sha256===file.sha256))) {
        throw new Error('交付原件与已签发归档不一致')
      }
    }
    if (used.length) {
      const resolved=service.resolve(scope,{projectWide:true})
      const {pages}=service.layered({layered:true,include_personal:true},resolved)
      const visible=new Set(pages.filter(page=>!page.superseded_by).map(page=>scoreMemoryId(scope,page)))
      recordAcceptedMemoryUsage(service,scope,result,adopted.filter(id=>visible.has(id)),used.filter(id=>visible.has(id)),pages)
    }
    return result
  })
}
