import { listProfiles, createProfile, updateProfile, profileRevisions } from './managed-profiles.mjs'
import fs from 'node:fs'
import { reviewQueue, reviewDetail, reviewSource, reviewDecision } from './review-resources.mjs'
import { defaultMcpDirectory, legacyMcpHasData, mcpMemoryDirectory, isPersonalProfileDirectory, memoryRootFingerprint } from './storage-paths.mjs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pipeline } from 'node:stream/promises'
import { readCaptureReceipt } from './capture-receipts.mjs'
import { deliverySourceId } from './source-archive.mjs'
import { describeRecallRun, readRecallSettings, saveRecallSettings, scopedGraphWeights } from './recall-settings.mjs'
import { graphEdgeLabel, projectRecallIntent } from './project-recall.mjs'
import { ProjectMemory, matchesUpdate } from './project-memory.mjs'
import { DataAgentSetup } from './data-agent-setup.mjs'
import { MemoryBackup } from './memory-backup.mjs'
import { MemoryRestore } from './memory-restore.mjs'
import { deliveryDetail } from './task-delivery.mjs'
import { homepageSummary } from './homepage-summary.mjs'
import { ordinaryNodePrefix } from './ordinary-diagram.mjs'
import { fallbackRecallQueries, ordinarySearchSnapshot } from './search-history.mjs'
import { querySummary, understandQuery, weakQueryVariants, weakRetrySummary } from './retrieval-query.mjs'
import { NebulaMemory } from '../memory/index.mjs'
import { includeSiteNavigation } from '../web/shared/site-navigation.mjs'
import { memoryRevisionDraft, submitMemoryRevision } from './manual-memory-revisions.mjs'
import { readMemoryHistory } from './memory-revision-history.mjs'
import { profileRecommendationTask } from './profile-recommendations.mjs'
import { captureCandidate, compareCapture } from './capture-comparison.mjs'
import { ModelFailure } from './inspection-model-provider.mjs'
import { InspectionModel } from './inspection-model.mjs'
import { scheduleInspectionSources } from './inspection-schedule.mjs'
import { inspectionTaskTypes } from './relation-ai-jobs.mjs'
import { applyPathArguments, memoryApiBrowserScript, resolveMemoryRoute, selectMemorySearch } from './memory-http-routes.mjs'

const overview = new URL('../web/overview/memory-overview.html', import.meta.url)
const businessPanel = new URL('../web/overview/project-memory.html', import.meta.url)
const detailMarkup = new URL('../web/shared/memory-detail.html', import.meta.url)
const detailStyle = new URL('../web/shared/memory-detail.css', import.meta.url)
const detailScript = new URL('../web/shared/memory-detail.js', import.meta.url)
const revisionScript = new URL('../web/shared/memory-revision-view.js', import.meta.url)
const uiScripts = new Map([
  ['katex.min.js', new URL('../web/vendor/katex/katex.min.js', import.meta.url)],
  ['markdown.js', new URL('../web/shared/memory-markdown.js', import.meta.url)],
  ['galaxy.js', new URL('../web/shared/memory-galaxy.js', import.meta.url)],
  ['engine-status.js', new URL('../web/shared/engine-status.js', import.meta.url)],
  ['memory-detail.js', detailScript],
  ['memory-revision-view.js', revisionScript],
  ['memory-reviews.js', new URL('../web/reviews/memory-reviews.js', import.meta.url)],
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
  return Math.max(...[detailMarkup, detailStyle, detailScript, revisionScript].map(file => fs.statSync(file).mtimeMs))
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
  const { batches } = service.personalProfileRecall(query,limit)
  return batches.flatMap(batch=>batch.hits).flatMap(item=>{
    const entry = service.database.memory(item.id)
    return entry ? [{ id:item.id,text:entry.body,arm:'lexical',kind:'profile',layer:'fragment',
      score:item.score,why:item.reason,importance:entry.importance }] : []
  })
}

export function activateSqliteProjectMemory() {
  if (!service.database) service = new ProjectMemory()
  if (service.database && !service.backup) service.backup = new MemoryBackup(service.root,service.database.db)
  if (service.database && !service.restore) service.restore = new MemoryRestore(service.root,service.database.db,{backup:service.backup})
  if (service.database && !service.inspectionModel) {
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
const dataAgent = new DataAgentSetup({
  attachedProvider: () => {
    const providers = new Map(service.workspaces().filter(space => space.storage === 'native')
      .flatMap(space => service.bindings(space.workspace_id)
        .filter(item => service.bindingStatus(space, item) === 'local_valid')
        .map(item => {
          const root = item.data_agent_root
          const index = service.registrationIndex(space, item)
          return [JSON.stringify([root,index]), { root,index }]
        })))
    return providers.size === 1 ? providers.values().next().value : undefined
  }
})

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
const settingsReads = new Set(['settings-backup', 'backup-restore-status', 'settings-projects', 'settings-behavior', 'settings-recall', 'bindings', 'settings-auto-memory',
  'settings-relation-maintenance', 'settings-relation-ai', 'inspection-findings'])
const settingsWrites = new Set(['settings-backup', 'backup-restore-snapshots', 'backup-restore-download', 'backup-restore-cancel', 'backup-restore-apply', 'backup-inspect', 'backup-initialize', 'backup-run', 'settings-workspace', 'settings-project', 'update-workspace',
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
  if (operation === 'settings-project') {
    const directories = await dataAgent.directories()
    return management.createProject(input, directories.items.map(item => item.project_id))
  }
  if (operation === 'settings-auto-memory') return mutation ? management.setAutomatic(input) : management.automatic(input)
  if (operation === 'settings-recall') return mutation ? patchSettings(input,()=>readRecallSettings(service),values=>saveRecallSettings(service,values)) :
    { ...readRecallSettings(service), graph_weights:scopedGraphWeights }
  if (operation === 'settings-behavior') return mutation ? patchSettings(input,()=>management.behavior(),values=>management.setBehavior(values)) : management.behavior()
  if (['settings-relation-maintenance','settings-relation-ai','inspection-findings'].includes(operation)) {
    const maintenance = service.database?.relationMaintenance
    if (!maintenance) throw new Error('关系维护需要 SQLite v2')
    if (operation === 'settings-relation-ai') return mutation ? maintenance.configureAi(input) : maintenance.aiSettings()
    if (operation === 'inspection-findings') return { items:maintenance.queue(input) }
    return { ...(mutation ? maintenance.configure(input) : maintenance.settings(input)),ai:maintenance.aiSettings() }
  }
  if (operation === 'bindings') return { items: management.bindingList(input) }
  if (operation === 'settings-unbind') {
    const { workspace_id, project_id, context_id } = input
    const workspace = service.workspace(workspace_id)
    if (workspace.storage !== 'native') throw new Error('请选择原生工作空间')
    const binding = service.bindings(workspace_id).find(item =>
      item.owner === 'data-agent' && item.project_id === project_id && item.context_id === context_id)
    if (!binding) throw new Error('找不到该业务目录的绑定')
    service.verifyBinding(workspace, binding)
    return dataAgent.unbind({ workspace_id, ...binding, data_agent_index:service.registrationIndex(workspace, binding) }, port, service.bindingPlatform(workspace, binding), service.database ? service.root : undefined)
  }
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

export async function handleProjectMemory(req, res, url, diagramConfig, recallOrdinary, rerunPanelRecall, scheduleRestore, legacyProfileWrite) {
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
  const peer = req.socket.remoteAddress ?? ''
  if (!/^(?:(?:::ffff:)?127\.|::1$)/i.test(peer) ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
      (!isPanel && ((origin && origin !== 'http://' + host) || req.headers['sec-fetch-site'] === 'cross-site'))) {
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
  const pathOnly = ['backup-restore-cancel','search-history-remove','search-history-rerun','settings-unbind','revoke','issue-inspection-authorization','revoke-inspection-authorization'].includes(operation) &&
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
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'" })
    const html = includeSiteNavigation(fs.readFileSync(panel, 'utf8'), url.pathname)
    res.end(panel === overview
      ? includeMemoryDetail(html).replace('<!-- BUSINESS_MEMORY -->', () => fs.readFileSync(businessPanel, 'utf8'))
      : url.pathname === '/memory-profiles' ? includeMemoryDetail(html,{inline:true}) : html)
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
    args = applyPathArguments(args, pathArgs)
    if (url.pathname === '/api/memories/search') {
      ({ operation, args } = selectMemorySearch(args))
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
    if (operation === 'profile-revisions') {
      json(res,200,profileRevisions(service,args.profile_id))
      return true
    }
    if (operation.startsWith('inspection-model-') || operation==='create-inspection-model-run') {
      const model = activateSqliteProjectMemory().inspectionModel
      if (!model) throw new Error('模型巡检需要 SQLite 记忆库')
      if (mutation && (origin!=='http://'+host || req.headers['sec-fetch-site']!=='same-origin')) {
        json(res,403,{error:'请在星域设置页操作内置巡检模型'})
        return true
      }
      const input = mutation ? await inputBody(32768) : {}
      const retry = operation==='create-inspection-model-run' && Object.keys(input).length===1 && typeof input.retry_job_id==='string'
      if (operation!=='inspection-model-settings' && Object.keys(input).length && !retry) throw new Error('巡检操作参数无效')
      let result
      if (operation==='inspection-model-settings') result = mutation ? model.configure(input) : model.settings()
      else if (operation==='inspection-model-probe') result = await model.probe()
      else if (operation==='inspection-model-runs') {
        const maintenance=service.database.relationMaintenance
        const pending=maintenance.log.withConnection(db=>db.prepare(
          "SELECT json_extract(payload,'$.task') task,count(*) n FROM relation_ai_jobs WHERE dataset=? AND status='pending' GROUP BY task"
        ).all(maintenance.log.dataset),{readOnly:true}) ?? []
        const status=model.status()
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
      else result = await model.run()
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
        if (origin!=='http://'+host || req.headers['sec-fetch-site']!=='same-origin') {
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
      // 核验完成前不读取记忆正文，领取与回传使用同一实例队列。
      let result
      if (inspector==='status') {
        result = maintenance.inspectorStatus()
        for (const kind of ['profile','promotion']) {
          result.pending_review += service.memoryReviewQueue({kind}).items.filter(item=>item.kind===kind).length
        }
      } else if (inspector==='claim') {
        const { capabilities } = input
        if (capabilities !== undefined && (!Array.isArray(capabilities) || !capabilities.length ||
            capabilities.some(task=>!inspectionTaskTypes.includes(task)))) throw new Error('巡检任务类型无效')
        const profiles = capabilities?.some(task=>task===profileRecommendationTask || task.startsWith('promote_')) ? service.profileRecommendations : undefined
        result = {job:maintenance.claimAiInstance(Date.now(),profiles,capabilities)}
      } else result = maintenance.finishAiInstance(input,Date.now(),service.profileRecommendations)
      json(res,200,{instance_id,result})
      return true
    }
    if (settingsRequest) {
      const backupOperation = operation === 'settings-backup' || operation.startsWith('backup-')
      if (backupOperation && mutation && (origin !== 'http://'+host || req.headers['sec-fetch-site'] !== 'same-origin')) {
        json(res,403,{error:'请在星域设置页管理记忆库备份'})
        return true
      }
      const input = mutation ? await inputBody(backupOperation ? 16384 : undefined) : args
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
      const input = mutation ? await inputBody() : args
      const scope = { workspace_id: input.workspace_id, project_id: input.project_id, context_id: input.context_id }
      let beforeSave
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
        const policy = service.native.captureAuthorization(service.native.metadata(scope.workspace_id),scope)
        if (!policy.enabled) throw new Error('项目或绑定目录未授权自动收录')
        const verified = await dataAgent.verifyDelivery(input, { ...binding, data_agent_index:service.registrationIndex(workspace, binding) }, service.bindingPlatform(workspace, binding))
        if (!isDeepStrictEqual(input.items, verified.items) || input.receipt_version !== undefined &&
            (input.receipt_version !== 1 || ['receipt_version','task_summary','decisions'].some(key =>
              !isDeepStrictEqual(input[key], verified[key])))) throw new Error('待入库内容与 data-agent 最新交付证据不一致')
        if (verified.items.length) {
          const base = path.join(binding.work_directory, '.data-agent')
          const refs = [...new Set(verified.items.flatMap(item => [...item.evidence_refs, item.review_ref]))].sort()
          const hashes = input.receipt_version === 1
            ? new Map((verified.task_summary.evidence ?? []).map(file => [file.ref, file.sha256])) : null
          if (hashes && refs.some(ref => !/^[a-f0-9]{64}$/.test(hashes.get(ref) ?? ''))) {
            throw new Error('交付摘要缺少原件核验指纹')
          }
          beforeSave = () => service.sourceArchive.save({
            id:deliverySourceId(scope, input.task_id, input.receipt_version === 1 ? input.kind : undefined), version:'v001',
            title:'交付原件 · ' + input.task_id, scope,
            files:refs.map(name => ({ name, source:path.join(base, name), expected_sha256:hashes?.get(name) }))
          })
        }
      }
      json(res, 200, { scope, result: service.workflow(operation, input, beforeSave) })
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
        if (origin !== 'http://'+host || req.headers['sec-fetch-site'] !== 'same-origin') {
          json(res,403,{error:'请在星域网页排队画像推荐'})
          return true
        }
        if (!service.profileRecommendations) throw new Error('画像推荐需要 SQLite 记忆库')
        json(res,200,service.profileRecommendations.queue(input))
      } else throw new Error('请选择巡检运行类型 relation_audit 或 recommend_profile')
      return true
    }
    if (operation === 'publish-memory-revision') {
      if (origin !== 'http://'+host || req.headers['sec-fetch-site'] !== 'same-origin') {
        json(res,403,{error:'请在星域网页修订记忆'})
        return true
      }
      json(res,200,submitMemoryRevision(service,await inputBody(128 * 1024)))
      return true
    }
    if (['reviews','review-detail','review-source','review-decision'].includes(operation)) {
      const panel = req.headers['sec-fetch-site']==='same-origin' && (!mutation || origin==='http://'+host)
      const input = mutation ? await inputBody() : args
      const handler = {reviews:reviewQueue,'review-detail':reviewDetail,'review-source':reviewSource,'review-decision':reviewDecision}[operation]
      json(res,200,handler(service,input,panel))
      return true
    }
    if (workspaceDecisions.has(operation)) {
      json(res, 200, service.workspaceCandidateDecision(workspaceDecisions.get(operation), await inputBody()))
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
    if (operation === 'search-history-remove' || operation === 'search-history-clear') {
      const input = await inputBody()
      if (operation === 'search-history-clear' && input.confirm !== true) throw new Error('清空需要明确确认')
      json(res, 200, { removed:operation === 'search-history-clear' ? history.clear() : Number(history.remove(input.id)) })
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
    if (operation === 'global-recall') {
      const query = args.query?.trim()
      if (!query || query.length > 2000) throw new Error('查询须为 1 至 2000 字')
      const limit = Math.max(1, Math.min(30, Math.trunc(Number(args.top_k) || 5)))
      const preferences = readRecallSettings(service)
      const intent = projectRecallIntent({ query, recent:args.recent ?? preferences.recent })
      if (args.as_of != null || intent.as_of) {
        throw new Error('按业务时点检索时请选择空间、项目或已绑定上下文')
      }
      const retrievalQuery = intent.query || query
      const plan = understandQuery(retrievalQuery)
      let query_analysis = querySummary(plan)
      const archiveLevel = args.scope === 'personal_knowledge' ? args.scope : undefined
      const empty = { unavailable:[], batches:[] }
      const archivesOnly = archiveLevel || plan.intent === 'source'
      const sourceVisible = service.sourceVisibility()
      const reliable = hit => (hit.match_quality ?? 0) >= 3
      const collect = retryStage => {
        const weak_retry = retryStage !== undefined
        const settings = { ...preferences,recent:intent.recent,weak_retry,retryStage }
        const ordinary = archivesOnly ? empty : service.database
          ? service.personalProfileRecall(retrievalQuery, limit, args.updated_after, settings)
          : service.ordinaryDiagram.recall({ ...graphConfig,workspaces:service.workspaces() },query,limit,plan)
        const business = archivesOnly ? empty : service.globalBusinessRecall(query,limit,args.updated_after,settings)
        const unavailable = [...business.unavailable,...ordinary.unavailable]
        const batches = [...business.batches,...ordinary.batches]
        try {
          batches.push(service.sourceArchive.recall(retrievalQuery,limit,archiveLevel,
            entry=>sourceVisible(entry) && matchesUpdate(args.updated_after,entry.updated_at ?? entry.confirmed_at),
            { bm25f:settings.bm25f,weakRetry:weak_retry,retryStage }))
        } catch { unavailable.push(archiveLevel ? '个人知识' : '资料原件') }
        return { batches,unavailable }
      }
      const initial = collect()
      const variants = preferences.weak_retry && !initial.batches.some(batch=>batch.hits.some(reliable))
        ? weakQueryVariants(plan) : []
      const attempts = []
      let results = initial
      let retried = new Set()
      for (const [stage,variant] of variants.entries()) {
        attempts.push(variant)
        results = collect(stage)
        retried = new Set(results.batches.flatMap(batch=>batch.retry_ids ?? []))
        if (retried.size) break
      }
      const { batches,unavailable } = results
      if (attempts.length) {
        const existing = new Set([
          ...initial.batches.flatMap(batch=>batch.hits.map(hit=>hit.id)),
          ...batches.flatMap(batch=>batch.retry_existing_ids ?? [])
        ])
        const added = [...retried].filter(id=>!existing.has(id)).length
        query_analysis = { ...query_analysis, ...(retried.size ? { intent:attempts.at(-1).intent } : {}),
          weak_retry:weakRetrySummary(attempts,retried.size,added) }
      }
      const arms = ['lexical', 'time', 'graph', 'profile']
      const signals = Object.fromEntries(arms.map(arm => [arm, new Map(batches.flatMap(batch =>
        batch.recall[arm].map(hit => [hit.id, hit])))]))
      const typePriority = hit => {
        if (plan.intent === 'definition') return {project:4, company:3}[hit.level] ??
          (hit.source_kind === 'published_wiki' ? 2 : 0)
        if (plan.intent === 'method') return hit.source_kind === 'published_wiki' ? 3 :
          hit.source_kind === 'chat_summary' ? 2 : 0
        return 0
      }
      // BM25F scores are local to each index. Merge by rank within each index instead of mixing the raw scores.
      const indexedPosition = hit => hit.lexical_position ?? Infinity
      const confirmed = hit => hit.confirmed_at ?? hit.updated_at ?? ''
      const ranked = batches.flatMap(batch => batch.hits).sort((a, b) =>
        Number(reliable(b)) - Number(reliable(a)) ||
        (preferences.bm25f ? Number((b.match_quality ?? 0)>=5)-Number((a.match_quality ?? 0)>=5) : 0) ||
        typePriority(b) - typePriority(a) ||
        (b.match_quality ?? 0) - (a.match_quality ?? 0) ||
        (intent.recent ? confirmed(b).localeCompare(confirmed(a)) : 0) ||
        (preferences.bm25f ? indexedPosition(a)-indexedPosition(b) : 0) || b.score - a.score || a.id.localeCompare(b.id))
      const seen = new Set()
      const hits = ranked.filter(hit => {
        if (seen.has(hit.id)) return false
        seen.add(hit.id)
        return true
      }).slice(0, limit)
      const related = new Map()
      if (preferences.graph && hits.some(reliable)) {
        const { items, relations } = service.database && plan.intent === 'definition'
          ? { items:hits,relations:service.relationsAmong(hits) } : service.catalogOverview(graphConfig,true)
        const byId = new Map(items.filter(item => (!archiveLevel || item.level === archiveLevel) &&
          matchesUpdate(args.updated_after,item.updated_at ?? item.confirmed_timestamp ?? item.confirmed_at))
          .map(item => [item.id, item]))
        const neighbours = new Map()
        for (const { from,to,type='related' } of relations) {
          if (!byId.has(from) || !byId.has(to)) continue
          for (const [origin,target] of [[from,to],[to,from]]) {
            if (!neighbours.has(origin)) neighbours.set(origin,[])
            neighbours.get(origin).push({ target,type })
          }
        }
        for (const seed of hits.filter(reliable).slice(0,5)) {
          const visited = new Set([seed.id])
          let frontier = [{ ids:[seed.id], types:[] }]
          for (let hop=1; hop<=preferences.graph_hops && frontier.length; hop++) {
            const next = []
            for (const route of frontier) for (const { target,type } of (neighbours.get(route.ids.at(-1)) ?? []).slice(0,16)) {
              if (visited.has(target)) continue
              visited.add(target)
              const other = byId.get(target)
              const graph_path = [...route.ids,target]
              const graph_edges = [...route.types,type]
              next.push({ ids:graph_path, types:graph_edges })
              if (signals.graph.has(target)) continue
              const reason = '关系关联：' + seed.title + '（' + hop + ' 跳） · ' + graph_edges.map(graphEdgeLabel).join(' → ')
              const supporting = (plan.intent === 'method' && other.source_kind === 'registered_source') ||
                (plan.intent === 'source' && other.source_kind === 'published_wiki')
              const existing = hits.some(hit=>hit.id===target)
              if (supporting && related.size < limit && !existing) related.set(target,{ ...other,reason })
              else if (existing || (hits.length < limit && plan.intent === 'general' && other.level !== 'ordinary')) {
                if (!existing) hits.push({ ...other,score:(seed.score ?? 0)*(0.3**hop),reason })
                signals.graph.set(target,{ id:target,reason,graph_path,graph_edges,
                  graph_titles:graph_path.map(id=>byId.get(id)?.title ?? id) })
              }
            }
            frontier = next
          }
        }
      }
      if (preferences.profiles && hits.some(hit => hit.level === 'ordinary' || hit.entry_type === 'profile')) {
        try {
          const personalIds = new Set(service.personalProfile().items.map(item => item.id))
          for (const hit of hits) {
            if (personalIds.has(hit.id)) hit.profile_kind = 'personal'
          }
        } catch { /* 画像登记暂不可读时仍返回关键词结果 */ }
      }
      for (const hit of hits) {
        if (preferences.profiles && hit.profile_kind) signals.profile.set(hit.id,{ id:hit.id,reason:'已标记用于画像' })
        if (!preferences.profiles) delete hit.profile_kind
        if (intent.recent && signals.lexical.has(hit.id) && confirmed(hit)) {
          signals.time.set(hit.id,{ id:hit.id,reason:'最近收录：' + confirmed(hit) })
        }
        delete hit.lexical_position
      }
      const recall = Object.fromEntries(arms.map(arm =>
        [arm, hits.flatMap(hit => signals[arm].has(hit.id) && (arm !== 'profile' || preferences.profiles) &&
          (arm !== 'graph' || preferences.graph) ? [signals[arm].get(hit.id)] : [])]))
      const recall_run = describeRecallRun(preferences,{ kind:archiveLevel ? 'personal' : 'global' },
        { intent,updated_after:args.updated_after,analysis:query_analysis })
      const profile_access = service.profileAccess({},hits)
      if (args.homepage_sample !== 'true') {
        history.record({ profile_access,profiles:service.captureApplicableProfiles(profile_access),operation, client, query, analysis:query_analysis, scope:{ kind:archiveLevel ? 'personal' : 'all' },
          options:{ mode:'hybrid', top_k:limit, ...(args.updated_after ? { updated_after:args.updated_after } : {}),
            ...(args.recent != null ? { recent:intent.recent } : {}) }, hits, recall, recall_run, unavailable })
      }
      json(res, 200, { hits, recall, recall_run, ...(profile_access.length ? {profile_access} : {}), unavailable, query_analysis, related_sources:[...related.values()] })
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
    const handlers = {
      workspaces: () => service.workspaces(),
      'list-profiles': () => listProfiles(service,args),
      'applicable-profiles': () => service.applicableProfiles(args),
      'applicable-profile-scopes': () => ({ items:service.applicableProfileScopes(args) }),
      'overview-profile': () => service.overviewProfile(args),
      search: () => service.search(args, client),
      'overview-search': () => service.overviewSearch(args, client),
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
        return { ...row,applicable_profiles:history.loadProfiles(row) }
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
      'catalog-source': () => service.memoryDocument(graphConfig,args),
      'memory-sources': () => {
        const {archive_id,files=[],evidence_refs=[],source_context_id,evidence_status} = service.memoryDocument(graphConfig,args)
        return {archive_id:archive_id ?? (args.id.startsWith('source-archive:') ? args.id : null),files,evidence_refs,source_context_id,evidence_status}
      },
      'memory-revisions': () => {
        if (args.edit==='true') return {draft:memoryRevisionDraft(service,args.id)}
        const result = readMemoryHistory(service,{id:args.id})
        return {...result,revisions:result.revisions.map(row=>({...row,revision_id:JSON.stringify([row.entry,row.track,row.version])}))}
      },
      'memory-revision': () => {
        let key
        try { key=JSON.parse(args.revision_id) } catch { throw new Error('修订编号无效') }
        if (!Array.isArray(key) || key.length!==3) throw new Error('修订编号无效')
        return readMemoryHistory(service,applyPathArguments(args,{entry:key[0],track:key[1],version:String(key[2])}))
      }
    }
    if (!Object.hasOwn(handlers, operation)) json(res, 404, { error: '未知项目记忆入口' })
    else json(res, 200, handlers[operation]())
  } catch (error) {
    if (res.headersSent) { res.destroy(); return true }
    json(res, error.httpStatus===403 ? 403 : (operation==='update-profile' && error.message.includes('已更新') ? 409 : 400), { error: error.code && !(error instanceof ModelFailure) ? '读取项目资料失败，请核对工作空间配置与本机文件' : error.message })
  }
  return true
}
