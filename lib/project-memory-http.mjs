import {reportLocalInput} from './decisions/input-report.mjs'
import {inspectChange} from './decisions/receipt.mjs'
import {usageTrace} from './decisions/context.mjs'
import {verificationRequest,checkInitiator} from './wiki/verification-request.mjs'
import {recallWikiEvidence} from './recall/wiki-evidence.mjs'
import {validateTask} from './delivery/adoption-gate.mjs'
import {manualProof,manualTargets,sourceStatus,readProof,checkAdoption} from './wiki/verification-ledger.mjs'
import {directoryInventory as verificationInventory} from './wiki/project-directory.mjs'
import {wikiNavigation,withWikiIndex,withVerificationAdvice} from './wiki/navigation.mjs'
import { listProfiles, createProfile, updateProfile, profileRevisions } from './profiles/managed-profiles.mjs'
import { convertProfile } from './profiles/profile-conversion.mjs'
import fs from 'node:fs'
import {prioritizeGap} from './wiki/wiki-inspection-priority.mjs'
import { adminMemoryHistory,adminRevision,adminDecision,reviewOwner,workspaceApiDecision } from './team/team-admin-history.mjs'
import { reviewEvents } from './team/team-provenance.mjs'
import { readReviewResource, reviewQueue, reviewDetail, reviewSource, reviewDecision } from './reviews/review-resources.mjs'
import { defaultMcpDirectory, legacyMcpHasData, mcpMemoryDirectory, isPersonalProfileDirectory, memoryRootFingerprint } from './storage-paths.mjs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { readCaptureReceipt } from './delivery/capture-receipts.mjs'
import { setMemoryWeight, weightFor } from './recall/recall-scoring.mjs'
import { readRecallSettings, saveRecallSettings, scopedGraphWeights } from './recall/recall-settings.mjs'
import { projectRecallIntent } from './recall/project-recall.mjs'
import { directoryInspectionState, inspectDirectory, reviewDirectoryFinding } from './wiki/directory-inspection.mjs'
import { randomUUID } from 'node:crypto'
import { compactRecall } from './recall/compact-recall.mjs'
import { pilotRecall, wikiEvidenceEligible, wikiSkipReason, explicitlyRequestsEvidence } from './recall/wiki-evidence.mjs'
import { overviewWikiEvidence } from './recall/overview-wiki-evidence.mjs'
import { ProjectMemory } from './project-memory.mjs'
import { deliveryRequestLimit, receiveLocalDelivery } from './delivery/delivery-evidence.mjs'
import { MemoryBackup } from './backup/memory-backup.mjs'
import { MemoryRestore } from './backup/memory-restore.mjs'
import { deliveryDetail } from './delivery/task-delivery.mjs'
import { homepageSummary } from './presentation/homepage-summary.mjs'
import { ordinaryNodePrefix } from './presentation/ordinary-diagram.mjs'
import { fallbackRecallQueries, historySignals, historyContext, wikiContribution, ordinarySearchSnapshot } from './recall/search-history.mjs'
import { globalRecall } from './recall/global-recall.mjs'
import { NebulaMemory } from '../memory/index.mjs'
import { includeSiteNavigation } from '../web/shared/site-navigation.mjs'
import { listMemoryMergeSources, queueMemoryMerge, memoryRevisionDraft, submitMemoryRevision } from './reviews/manual-memory-revisions.mjs'
import { memoryRevisionInfo, readMemoryHistory } from './reviews/memory-revision-history.mjs'
import { runInstanceInspection } from './inspection/instance-inspection.mjs'
import { captureCandidate, compareCapture } from './delivery/capture-comparison.mjs'
import { ModelFailure } from './inspection/inspection-model-provider.mjs'
import { configureDirectory, directoryEnabled, directoryLibrary, directoryPreview, directorySettings, directoryState, migrateContextDirectories, parseDirectoryScope, projectDirectoryDraft, refreshDirectory } from './wiki/project-directory.mjs'
import { aiFeatures } from './inspection/ai-policy.mjs'
import { InspectionModel } from './inspection/inspection-model.mjs'
import { scheduleInspectionSources } from './inspection/inspection-schedule.mjs'
import { enhancementOverview,decideEnhancement } from './recall/description-queue.mjs'
import { suggestDescription } from './recall/descriptor-inspection.mjs'
import { catalogKey } from './recall/universal-ranking.mjs'
import { contextualize, originalQuestion, queryOptions } from './recall/query-context.mjs'
import { applyPathArguments, memoryApiBrowserScript, resolveMemoryRoute, selectMemorySearch } from './memory-http-routes.mjs'

const overview = new URL('../web/overview/memory-overview.html', import.meta.url)
const businessPanel = new URL('../web/overview/project-memory.html', import.meta.url)
const detailMarkup = new URL('../web/shared/memory-detail.html', import.meta.url)
const detailStyle = new URL('../web/shared/memory-detail.css', import.meta.url)
const detailScript = new URL('../web/shared/memory-detail.js', import.meta.url)
const revisionScript = new URL('../web/shared/memory-revision-view.js', import.meta.url)
const comparisonScript = new URL('../web/shared/memory-comparison.js', import.meta.url)
const treeStyle=new URL('../web/shared/wiki-tree.css',import.meta.url)
const uiScripts = new Map([
  ['katex.min.js', new URL('../web/vendor/katex/katex.min.js', import.meta.url)],
  ['markdown.js', new URL('../web/shared/memory-markdown.js', import.meta.url)],
  ['galaxy.js', new URL('../web/shared/memory-galaxy.js', import.meta.url)],
  ['engine-status.js', new URL('../web/shared/engine-status.js', import.meta.url)],
  ['memory-detail.js', detailScript],
  ['ai-feature.js', new URL('../web/shared/ai-feature.js',import.meta.url)],
  ['ai-settings.js', new URL('../web/settings/ai-settings.js',import.meta.url)],
  ['memory-comparison.js', comparisonScript],
  ['memory-revision-view.js', revisionScript],
  ['memory-reviews.js', new URL('../web/reviews/memory-reviews.js', import.meta.url)],
  ['wiki-relationship-tree.js', new URL('../web/settings/wiki-relationship-tree.js', import.meta.url)],
  ['profile-management.js', new URL('../web/profiles/profile-management.js', import.meta.url)],
  ['applicable-profiles.js', new URL('../web/shared/applicable-profiles.js', import.meta.url)],
  ['recall-details.js', new URL('../web/shared/recall-details.js', import.meta.url)],
  ['search-history.js', new URL('../web/shared/search-history.js', import.meta.url)]
])

export function includeMemoryDetail(html, {inline = false} = {}) {
  return html.replace('/* MEMORY_DETAIL_STYLE */', () => fs.readFileSync(detailStyle, 'utf8'))
    .replace('<!-- MEMORY_DETAIL -->', () => {
      const detail = fs.readFileSync(detailMarkup,'utf8')
      return inline ? detail.replace('<dialog class="memory-dialog"','<dialog data-inline class="memory-dialog"') : detail
    })
}

export function memoryDetailMtime() {
  return Math.max(...[detailMarkup, detailStyle, detailScript, comparisonScript, revisionScript].map(file => fs.statSync(file).mtimeMs))
}
const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.bmp', 'image/bmp'], ['.avif', 'image/avif']
])
const pages = new Map([
  ['/projects', overview],
  ['/memories', overview],
  ['/memory-reviews', new URL('../web/reviews/memory-reviews.html', import.meta.url)],
  ['/memory-profiles', new URL('../web/profiles/profile-management.html', import.meta.url)],
  ['/memory-settings', new URL('../web/settings/memory-settings.html', import.meta.url)]
])
let service = new ProjectMemory()

export function sqliteProfileFragments(query, limit) {
  if (!service.database) return null
  return service.database.transaction(()=>{
    const { batches } = service.personalProfileRecall(query,limit)
    return batches.flatMap(batch=>batch.hits).flatMap(item=>{
      const entry = service.database.memory(item.id)
      return entry ? [{ id:item.id,text:entry.body,arm:'lexical',kind:'profile',layer:'fragment',
        score:item.score,why:item.reason,importance:entry.importance,...memoryRevisionInfo(service.database,item.id) }] : []
    })
  },{readOnly:true})
}

export function activateSqliteProjectMemory() {
  if (!service.database) service = new ProjectMemory()
  if (service.database && !service.backup) service.backup = new MemoryBackup(service.root,service.database.db)
  if (service.database && !service.restore) service.restore = new MemoryRestore(service.root,service.database.db,{backup:service.backup})
  if (service.database && !service.inspectionModel) {
    migrateContextDirectories(service)
    const maintenance = service.database.relationMaintenance
    service.inspectionModel = new InspectionModel({
      dataRoot:service.root,
      claim:({capabilities,since,scopes})=>{
        const at = Date.now()
        if (!maintenance.automation().enabled || !maintenance.aiJobs.policy()?.enabled) return null
        scheduleInspectionSources(service,capabilities,since,at)
        return maintenance.claimAiInstance(at,service.profileRecommendations,capabilities,since,scopes)
      },
      finish:input=>maintenance.finishAiInstance(input,Date.now(),service.profileRecommendations)
    })
  }
  return service
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const inspectorOperations = new Map([
  ['relation-inspector-status','status'], ['relation-inspector-claim','claim'], ['relation-inspector-finish','finish']
])
const relationOperations = new Map([
  ['relation-pair','advicePair'], ['relation-advice','submitAdvice'], ['relation-ai-status','aiStatus'],
  ['relation-ai-claim','claimAi'], ['relation-ai-finish','finishAi']
])
const operations = new Set(['policy', 'candidates', 'history', 'authorize', 'revoke',
  'capture', 'propose', 'review', 'promote', 'link',
  ...relationOperations.keys()])
const workspaceDecisions = new Map([['review-workspace-candidate', 'review'], ['publish-workspace-candidate', 'promote']])
import {manageSmartReviews} from './reviews/smart-review.mjs'
import {overview as smartOverview} from './reviews/smart-ledger.mjs'
const settingsReads = new Set(['settings-smart-review', 'settings-backup', 'backup-restore-status', 'settings-projects', 'settings-behavior', 'settings-recall', 'bindings', 'settings-auto-memory',
  'settings-relation-maintenance', 'settings-relation-ai', 'inspection-findings'])
const settingsWrites = new Set(['settings-smart-review', 'settings-backup', 'backup-restore-snapshots', 'backup-restore-download', 'backup-restore-cancel', 'backup-restore-apply', 'backup-inspect', 'backup-initialize', 'backup-run', 'settings-workspace', 'settings-project', 'update-workspace',
  'update-project', 'settings-auto-memory', 'settings-behavior', 'settings-recall', 'settings-unbind',
  'settings-relation-maintenance', 'settings-relation-ai'])

function patchSettings(input,current,save) {
  const update = ()=>{
    const values = current()
    if (!Object.keys(input).length || Object.keys(input).some(key=>!Object.hasOwn(values,key))) {
      throw new Error('请提供可修改的设置字段')
    }
    return save({...values,...input})
  }
  return service.database ? service.database.transaction(update) : update()
}

async function settings(operation, input, mutation, port, scheduleRestore) {
  const management = service.management
  if (operation.startsWith('backup-restore-')) {
    const restore=service.restore
    if (!restore) throw new Error('记忆库恢复需要 SQLite')
    if (operation==='backup-restore-status') return {...restore.status(),can_apply:Boolean(scheduleRestore)}
    if (operation==='backup-restore-snapshots') return restore.snapshots()
    if (operation==='backup-restore-download') return restore.download(input)
    if (operation==='backup-restore-cancel') return restore.cancel(input)
    if (operation==='backup-restore-apply') return restore.prepareApply(input,port,scheduleRestore)
    throw new Error('不支持的恢复操作')
  }
  if (operation === 'settings-backup' || operation.startsWith('backup-')) {
    if (mutation && service.restore?.applying) throw new Error('记忆库正在切换，请稍候')
    const backup = service.backup
    if (!backup) throw new Error('记忆库备份需要 SQLite')
    if (operation === 'settings-backup') return mutation ? backup.configure(input) : backup.status()
    if (operation === 'backup-inspect') return backup.inspect(input.directory)
    if (operation === 'backup-initialize') return backup.initialize(input)
    if (operation!=='backup-run' || input.action === 'auto') throw new Error('请选择手动备份操作')
    backup.start(input.action).catch(error=>console.error('记忆库备份状态写入失败：'+error.name))
    return backup.status()
  }
  if (operation === 'settings-workspace') return management.createWorkspace(input)
  if (operation === 'update-workspace') return management.renameWorkspace(input)
  if (operation === 'update-project') {
    const result = management.updateProject(input)
    if (input.context_id) return {scope:{workspace_id:input.workspace_id,project_id:input.project_id,context_id:input.context_id},result}
    return result
  }
  if (operation === 'settings-projects') return management.projects(input.workspace_id)
  if (operation === 'settings-project') return management.createProject(input)
  if (operation === 'settings-auto-memory') return mutation ? management.setAutomatic(input) : management.automatic(input)
  if (operation === 'settings-recall') {
    if(!mutation && input.description_view){
      if(!service.descriptors)throw new Error('知识描述需要 SQLite')
      if(input.description_view==='detail')return service.descriptors.inspect(input.descriptor_id,true)
      if(input.description_view==='enhancements')return enhancementOverview(service)
      if(input.description_view==='summary')return {...service.descriptors.progress(),...service.database.db.prepare(
        "SELECT count(*) FILTER(WHERE origin='ai') enhanced,count(*) FILTER(WHERE json_extract(state,'$.held')<>'{}') held FROM memory_descriptors LEFT JOIN descriptor_layers USING(revision) WHERE active=1").get(),enabled:!!readRecallSettings(service).universal}
      if(input.description_view==='list')return {...service.descriptors.list(input),vocabulary:service.descriptors.vocabulary()}
      throw new Error('知识描述视图无效')
    }
    const defaults={universal:false,understand:true,inherit:true,rerank:true}
    const extended=mutation?Object.keys(defaults).some(k=>Object.hasOwn(input,k)):input.extended==='true'
    const current=()=>({...(extended?defaults:{}),...readRecallSettings(service)})
    if(mutation && input.vocabulary && Object.keys(input).length===1){
      if(!service.descriptors)throw new Error('知识分类需要 SQLite')
      return {vocabulary:service.descriptors.term(input.vocabulary)}
    }
    if(mutation)return patchSettings(input,current,values=>saveRecallSettings(service,values))
    return {...current(),graph_weights:scopedGraphWeights,...(extended?{vocabulary:service.descriptors?.vocabulary()??[]}:{})}
  }
  if (operation === 'settings-behavior') return mutation ? patchSettings(input,()=>management.behavior(),values=>management.setBehavior(values)) : management.behavior()
  if (['settings-relation-maintenance','settings-relation-ai','inspection-findings'].includes(operation)) {
    const maintenance = service.database?.relationMaintenance
    if (!maintenance) throw new Error('关系维护需要 SQLite v2')
    if (operation === 'settings-relation-ai') return mutation ? maintenance.configureAi(input) : maintenance.aiSettings()
    if (operation === 'inspection-findings') return { items:maintenance.queue(input) }
    return { ...(mutation ? maintenance.configure(input) : maintenance.settings(input)),ai:maintenance.aiSettings() }
  }
  if (operation === 'bindings') return { items: management.bindingList(input) }
  if (operation === 'settings-unbind') return service.projectBindings.revoke(input)
  throw new Error('未知记忆管理入口')
}

async function body(req, limit = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('请求内容过大')
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('请求须为 JSON 对象')
  delete data.work_directory
  return data
}

export async function handleProjectMemory(req, res, url, diagramConfig, recallOrdinary, rerunPanelRecall, scheduleRestore, legacyProfileWrite, teamAdmin = false) {
  const panel = pages.get(url.pathname)
  const asset = url.pathname.startsWith('/assets/') ? url.pathname.slice('/assets/'.length) : ''
  const script = asset === 'memory-api.js' || uiScripts.has(asset)
  if (!panel && !script && !url.pathname.startsWith('/api/')) return false
  let route
  try { route = panel || script ? null : resolveMemoryRoute(url.pathname, req.method) }
  catch { json(res, 400, { error:'接口路径编码无效' }); return true }
  if (!panel && !script && !route) return false
  const isPanel = Boolean(panel)
  const host = req.headers.host ?? ''
  const origin = req.headers.origin
  const panelOrigin = teamAdmin ? Boolean(origin) : origin==='http://'+host
  const peer = req.socket.remoteAddress ?? ''
  if (!teamAdmin && (!/^(?:(?:::ffff:)?127\.|::1$)/i.test(peer) ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
      (!isPanel && ((origin && origin !== 'http://' + host) || req.headers['sec-fetch-site'] === 'cross-site')))) {
    json(res, 403, { error: '项目记忆仅接受同源本地请求' })
    return true
  }
  const mcpRoot = req.headers['x-nebula-memory-root']
  if (mcpRoot && mcpRoot !== memoryRootFingerprint(service.root)) {
    json(res, 403, { error:'MCP 与本机星云连接的记忆目录不一致，请核对端口与 NEBULA_SPACES_DIR' })
    return true
  }
  if (route?.methodMismatch) {
    json(res, 405, { error:'请求方法不适用于此入口' })
    return true
  }
  let operation = route?.operation ?? asset
  const settingsRequest = settingsReads.has(operation) || settingsWrites.has(operation)
  const inspector = inspectorOperations.get(operation)
  const inspectorSettings = ['inspection-authorization','issue-inspection-authorization','revoke-inspection-authorization'].includes(operation)
  // resolveMemoryRoute already matched the exact registered method.
  // Pages and assets are outside that contract and are read-only.
  if (!route && req.method !== 'GET') {
    json(res, 405, { error: '请求方法不适用于此入口' })
    return true
  }
  const mutation = Boolean(route) && req.method !== 'GET'
  const pathOnly = ['backup-restore-cancel','search-history-remove','search-history-gap','search-history-rerun','settings-unbind','revoke','issue-inspection-authorization','revoke-inspection-authorization'].includes(operation) &&
    !req.headers['transfer-encoding'] && Number(req.headers['content-length'] ?? 0) === 0
  if (mutation && !pathOnly && req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    json(res, 415, { error: '写入须使用 application/json' })
    return true
  }
  if (isPanel) {
    if (url.pathname === '/projects') {
      res.writeHead(302, { location: '/memories#search-form', 'cache-control': 'no-store' })
      res.end()
      return true
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'" + (url.pathname === '/memory-settings' ? "; frame-src 'self'" : '') })
    const html = includeSiteNavigation(fs.readFileSync(panel,'utf8'),url.pathname)
      .replace('/* WIKI_TREE_STYLE */',()=>fs.readFileSync(treeStyle,'utf8'))
      .replace('<!-- MODE_DIALOG_SUPPORT -->', '<meta name="mode-dialog" content="enabled">')
      .replace('<!-- TEAM_ACCESS_ENTRY -->', teamAdmin ? '<a class="memory-entry" href="/team-access">接入授权</a>' : '')
    res.end(panel === overview
      ? includeMemoryDetail(html).replace('<!-- BUSINESS_MEMORY -->', () => fs.readFileSync(businessPanel, 'utf8'))
      : url.pathname === '/memory-profiles' ? includeMemoryDetail(html,{inline:true})
      : ['/memory-reviews', '/memory-settings'].includes(url.pathname) ? includeMemoryDetail(html) : html)
    return true
  }
  let args = Object.fromEntries(url.searchParams)
  // 接口只接收已登记的逻辑 ID，避免把文件系统路径带进浏览器请求。
  delete args.work_directory
  delete args.rebuild
  let client = ['web', 'data-agent', 'mcp'].includes(args.client_source) ? args.client_source : 'api'
  const pathArgs = route?.pathArgs ?? {}
  const inputBody = async limit => applyPathArguments(pathOnly ? {} : await body(req, limit), pathArgs)
  try {
    function track(reference,action,count=1) {
      if (reference) try { service.searchHistory.recordNavigation(reference,action,count) }
      catch { console.warn('目录访问记录未保存') }
    }
    args = applyPathArguments(args, pathArgs)
    if (url.pathname === '/api/memories/search') {
      ({ operation, args } = selectMemorySearch(args))
      if (args.response_mode!==undefined && !['full','compact'].includes(args.response_mode) ||
          args.evidence_mode!==undefined && !['off','verify','auto'].includes(args.evidence_mode)) throw new Error('检索返回或核对模式无效')
      if (args.purpose==='capture-check') {
        if (operation!=='search') throw new Error('入库比对须使用已绑定的目录范围')
        const checked=service.captureCheck(args)
        json(res,200,{...checked,ai_capture:Boolean(service.inspectionModel?.settings().capture_comparison)})
        return true
      }
    }
    if (args.updated_after && !Number.isFinite(Date.parse(args.updated_after))) throw new Error('更新时间无效')
    if (operation === 'create-profile' || operation === 'update-profile') {
      const input=await inputBody()
      json(res,200,operation==='create-profile' ? await createProfile(service,input,legacyProfileWrite) : updateProfile(service,input))
      return true
    }
    if (operation === 'convert-profile') {
      if (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin') {
        json(res,403,{error:'请在星域画像管理页面发起转换'})
        return true
      }
      json(res,200,convertProfile(service,await inputBody(4096)))
      return true
    }
    if (operation === 'profile-revisions') {
      const read=()=>{
        const data=profileRevisions(service,args.profile_id)
        if(service.database && args.check_revision && !args.profile_id.startsWith('ref.'))
          data.change_receipt=inspectChange(service.database.db,'profile',args.profile_id,args.check_revision)
        return data
      }
      json(res,200,service.database ? service.database.transaction(read,{readOnly:true}) : read())
      return true
    }
    if (operation==='wiki-index' || operation==='wiki-topic') {
      const page=wikiNavigation(service,{...args,web_view:req.headers['sec-fetch-site']==='same-origin' && !req.ownerClient})
      if (!page.unavailable) track(args.navigation_ref,operation==='wiki-topic'?'topic':page.wiki?'tree':'index',
        page.sources?.length ?? page.wiki?.length ?? page.topics?.length ?? 0)
      json(res,200,page)
      return true
    }
    if (operation==='manual-proof'||operation==='manual-targets') {
      if(req.ownerClient || (mutation && !panelOrigin) || req.headers['sec-fetch-site']!=='same-origin'){
        json(res,403,{error:'仅管理员可以人工核验'});return true
      }
      json(res,200,mutation ? manualProof(service,await inputBody(32768),reviewOwner(teamAdmin)):
        {items:manualTargets(service,args.requirement_id)})
      return true
    }
    if(operation==='report-input'){
      if(!req.ownerClient && !(panelOrigin && req.headers['sec-fetch-site']==='same-origin')){
        json(res,403,{error:'需要本人连接'});return true
      }
      json(res,200,reportLocalInput(service.searchHistory,await inputBody(8192)))
      return true
    }
    if (operation==='verification-receipt' || operation==='validate-adoption') {
      if (!req.ownerClient && !((!mutation || panelOrigin) && req.headers['sec-fetch-site']==='same-origin')) {
        json(res,403,{error:'需要本人连接'});return true
      }
      const value=operation==='verification-receipt'?null:await inputBody(262144)
      json(res,200,!value?readProof(service,args):value.used ? validateTask(service,value,'owner',value) :
        {items:checkAdoption(service,value)})
      return true
    }
    if (operation==='wiki-verify') {
      if (!req.ownerClient && !(panelOrigin && req.headers['sec-fetch-site']==='same-origin')) {
        json(res,403,{error:'请通过已认证的本机连接或同源网页核验'})
        return true
      }
      const input=await inputBody(32768)
      if (input.layer && input.layer!==(input.project_id?'project':input.workspace_id?'workspace':'personal')) throw Error('核验范围不一致')
      if (!input.query?.trim() || input.query.length>2000 || (input.project_id && !input.workspace_id) || (!input.workspace_id && input.layer!=='personal') || (input.context_id && !input.project_id))
        throw Error('请指定项目和问题')
      checkInitiator(input,req.ownerClient,directorySettings(service).navigation)
      const request=verificationRequest(input)
      const selection={...input,...request,layer:input.project_id?'project':input.workspace_id?'workspace':'personal',layered:'true',include_personal:String(input.include_personal===true)}
      if (!wikiEvidenceEligible(service,selection,selection)) throw Error('该范围未启用核验')
      if (!input.project_id) {
        const scope={layer:selection.layer,workspace_id:input.workspace_id}
        if (input.known_at || input.as_of || input.version) throw Error('请先按历史版本查原文')
        const result=await recallWikiEvidence(service,selection,{scope,hits:[]},{
          identity:req.ownerClient,visiblePages:()=>verificationInventory(service,scope)
            .filter(p=>!p.archive).map(p=>({path:p.id})),readSource:p=>({text:p.body})
        })
        json(res,200,withVerificationAdvice(service,{...selection,evidence_mode:'verify'},{evidence:result.evidence}))
      } else if (input.context_id) {
        if (!req.ownerClient) throw Error('目录核验需要本机连接')
        const run={navigation:true,agentVerification:input.initiator==='agent'}
        const result=await pilotRecall(service,{...selection,evidence_mode:'verify',[historyContext]:run},
          req.ownerClient,req.ownerClient,true)
        const row=run.record
        if(row?.id && row.replay?.run) result.navigation_ref=row.id+'.'+row.replay.run
        json(res,200,result)
      } else {
        const result=service.overviewSearch(selection,'web',randomUUID())
        const checked=await overviewWikiEvidence(service,graphConfig,{...result.evidence_request,trigger:'manual',...request,initiator:input.initiator,identity:req.ownerClient,task_id:input.task_id})
        const {verification}=withVerificationAdvice(service,{...selection,evidence_mode:'verify'},{...result,...checked})
        json(res,200,{...checked,verification})
      }
      return true
    }
    if (operation==='directory-library') {
      if (!service.database) throw new Error('AI Wiki 需要 SQLite 记忆库')
      json(res,200,directoryLibrary(service,args))
      return true
    }
    if (operation==='directory-settings' || operation==='directory-content' || operation==='directory-inspection') {
      if (mutation && (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin')) {
        json(res,403,{error:'请在星域设置页修改目录'})
        return true
      }
      if (!service.database) throw new Error('AI Wiki 需要 SQLite 记忆库')
      if (operation==='directory-settings') {
        json(res,200,mutation ? configureDirectory(service,await inputBody(32768)) : directorySettings(service))
      } else {
        const input=mutation ? await inputBody(8192) : args
        const scope=parseDirectoryScope(input)
        if (operation==='directory-inspection') {
          if (mutation && input.review_id) reviewDirectoryFinding(service,scope,input)
          else if (mutation) await inspectDirectory(service,scope,Date.now(),{manual:true})
          json(res,200,directoryInspectionState(service,scope))
        } else {
          if (mutation) {
            if (input.hierarchy!==undefined && typeof input.hierarchy!=='boolean') throw new Error('目录生成选项无效')
            const {batch_id}=input
            if (batch_id!==undefined && (typeof batch_id!=='string' ||
                !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(batch_id))) throw new Error('目录批次标识无效')
            await refreshDirectory(service,scope,{hierarchy:input.hierarchy ?? true,batch_id})
          }
          json(res,200,directoryPreview(directoryState(service,scope)))
        }
      }
      return true
    }
    if (operation==='project-directory-draft') {
      if (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin') {
        json(res,403,{error:'请在星域面板生成目录草稿'})
        return true
      }
      const {workspace_id,project_id,context_id}=pathArgs
      json(res,200,await projectDirectoryDraft(activateSqliteProjectMemory(),{workspace_id,project_id,context_id}))
      return true
    }
    if (operation.startsWith('inspection-model-') || operation==='create-inspection-model-run') {
      const model = activateSqliteProjectMemory().inspectionModel
      if (!model) throw new Error('模型巡检需要 SQLite 记忆库')
      if (mutation && (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin')) {
        json(res,403,{error:'请在星域设置页操作内置巡检模型'})
        return true
      }
      const input = mutation ? await inputBody(32768) : {}
      const retry = operation==='create-inspection-model-run' && Object.keys(input).length===1 && typeof input.retry_job_id==='string'
      if (operation!=='inspection-model-settings' && Object.keys(input).length && !retry) throw new Error('巡检操作参数无效')
      let result
      if(operation==='inspection-model-settings'&&!mutation&&args.features==='true'){
        const config=model.settings(),maintenance=service.database.relationMaintenance
        const scope=args.layer==='personal'||args.workspace_id?parseDirectoryScope(args):null
        const wiki=directorySettings(service)
        const automatic=Boolean(maintenance.automation().enabled&&maintenance.aiJobs.policy()?.enabled)
        result={features:aiFeatures(config,model.status(),{scope,wiki,automatic,universal:readRecallSettings(service).universal,
          enabledHere:scope?directoryEnabled(service,scope):wiki.scopes.length>0}),policy:config.policy,model_configured:config.model_configured}
      } else if (operation==='inspection-model-settings') result = mutation ? model.configure(input) : model.settings()
      else if (operation==='inspection-model-probe') result = await model.probe()
      else if (operation==='inspection-model-runs') {
        const maintenance=service.database.relationMaintenance
        const pending=maintenance.log.withConnection(db=>db.prepare(
          "SELECT json_extract(payload,'$.task') task,count(*) n FROM relation_ai_jobs WHERE dataset=? AND status='pending' GROUP BY task"
        ).all(maintenance.log.dataset),{readOnly:true}) ?? []
        const status=model.status(args.source)
        const failed=new Set(maintenance.log.withConnection(db=>db.prepare(
          "SELECT id FROM relation_ai_jobs WHERE dataset=? AND status='failed' AND id IN (SELECT value FROM json_each(?))"
        ).all(maintenance.log.dataset,JSON.stringify(status.recent.map(row=>row.job_id))).map(row=>row.id),{readOnly:true}) ?? [])
        const latest=new Set()
        const recent=status.recent.map(row=>{
          const retryable=!latest.has(row.job_id) && row.status==='failed' && failed.has(row.job_id)
          latest.add(row.job_id)
          return {...row,retryable}
        })
        result = {...status,recent,pending_by_task:Object.fromEntries(pending.map(row=>[row.task,row.n]))}
      } else if (retry) result=service.database.relationMaintenance.retryFailedInspectionJob(input.retry_job_id)
      else result = await model.run({manual:true})
      json(res,200,result)
      return true
    }
    if (inspectorSettings || inspector) {
      const maintenance = service.database?.relationMaintenance
      if (!maintenance) throw new Error('关系巡检需要 SQLite v2')
      const instance_id = memoryRootFingerprint(service.root)
      if (inspectorSettings) {
        const port = req.socket.localPort
        if (!mutation) {
          json(res,200,{instance_id,port,authorized:Boolean(maintenance.aiJobs.inspectorHash())})
          return true
        }
        if (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin') {
          json(res,403,{error:'请在星域记忆维护页面操作巡检授权'})
          return true
        }
        if (Object.keys(await inputBody(1024)).length) throw new Error('授权操作不接受参数')
        const token = maintenance.aiJobs.setInspectorAuthorization(operation==='issue-inspection-authorization')
        json(res,200,{instance_id,port,authorized:Boolean(token),
          ...(token ? {authorization:{schema_version:1,instance_id,port,token}} : {})})
        return true
      }
      const input = mutation ? await inputBody(16384) : {}
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
      if (req.headers['x-nebula-inspector-instance']!==instance_id || !maintenance.aiJobs.inspectorAuthorized(token)) {
        json(res,403,{error:'巡检 Agent 授权无效，请核对目标实例和授权文件'})
        return true
      }
      json(res,200,{instance_id,result:runInstanceInspection(service,maintenance,inspector,input)})
      return true
    }
    if (settingsRequest) {
      if(operation==='settings-smart-review'){
        if(req.ownerClient||req.headers['sec-fetch-site']!=='same-origin'||mutation&&!panelOrigin){
          json(res,403,{error:'请在管理员设置页管理智能审核'})
          return true
        }
        const before=Number(args.before??Number.MAX_SAFE_INTEGER)
        if(!Number.isSafeInteger(before)||before<0)throw Error('记录分页无效')
        json(res,200,mutation?manageSmartReviews(service,await inputBody(2048),reviewOwner(teamAdmin)):smartOverview(service,before))
        return true
      }
      if (operation==='settings-recall' && !mutation && args.description_view && req.headers['sec-fetch-site']!=='same-origin') {
        json(res,403,{error:'请在星域设置页查看知识描述'})
        return true
      }
      const backupOperation = operation === 'settings-backup' || operation.startsWith('backup-')
      if (backupOperation && mutation && (!panelOrigin || req.headers['sec-fetch-site'] !== 'same-origin')) {
        json(res,403,{error:'请在星域设置页管理记忆库备份'})
        return true
      }
      const input = mutation ? await inputBody(backupOperation ? 16384 : undefined) : args
      if(operation==='settings-recall'&&mutation&&input.description_edit){
        if(!panelOrigin||req.headers['sec-fetch-site']!=='same-origin')json(res,403,{error:'请在星域管理页面维护描述'})
        else json(res,200,service.descriptors.edit(input.description_edit))
        return true
      }
      if(operation==='settings-recall'&&mutation&&input.description_decision){
        if(!panelOrigin||req.headers['sec-fetch-site']!=='same-origin')json(res,403,{error:'请在星域管理页面审核'})
        else json(res,200,decideEnhancement(activateSqliteProjectMemory(),input.description_decision,reviewOwner(teamAdmin)))
        return true
      }
      json(res, 200, await settings(operation, input, mutation, req.socket.localPort,scheduleRestore))
      return true
    }
    if (operation === 'capture-receipt') {
      const {workspace_id,project_id,context_id} = args
      const result = readCaptureReceipt(service,args)
      if (!result) json(res,404,{error:'此任务尚无星域签发的交付回执'})
      else json(res,200,{scope:{workspace_id,project_id,context_id},result})
      return true
    }
    if (operations.has(operation)) {
      const input = mutation ? await inputBody(operation === 'capture' ? deliveryRequestLimit : undefined) : args
      const scope = { workspace_id: input.workspace_id, project_id: input.project_id, context_id: input.context_id }
      const relationOperation = relationOperations.get(operation)
      if (operation === 'capture' || relationOperation) {
        const workspace = service.workspace(scope.workspace_id)
        if (workspace.storage !== 'native') throw new Error('请连接使用星云原生存储的工作空间')
        const binding = service.bindings(scope.workspace_id).find(item =>
          item.project_id === scope.project_id && item.context_id === scope.context_id)
        if (!binding) throw new Error('工作空间内未登记此项目上下文')
        service.verifyBinding(workspace, binding)
        if (relationOperation) {
          const maintenance = service.database?.relationMaintenance
          if (!maintenance) throw new Error('关系维护需要 SQLite v2')
          const value = maintenance[relationOperation](input)
          const result = operation === 'relation-ai-claim' ? { job:value } : value
          json(res, 200, { scope,result })
          return true
        }
        if (req.ownerClient !== 'data-agent' || !service.database || input.receipt_version !== 1) {
          throw new Error('本机交付须经 data-agent 本人连接提交版本化原件')
        }
        json(res,200,{scope,result:receiveLocalDelivery(service,scope,input)})
        return true
      }
      const run=()=>service.workflow(operation,input)
      json(res,200,{scope,result:operation==='review' ? workspaceApiDecision(service,input,run,reviewOwner(teamAdmin)) : run()})
      return true
    }
    if (script) {
      res.writeHead(200, { 'content-type':'text/javascript; charset=utf-8', 'x-content-type-options':'nosniff',
        'cache-control':'no-cache' })
      res.end(operation === 'memory-api.js' ? memoryApiBrowserScript() : fs.readFileSync(uiScripts.get(operation)))
      return true
    }
    if (operation === 'archive-file' || operation === 'legacy-archive-file') {
      let archiveId = args.archive_id ?? args.id
      if (args.archive_id && args.id && args.archive_id!==args.id) throw new Error('归档编号不一致')
      if (args.candidate_id) {
        archiveId = service.workspaceCandidateArchive({ workspace_id:args.workspace_id, id:args.candidate_id }).archive_id
      } else if (args.review_id) archiveId = service.memoryReviewArchive({workspace_id:args.workspace_id,id:args.review_id}).archive_id
      else service.assertArchiveVisible(archiveId)
      if (args.archive_id && args.archive_id!==archiveId) throw new Error('此审核记录不属于请求的归档')
      if (!archiveId) throw new Error('此条审核记录没有归档原件')
      const file = service.sourceArchive.file(archiveId, args.file)
      const filename = encodeURIComponent(file.name.split('/').at(-1)).replace(/'/g, '%27')
      const imageType = args.inline === 'image' ? imageTypes.get(path.extname(file.name).toLowerCase()) : undefined
      if (args.inline === 'image' && !imageType) throw new Error('该文件不支持在线图片预览')
      res.writeHead(200, {
        'content-type':imageType ?? 'application/octet-stream', 'content-length':file.size,
        'content-disposition':(imageType ? 'inline' : 'attachment') + "; filename*=UTF-8''" + filename,
        'x-content-type-options':'nosniff', 'cache-control':'no-store'
      })
      await pipeline(fs.createReadStream(file.path), res)
      return true
    }
    if (operation === 'workspace-candidates' || operation === 'workspace-candidate-source') {
      const result = operation === 'workspace-candidates' ? service.workspaceCandidates(args) : service.workspaceCandidateSource(args)
      json(res, 200, result)
      return true
    }
    if (operation === 'create-inspection-run') {
      const {task_type, ...input} = await inputBody(4096)
      if (task_type === 'relation_audit') {
        const maintenance = service.database?.relationMaintenance
        if (!maintenance) throw new Error('关系维护需要 SQLite v2')
        json(res,200,maintenance.manualAudit(input))
      } else if (task_type === 'recommend_profile') {
        if (!panelOrigin || req.headers['sec-fetch-site'] !== 'same-origin') {
          json(res,403,{error:'请在星域网页排队画像推荐'})
          return true
        }
        if (!service.profileRecommendations) throw new Error('画像推荐需要 SQLite 记忆库')
        json(res,200,service.profileRecommendations.queue(input))
      } else throw new Error('请选择巡检运行类型 relation_audit 或 recommend_profile')
      return true
    }
    if (operation === 'memory-merge') {
      if ((mutation && !panelOrigin) || req.headers['sec-fetch-site'] !== 'same-origin') {
        json(res,403,{error:'请在星域网页发起记忆合并'})
        return true
      }
      json(res,200,mutation ? queueMemoryMerge(service,await inputBody(4096)) : listMemoryMergeSources(service,pathArgs.id))
      return true
    }
    if (operation === 'memory-description') {
      if (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin') {
        json(res,403,{error:'请在星域网页维护知识描述'})
        return true
      }
      const input=await inputBody(65536)
      const id=catalogKey(input.id)
      if (!id || !service.descriptors || !service.catalogOverview({...diagramConfig,mcpDirs:[]}).items
          .some(item=>item.id===input.id && item.entry_type==='memory'))throw new Error('找不到可维护的记忆')
      if(input.suggest===true){
        json(res,200,await suggestDescription(service,{...input,id}))
        return true
      }
      json(res,200,service.descriptors.edit({...input,id}))
      return true
    }
    if (operation === 'memory-ranking') {
      if (!panelOrigin || req.headers['sec-fetch-site'] !== 'same-origin') {
        json(res,403,{error:'请在星域网页调整召回权重'})
        return true
      }
      const input=await inputBody(4096)
      if (!service.database || !service.catalogOverview({...diagramConfig,mcpDirs:[]}).items.some(item=>item.id===input.id && item.entry_type==='memory')) {
        throw new Error('找不到可调整权重的记忆')
      }
      json(res,200,setMemoryWeight(service,input.id,input,reviewOwner(teamAdmin).actor_name))
      return true
    }
    if (operation === 'publish-memory-revision') {
      if (!panelOrigin || req.headers['sec-fetch-site'] !== 'same-origin') {
        json(res,403,{error:'请在星域网页修订记忆'})
        return true
      }
      const input=await inputBody(128 * 1024)
      const apply=()=>submitMemoryRevision(service,input)
      json(res,200,teamAdmin ? adminRevision(service,input,apply) : apply())
      return true
    }
    if (['reviews','review-detail','review-source','review-decision'].includes(operation)) {
      const panel = req.headers['sec-fetch-site']==='same-origin' && (!mutation || panelOrigin)
      const input = mutation ? await inputBody() : args
      if (!mutation && (!panel || req.ownerClient)) {
        json(res,200,readReviewResource(service,operation,input))
        return true
      }
      const handler = {reviews:reviewQueue,'review-detail':reviewDetail,'review-source':reviewSource,'review-decision':reviewDecision}[operation]
      const actor=reviewOwner(teamAdmin)
      const apply=()=>handler(service,mutation ? {...input,reviewer:actor.actor_name} : input,panel,actor)
      let result=mutation ? adminDecision(service,reviewDetail(service,input,panel),input,apply,actor,panel?'web':'api') : apply()
      if(operation==='review-detail') result={...result,review_events:reviewEvents(service.database,result.review_id)}
      json(res,200,result)
      return true
    }
    if (workspaceDecisions.has(operation)) {
      const input=await inputBody()
      const action=workspaceDecisions.get(operation)
      const run=()=>service.workspaceCandidateDecision(action,input)
      json(res,200,action==='review' ? workspaceApiDecision(service,input,run,reviewOwner(teamAdmin)) : run())
      return true
    }
    if (operation === 'import-workspace-candidate') {
      json(res, 200, service.importWorkspaceCandidate(await inputBody(8 * 1024 * 1024)))
      return true
    }
    if (operation === 'import-project-knowledge') {
      const input = await inputBody(8 * 1024 * 1024)
      json(res, 200, service.importProjectKnowledge(input))
      return true
    }
    if (operation === 'compare-memory-candidate') {
      const input = await inputBody(384 * 1024)
      if (input.use_ai!==undefined && typeof input.use_ai!=='boolean') throw new Error('AI 比对选项无效')
      const candidate = captureCandidate(input,input.scope)
      if (candidate.scope==='project' && !service.workflow('policy',candidate).enabled) throw new Error('项目未授权收录')
      const comparison = await compareCapture(service,candidate,service.inspectionModel,{terms:input.terms,useAi:input.use_ai!==false})
      json(res,200,{...comparison,scope:candidate.scope==='personal' ? {kind:'personal'} :
        {workspace_id:candidate.workspace_id,project_id:candidate.project_id,context_id:candidate.context_id}})
      return true
    }
    if (operation === 'save-personal-memory' || operation === 'submit-project-note') {
      const input = await inputBody()
      const scope = operation==='save-personal-memory' ? 'personal' : 'project'
      if (scope==='personal' && input.scope!=='personal') throw new Error('须明确选择个人知识')
      if (scope==='project' && (input.title===undefined || input.original!==undefined)) throw new Error('项目候选须填写标题，正式原件请随交付或资料导入归档')
      const candidate = captureCandidate({...input,definition:input.text},scope)
      if (scope==='project' && !service.workflow('policy',candidate).enabled) throw new Error('项目未授权收录')
      const confirmation = scope==='personal' ? input.confirm_comparison : undefined
      if (confirmation!==undefined && (typeof confirmation!=='string' || !/^[a-f0-9]{64}$/.test(confirmation))) {
        throw new Error('个人知识的比对确认标识无效')
      }
      const comparison = await compareCapture(service,candidate,service.inspectionModel,{useAi:confirmation===undefined})
      // If a binding or its policy changes while a model call is in flight, reject the write.
      if (scope==='project' && !service.workflow('policy',candidate).enabled) throw new Error('项目未授权收录')
      if (comparison.status==='reuse' && input.original===undefined) {
        json(res,200,{id:comparison.target_id,status:'reused',scope,comparison})
      } else if (scope==='project') {
        const {id,status} = service.workflow('submit-note',input)
        json(res,200,{id,status,scope,comparison})
      } else if (confirmation!==undefined && confirmation!==comparison.fingerprint) {
        json(res,200,{status:'confirmation_pending',scope,comparison:{
          ...comparison,status:'confirmation_pending',reason:'相关记忆已变化，请重新比对确认'
        }})
      } else if (comparison.status==='confirmation_pending' && confirmation===undefined) {
        json(res,200,{status:'confirmation_pending',scope,comparison})
      } else {
        json(res,200,{...service.sourceArchive.savePersonalKnowledge(input),status:'published',scope,comparison})
      }
      return true
    }

    const graphConfig = service.database ? { ...diagramConfig,mcpDirs:[] } : {
      ...diagramConfig,
      mcpDirs: [defaultMcpDirectory(), mcpMemoryDirectory()].filter(dir =>
        !isPersonalProfileDirectory(dir) && legacyMcpHasData(dir))
    }
    const history = service.searchHistory
    if (operation === 'memory-updates') {
      json(res, 200, service.catalogUpdates(args, graphConfig))
      return true
    }
    if (operation === 'search-history-evidence') {
      if (!panelOrigin || req.headers['sec-fetch-site']!=='same-origin') {
        json(res,403,{error:'Wiki 辅助检索仅接受同源页面请求'})
        return true
      }
      json(res,200,await overviewWikiEvidence(service,graphConfig,{...await inputBody(4096),identity:undefined,initiator:'explicit'}))
      return true
    }
    if (operation === 'search-history-remove' || operation === 'search-history-clear') {
      const input = await inputBody()
      if (operation === 'search-history-clear' && input.confirm !== true) throw new Error('清空需要明确确认')
      json(res, 200, { removed:operation === 'search-history-clear' ? history.clear() : Number(history.remove(input.id)) })
      return true
    }
    if(operation==='search-history-gap'){
      if(req.ownerClient || !panelOrigin || req.headers['sec-fetch-site']!=='same-origin'){
        json(res,403,{error:'请使用管理页面'});return true
      }
      const row=history.get((await inputBody()).id)
      if(!row)throw Error('找不到这条检索历史')
      json(res,200,{marked:prioritizeGap(service,row)})
      return true
    }
    if (operation === 'search-history-rerun') {
      const old = history.get((await inputBody()).id)
      if (!old) throw new Error('找不到这条检索历史')
      if (old.query_truncated) throw new Error('历史检索词已截断，无法按原条件再次检索')
      if (old.operation === 'engine-search') {
        if (!rerunPanelRecall) throw new Error('当前服务暂不支持首页检索')
        await rerunPanelRecall(old.query, old.options)
        return true
      }
      if (old.operation === 'mcp-library-search') {
        if (service.database) throw new Error('旧库检索历史可查看，重新检索请使用记忆总览')
        const roots = service.ordinaryDiagram.roots({ ...graphConfig, includePrimary:true, workspaces:service.workspaces() })
        const folder = [...roots.keys()].find(dir => ordinaryNodePrefix(fs.realpathSync(dir)) === old.scope.library_key)
        if (!folder) throw new Error('当时使用的普通记忆库当前不可读取')
        const recall = NebulaMemory.openMcpRecallSnapshot(folder, service.ordinaryDiagram.getMemoryBehavior)
        const hits = ordinarySearchSnapshot(await recall(old.query, old.options.top_k), old.scope.library_key)
        if (old.scope.workspace_id) service.recordSpaceSearch(old.scope.workspace_id)
        history.record({ ...old, client:'web', hits })
        json(res, 200, { hits })
        return true
      }
      if (!['memory-search', 'ordinary-search'].includes(old.operation)) {
        throw new Error('此检索入口不可再次执行')
      }
      client = 'web'
      args = { ...old.options, query:old.query, workspace_id:old.scope.workspace_id, project_id:old.scope.project_id,
        context_id:old.scope.context_id, task_id:old.task_id }
      if (old.operation === 'ordinary-search') {
        if (service.database) throw new Error('旧库检索历史可查看，重新检索请使用记忆总览')
        operation = 'ordinary-recall'
      }
      else {
        const scope = { all:'global', directory:'context' }[old.scope.kind] ?? old.scope.kind
        const rerun = selectMemorySearch({ ...args, scope })
        operation = rerun.operation
        args = rerun.args
      }
    }
    if (['memory-relations', 'confirm-relation', 'relation-reason'].includes(operation)) {
      const input = mutation ? await inputBody() : args
      if (operation==='relation-reason') {
        let pair
        try { pair=JSON.parse(input.relation_id) } catch { throw new Error('关系编号无效') }
        if (!Array.isArray(pair) || pair.length!==2 || pair.some(id=>typeof id!=='string' || !id)) throw new Error('关系编号无效')
        Object.assign(input,applyPathArguments(input,{from:pair[0],to:pair[1]}))
      }
      const id = mutation ? input.from : input.id
      const { records, relations, edges } = service.catalogOverview(graphConfig, true)
      const item = records.find(record => record.id === id)
      if (!item) throw new Error('找不到这条记忆')
      if (operation === 'confirm-relation') {
        const edge = service.relations.confirm(records,input)
        json(res,200,{...edge,relation_id:JSON.stringify([edge.from,edge.to])})
        return true
      }
      const connected = new Set(relations.map(edge => JSON.stringify([edge.from, edge.to].sort())))
      const existing = service.relations.graphRelations(edges.filter(([from, to]) =>
        (from === id || to === id) && !connected.has(JSON.stringify([from, to].sort()))))
      if (operation === 'relation-reason') {
        json(res, 200, service.relations.annotate([...relations, ...existing], input))
        return true
      }
      const linkedProjects = item.workspace_id && item.project_id
        ? service.projects(item.workspace_id).filter(project => project.project_id === item.project_id)
          .flatMap(project => project.related_project_ids) : []
      const identify = edge=>({...edge,relation_id:JSON.stringify([edge.from,edge.to])})
      json(res, 200, { relations:relations.filter(edge => edge.from === id || edge.to === id).map(identify), graph_relations:existing.map(identify),
        suggestions:service.relations.suggestions(records, id, [...relations, ...existing], linkedProjects) })
      return true
    }
    if (args.evidence_mode==='auto') args.track_wiki='true'
    const context={compact:args.response_mode==='compact',trigger:'ordinary',
      navigation:args.track_usage==='true'||args.include_wiki_index==='true'||args.track_wiki==='true'}
    function traced(result) {
      const row=context.record
      if (!context.navigation || !row?.id || !row.replay?.run) return result
      const navigation_ref=row.id+'.'+row.replay.run
      if (result.wiki_shadow || result.verification) try {
        history.updateRun(row.id,saved=>{
          if (saved.replay?.run!==row.replay.run) return false
          if (result.verification) saved.verification=result.verification
          if (result.wiki_shadow) saved.wiki_shadow=result.wiki_shadow
          return true
        })
      } catch {console.warn('本地判断未保存')}
      const index=result.wiki_index
      if (index && !index.unavailable) track(navigation_ref,index.unchanged?'reuse':'index',index.topics?.length ?? 0)
      return {...result,navigation_ref}
    }
    function output(result) {
      if(!context.compact) return traced(result)
      const compact=compactRecall(result)
      try { history.saveCompact(context.record,compact,result) }
      catch(error) { console.warn('精简返回快照未保存',error.code ?? error.name) }
      return args.track_usage==='true' ? traced(compact) : compact
    }
    let finishSearch=result=>result
    if(['search','overview-search','global-recall'].includes(operation)){
      delete args.recallSettings
      const prepared=contextualize(service,args,readRecallSettings(service),[client,operation,req.ownerClient])
      args=prepared.input
      args[historyContext]=context
      if(args.evidence_mode==='off') context.trigger='off'
      else if(operation==='global-recall') context.trigger='scope'
      else if(operation==='search' && explicitlyRequestsEvidence(args))
        context.trigger=client==='data-agent' && req.ownerClient==='data-agent' ? 'explicit' : 'channel'
      finishSearch=prepared.finish
    }
    if (operation === 'global-recall') {
      const query = args.query?.trim()
      if (!query || query.length > 2000) throw new Error('查询须为 1 至 2000 字')
      const limit = Math.max(1, Math.min(30, Math.trunc(Number(args.top_k) || 5)))
      const preferences = {...readRecallSettings(service),...queryOptions(args),explicitRecent:args.recent==='true'||/(?:最近|最新|近期)收录/.test(query)}
      const intent = projectRecallIntent({ query, recent:args.recent ?? preferences.recent, known_at:args.known_at })
      if (intent.known_at && args.scope==='personal_knowledge') {
        if (!service.database) throw new Error('个人历史检索需要 SQLite')
        const scope={kind:'personal'}
        const pages=service.native.personalPages()
        const result=service.searchPages({...args,query,mode:'hybrid',include_personal:true},
          {scope,native:true,pages},{pages,review:[]})
        const byPath=new Map(result.hits.map(hit=>[hit.path,hit.id]))
        const recall=Object.fromEntries(Object.entries(result.recall).map(([arm,items])=>
          [arm,items.map(item=>({...item,id:byPath.get(item.path)}))]))
        const response={...result,recall}
        finishSearch(response)
        if (args.homepage_sample!=='true') history.record({context,operation,client,query,scope,recall,hits:result.hits,recall_run:result.recall_run,
          options:{...queryOptions(args),mode:'hybrid',top_k:limit,known_at:intent.known_at,as_of:result.as_of,version:args.version}})
        json(res,200,output(withWikiIndex(service,args,response)))
        return true
      }
      if (args.as_of != null || intent.as_of || intent.known_at) {
        throw new Error('按历史时点检索时请选择空间、项目或已绑定上下文')
      }
      const archiveLevel = args.scope === 'personal_knowledge' ? args.scope : undefined
      const record = args.homepage_sample !== 'true'
      const dataVersion = record ? service.database?.dataVersion() : undefined
      const result = globalRecall(service, { context,query,limit,preferences,intent,graphConfig,archiveLevel,
        updatedAfter:args.updated_after,sourceVisible:service.sourceVisibility() })
      const profiles = record ? service.searchRevisionSnapshot(result,{},dataVersion) : []
      const { hits, recall, recall_run, profile_access, unavailable, query_analysis } = result
      if(query_analysis && args[originalQuestion])query_analysis.original_query=args[originalQuestion]
      const personalToken=record && archiveLevel && client==='web' && req.headers['sec-fetch-site']==='same-origin' &&
        args.evidence_mode==='auto' && !intent.version && wikiEvidenceEligible(service,args,{layer:'personal'}) ? randomUUID() : undefined
      if (personalToken) context.trigger='manual'
      if (record) {
        history.record({ context,evidence_request:personalToken,profile_access,profiles,operation, client, query, analysis:query_analysis, scope:{ kind:archiveLevel ? 'personal' : 'all' },
          options:{ ...queryOptions(args),mode:'hybrid', top_k:limit, ...(args.updated_after ? { updated_after:args.updated_after } : {}),
            ...(args.recent != null ? { recent:intent.recent } : {}) }, hits, recall, recall_run, unavailable })
      }
      const wiki_evidence_projects = client==='web' && req.headers['sec-fetch-site']==='same-origin'
        ? [...new Set(hits.filter(hit=>hit.workspace_id && wikiEvidenceEligible(service,args,hit))
          .map(hit=>JSON.stringify([hit.workspace_id,hit.project_id])))] : []
      const response={ hits, recall, recall_run, ...(profile_access.length ? {profile_access} : {}), unavailable,
        query_analysis, related_sources:result.related_sources,
        ...(personalToken && context.record ? {evidence_request:{id:context.record.id,token:personalToken}} : {}),
        ...(wiki_evidence_projects.length ? {wiki_evidence_projects} : {}) }
      finishSearch(response)
      json(res,200,output(withWikiIndex(service,args,response)))
      return true
    }
    if (operation === 'ordinary-recall') {
      const query = args.query?.trim()
      if (!query || query.length > 2000) throw new Error('查询须为 1 至 2000 字')
      if (!recallOrdinary) throw new Error('普通记忆召回暂不可用')
      const dir = fs.realpathSync(diagramConfig.dataDir)
      const prefix = ordinaryNodePrefix(dir)
      const workspace = isPersonalProfileDirectory(dir) ? '个人画像' : '本地普通库'
      const { fragments } = await recallOrdinary(query)
      const hits = fragments.map(fragment => ({
        id: prefix + fragment.id, title: fragment.text.replace(/\s+/g, ' ').slice(0, 64),
        level: 'ordinary', workspace, reason: fragment.why,
        arm:fragment.arm === 'activation' ? 'time' : fragment.arm
      }))
      const recall = Object.fromEntries(['lexical', 'time', 'graph', 'profile'].map(arm =>
        [arm, hits.filter(hit => hit.arm === arm).map(hit => ({ id:hit.id, reason:hit.reason }))]))
      history.record({ operation, client, query, scope:{kind:'ordinary', workspace},
        options:{ mode:'hybrid', top_k:5 }, hits, recall })
      json(res, 200, { hits, recall })
      return true
    }
    const readSnapshot = load => service.database ? service.database.transaction(load,{readOnly:true}) : load()
    const handlers = {
      workspaces: () => service.workspaces(),
      'list-profiles': () => readSnapshot(()=>listProfiles(service,args)),
      'applicable-profiles': () => readSnapshot(()=>service.applicableProfiles(args)),
      'applicable-profile-scopes': () => ({ items:service.applicableProfileScopes(args) }),
      'overview-profile': () => service.overviewProfile(args),
      search: async () => {
        const result=withWikiIndex(service,args,finishSearch(await pilotRecall(service,args,client,req.ownerClient)))
        return output(result)
      },
      'overview-search': () => {
        const skip = args.evidence_mode==='off' ? 'off' : context.compact ? 'compact' :
          client!=='web' || req.headers['sec-fetch-site']!=='same-origin' ? 'channel' : wikiSkipReason(service,args,
            !args.project_id && args.workspace_id && args.evidence_mode==='auto' && !args.version && !args.as_of && !args.known_at ?
              {...args,layer:'workspace'} : args)
        const evidenceRequest = skip ? undefined : randomUUID()
        const automatic=args.evidence_mode!=='auto' && !skip && !readRecallSettings(service).universal && directorySettings(service).web_trigger!=='manual'
        context.trigger=skip ?? (automatic?'automatic':'manual')
        const result=withWikiIndex(service,args,finishSearch(service.overviewSearch(args,client,evidenceRequest)))
        if (context.compact) return output(result)
        return traced(result.evidence_request ? {...result,evidence_automatic:automatic} : result)
      },
      'search-history': () => history.list(args),
      'recent-hit-queries': () => ({ queries:history.recallQueries(5) }),
      'homepage-delivery': () => deliveryDetail(service, args.task, args.evidence),
      'homepage-summary': () => homepageSummary(service, args.task),
      'homepage-recall': () => ({ recall:history.latestHit() }),
      'recall-queries': () => {
        const queries = history.recallQueries().filter(query=>{
          try { return !projectRecallIntent({ query }).as_of }
          catch { return false }
        })
        return { queries:queries.length ? queries : fallbackRecallQueries }
      },
      'search-history-entry': () => {
        const row = history.get(args.id)
        if (!row) throw new Error('找不到这条检索历史')
        const {replay,evidence_request,...saved}=row
        let accepted
        if (row.task_id && row.scope?.context_id && service.database) {
          const {workspace_id,project_id,context_id}=row.scope
          const usage=service.database.readRecord('settings','','recall-accepted-receipt:'+JSON.stringify([workspace_id,project_id,context_id,row.task_id]))
          accepted=usage?.ids
          if (usage?.ids) saved.task_adopted_count=usage.ids.length
        }
        return { ...saved,usage_trace:usageTrace(row,accepted),signals:historySignals(row),wiki_sources:wikiContribution(row),
          ...(replay ? {replay:{trigger:replay.trigger,candidate_count:replay.candidate_count,compact:replay.compact,returned:replay.returned}} : {}),
          applicable_profiles:history.loadProfiles(row) }
      },
      graph: () => {
        if (args.scope==='context') {
          if (!args.workspace_id || !args.project_id || !args.context_id) throw new Error('目录图需要空间、项目和目录上下文')
          return service.graph(args)
        }
        if ((args.scope && args.scope!=='global') || args.workspace_id || args.project_id || args.context_id) throw new Error('请选择 global 或已绑定的 context 图范围')
        return service.diagram(graphConfig)
      },
      catalog: () => {
        const catalog = service.catalogOverview(graphConfig)
        const primaryNodePrefix = fs.existsSync(graphConfig.dataDir)
          ? ordinaryNodePrefix(fs.realpathSync(graphConfig.dataDir)) : null
        return { ...catalog, primaryNodePrefix, galaxies:service.galaxies(catalog.items) }
      },
      'catalog-source': () => readSnapshot(()=>{
        const document={...service.memoryDocument(graphConfig,args),
          ...memoryRevisionInfo(service.database,args.id,{pending:true})}
        if (args.archive_original==='true' && args.id.startsWith('source-archive:')) {
          return {archive_id:args.id,text:'已保存原件。可从下方文件清单打开或下载。',files:document.files}
        }
        if (args.ranking_detail==='true' && service.database && req.headers['sec-fetch-site']==='same-origin' &&
            service.catalogOverview(graphConfig).items.some(item=>item.id===args.id && item.entry_type==='memory')) {
          const key=catalogKey(args.id)
          if(key && readRecallSettings(service).universal && service.descriptors?.get(key)){
            document.description=service.descriptors.inspect(key,true)
            if(key.startsWith('business:')&&service.inspectionModel?.settings().model_configured)document.description.ai=true
          }
          document.last_verification=sourceStatus(service,args.id)
          document.ranking={...weightFor(service,args.id),latest:service.searchHistory.latestScoring(args.id)}
        }
        const events=service.database ? adminMemoryHistory(service,args.id) : []
        return teamAdmin || events.length ? {...document,team_events:events} : document
      }),
      'memory-sources': () => {
        const {archive_id,files=[],evidence_refs=[],source_context_id,evidence_status} = service.memoryDocument(graphConfig,args)
        return {archive_id:archive_id ?? (args.id.startsWith('source-archive:') ? args.id : null),files,evidence_refs,source_context_id,evidence_status}
      },
      'memory-revisions': () => readSnapshot(()=>{
        if (args.edit==='true') return {draft:memoryRevisionDraft(service,args.id)}
        const result = readMemoryHistory(service,{id:args.id})
        if(args.check_revision && result.supported && args.id.startsWith('business:')){
          const [workspace,path]=JSON.parse(args.id.slice(9))
          const entry=path.startsWith('native/') ? JSON.stringify([workspace,path.slice(7)]) :
            workspace==='personal' && path.startsWith('personal/') ? path.slice(9) : null
          if(entry)result.change_receipt=inspectChange(service.database.db,'memory',entry,args.check_revision)
        }
        return {...result,revisions:result.revisions.map(row=>({...row,revision_id:JSON.stringify([row.entry,row.track,row.version])}))}
      }),
      'memory-revision': () => readSnapshot(()=>{
        let key
        try { key=JSON.parse(args.revision_id) } catch { throw new Error('修订编号无效') }
        if (!Array.isArray(key) || key.length!==3) throw new Error('修订编号无效')
        return readMemoryHistory(service,applyPathArguments(args,{entry:key[0],track:key[1],version:String(key[2])}))
      })
    }
    if (!Object.hasOwn(handlers, operation)) json(res, 404, { error: '未知项目记忆入口' })
    else {
      const response=await handlers[operation]()
      if (operation==='catalog-source') track(args.navigation_ref,'source')
      json(res,200,response)
    }
  } catch (error) {
    if (res.headersSent) { res.destroy(); return true }
    json(res, error.httpStatus===403 ? 403 : (operation==='update-profile' && error.message.includes('已更新') ? 409 : 400), { error: error.code && !(error instanceof ModelFailure) ? '读取项目资料失败，请核对工作空间配置与本机文件' : error.message })
  }
  return true
}
