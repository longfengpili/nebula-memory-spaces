export const routes = {
  workspaces: [ 'GET', '/api/workspaces' ],
  bindings: [ 'GET', '/api/workspaces/:workspace_id/bindings' ],
  'settings-projects': [ 'GET', '/api/workspaces/:workspace_id/projects' ],
  'settings-workspace': [ 'POST', '/api/workspaces' ],
  'update-workspace': [ 'PATCH', '/api/workspaces/:workspace_id' ],
  'settings-project': [ 'POST', '/api/workspaces/:workspace_id/projects' ],
  'update-project': [ 'PATCH', '/api/workspaces/:workspace_id/projects/:project_id' ],
  'settings-auto-memory': [ 'GET,PATCH', '/api/workspaces/:workspace_id/projects/:project_id/settings/automatic-memory' ],
  'settings-recall': [ 'GET,PATCH', '/api/settings/recall' ],
  'settings-backup': [ 'GET,PATCH', '/api/settings/backup' ],
  'backup-inspect': [ 'POST', '/api/backups/directories/inspect' ],
  'backup-initialize': [ 'POST', '/api/backups/directories/initialize' ],
  'backup-run': [ 'POST', '/api/backups/runs' ],
  'backup-restore-status': [ 'GET', '/api/restores/status' ],
  'backup-restore-snapshots': [ 'POST', '/api/restores/snapshots' ],
  'backup-restore-download': [ 'POST', '/api/restores/downloads' ],
  'backup-restore-cancel': [ 'DELETE', '/api/restores/:id' ],
  'backup-restore-apply': [ 'POST', '/api/restores/:id/apply' ],
  'settings-smart-review': [ 'GET,PATCH', '/api/settings/smart-review' ],
  'settings-behavior': [ 'GET,PATCH', '/api/settings/memory-behavior' ],
  'settings-relation-maintenance': [ 'GET,PATCH', '/api/settings/inspections' ],
  'settings-relation-ai': [ 'GET,PATCH', '/api/settings/inspections/ai' ],
  'inspection-model-settings': [ 'GET,PATCH', '/api/settings/inspections/model' ],
  'directory-settings': [ 'GET,PATCH', '/api/settings/ai-directories' ],
  'directory-inspection': [ 'GET,POST', '/api/settings/ai-directories/inspections' ],
  'directory-content': [ 'GET,POST', '/api/settings/ai-directories/content' ],
  'wiki-index':['GET','/api/wiki/index'],
  'wiki-topic':['GET','/api/wiki/topics/:topic_id'],
  'manual-proof':['POST','/api/verification-requirements/:requirement_id/decisions'],
  'manual-targets':['GET','/api/verification-requirements/:requirement_id/sources'],
  'verification-receipt':['GET','/api/verification-receipts/:receipt_id'],
  'report-input':['POST','/api/memory-input-reports'],
  'validate-adoption':['POST','/api/memory-adoptions/validate'],
  'wiki-verify':['POST','/api/wiki/verify'],
  'directory-library': [ 'GET', '/api/settings/ai-directories/library' ],
  'project-directory-draft': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/directory-drafts' ],
  'inspection-model-probe': [ 'POST', '/api/inspections/model/probes' ],
  'inspection-model-runs': [ 'GET', '/api/inspections/model/runs' ],
  'create-inspection-model-run': [ 'POST', '/api/inspections/model/runs' ],
  'inspection-authorization': [ 'GET', '/api/inspections/authorization' ],
  'issue-inspection-authorization': [ 'POST', '/api/inspections/authorization' ],
  'revoke-inspection-authorization': [ 'DELETE', '/api/inspections/authorization' ],
  'relation-inspector-status': [ 'GET', '/api/inspections/queue' ],
  'relation-inspector-claim': [ 'POST', '/api/inspections/claims' ],
  'relation-inspector-finish': [ 'POST', '/api/inspections/tasks/:id/results' ],
  'inspection-findings': [ 'GET', '/api/inspections/findings' ],
  'create-inspection-run': [ 'POST', '/api/inspections/runs' ],
  'settings-unbind': [ 'DELETE', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id' ],
  'global-recall': [ 'GET', '/api/memories/search' ],
  'overview-search': [ 'GET', '/api/memories/search' ],
  search: [ 'GET', '/api/memories/search' ],
  'list-profiles': [ 'GET', '/api/profiles' ],
  'create-profile': [ 'POST', '/api/profiles' ],
  'applicable-profiles': [ 'GET', '/api/profiles/applicable' ],
  'update-profile': [ 'PATCH', '/api/profiles/:profile_id' ],
  'profile-revisions': [ 'GET', '/api/profiles/:profile_id/revisions' ],
  'convert-profile': [ 'POST', '/api/profiles/:profile_id/memory-conversions' ],
  'applicable-profile-scopes': [ 'GET', '/api/profiles/scopes' ],
  'overview-profile': [ 'GET', '/api/profiles/overview' ],
  graph: [ 'GET', '/api/graph' ],
  policy: [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization' ],
  authorize: [ 'PUT', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization' ],
  revoke: [ 'DELETE', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization' ],
  candidates: [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates' ],
  history: [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/memory-history' ],
  'relation-pair': [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/relations/pair' ],
  'relation-advice': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/relations/advice' ],
  'relation-ai-status': [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/queue' ],
  'relation-ai-claim': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/claims' ],
  'relation-ai-finish': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/tasks/:id/results' ],
  propose: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/proposals' ],
  review: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates/:id/reviews' ],
  promote: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates/:id/publications' ],
  link: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/links' ],
  'capture-receipt': [ 'GET', '/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/captures/:kind/:task_id' ],
  capture: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/captures' ],
  'import-project-knowledge': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/imports' ],
  'compare-memory-candidate': [ 'POST', '/api/memories/comparisons' ],
  'save-personal-memory': [ 'POST', '/api/memories' ],
  'submit-project-note': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/memory-candidates' ],
  reviews: [ 'GET', '/api/reviews' ],
  'review-detail': [ 'GET', '/api/reviews/:review_id' ],
  'review-source': [ 'GET', '/api/reviews/:review_id/source' ],
  'review-decision': [ 'POST', '/api/reviews/:review_id/decisions' ],
  'workspace-candidates': [ 'GET', '/api/workspaces/:workspace_id/memory-candidates' ],
  'import-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates' ],
  'workspace-candidate-source': [ 'GET', '/api/workspaces/:workspace_id/memory-candidates/:id/source' ],
  'review-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates/:id/reviews' ],
  'publish-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates/:id/publish' ],
  'archive-file': [ 'GET', '/api/sources/:archive_id/files/:file' ],
  'legacy-archive-file': [ 'GET', '/api/sources/files' ],
  catalog: [ 'GET', '/api/memories' ],
  'memory-updates': [ 'GET', '/api/memories/updates' ],
  'catalog-source': [ 'GET', '/api/memories/:id' ],
  'memory-merge': [ 'GET,POST', '/api/memories/:id/merge-candidates' ],
  'memory-description': [ 'PATCH', '/api/memories/:id/description' ],
  'memory-ranking': [ 'PATCH', '/api/memories/:id/ranking' ],
  'memory-sources': [ 'GET', '/api/memories/:id/sources' ],
  'memory-revisions': [ 'GET', '/api/memories/:id/revisions' ],
  'publish-memory-revision': [ 'POST', '/api/memories/:id/revisions' ],
  'memory-revision': [ 'GET', '/api/memories/:id/revisions/:revision_id' ],
  'memory-relations': [ 'GET', '/api/memories/:id/relations' ],
  'confirm-relation': [ 'POST', '/api/relations' ],
  'relation-reason': [ 'POST', '/api/relations/:relation_id/annotations' ],
  'search-history': [ 'GET', '/api/search-history' ],
  'search-history-entry': [ 'GET', '/api/search-history/:id' ],
  'search-history-evidence': [ 'POST', '/api/search-history/:id/evidence' ],
  'search-history-remove': [ 'DELETE', '/api/search-history/:id' ],
  'search-history-clear': [ 'DELETE', '/api/search-history' ],
  'search-history-gap': [ 'POST', '/api/search-history/:id/gap' ],
  'search-history-rerun': [ 'POST', '/api/search-history/:id/reruns' ],
  'recent-hit-queries': [ 'GET', '/api/search-history/recent-hits' ],
  'recall-queries': [ 'GET', '/api/search-history/suggestions' ],
  'homepage-delivery': [ 'GET', '/api/home/delivery' ],
  'homepage-summary': [ 'GET', '/api/home/summary' ],
  'homepage-recall': [ 'GET', '/api/home/latest-search' ],
}

export function isInspectionCredentialRoute(req, pathname) {
  const instance=req.headers['x-nebula-inspector-instance']
  return typeof instance==='string' && /^[a-f0-9]{64}$/.test(instance) &&
    resolveMemoryRoute(pathname,req.method)?.operation?.startsWith('relation-inspector-')
}

export function memoryRequest(operation, values = {}, mutation = false, table = routes) {
  const params = { ...values }
  const [, template] = table[operation]
  const path = template.replace(/:(\w+)/g, (_, key) => {
    const value = params[key]
    if (value == null || value === '') throw new Error('缺少接口路径参数 ' + key)
    delete params[key]
    return encodeURIComponent(value)
  })
  if (mutation) return path
  if (operation === 'global-recall') params.scope = params.scope === 'personal_knowledge' ? 'personal' : 'global'
  if (operation === 'overview-search') params.scope = params.project_id ? 'project' : 'workspace'
  if (operation === 'search') params.scope = 'context'
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null)).toString()
  return query ? path + '?' + query : path
}

const compiled = Object.entries(routes).map(([operation, [methods, template]]) => ({
  operation, methods:methods.split(','), template, variables:(template.match(/:\w+/g) ?? []).length, pattern:new RegExp('^' + template.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$')
})).sort((left, right) => left.variables - right.variables)

export function resolveMemoryRoute(pathname, method) {
  let allowed
  for (const route of compiled) {
    const match = route.pattern.exec(pathname)
    if (!match) continue
    if (allowed && allowed.template !== route.template) break
    allowed ??= route
    if (!route.methods.includes(method)) continue
    return { operation:route.operation, pathArgs:Object.fromEntries(Object.entries(match.groups ?? {})
      .map(([key, value]) => [key, decodeURIComponent(value)])) }
  }
  return allowed ? { methodMismatch:true } : null
}

export function applyPathArguments(input, pathArgs) {
  for (const [key, value] of Object.entries(pathArgs)) {
    if (Object.hasOwn(input, key) && input[key] !== value) throw new Error('路径与请求内容的范围不一致')
  }
  return { ...input, ...pathArgs }
}

export function selectMemorySearch(args) {
  const { scope, workspace_id, project_id, context_id } = args
  const levels = {
    global:[false,false,false], personal:[false,false,false],
    workspace:[true,false,false], project:[true,true,false], context:[true,true,true]
  }
  if (!Object.hasOwn(levels, scope) ||
      [workspace_id, project_id, context_id].some((value, index) => Boolean(value) !== levels[scope][index])) {
    throw new Error('请明确指定检索范围及对应的空间、项目或目录上下文')
  }
  const operation = scope === 'context' ? 'search'
    : scope === 'workspace' || scope === 'project' ? 'overview-search' : 'global-recall'
  return { operation, args:{ ...args, scope:scope === 'personal' ? 'personal_knowledge' : undefined } }
}

export function memoryMethod(operation, mutation = false, table = routes) {
  const methods = table[operation][0].split(',')
  const method = mutation ? methods.find(value => value !== 'GET') : methods.find(value => value === 'GET')
  if (!method) throw new Error('请求方法未登记：' + operation)
  return method
}

export function memoryApiBrowserScript() {
  return 'globalThis.nebulaMemoryRequest = (() => { const routes = ' + JSON.stringify(routes) +
    '; globalThis.nebulaMemoryMethod = ' + memoryMethod.toString() + '; return ' + memoryRequest.toString() + '; })();'
}
