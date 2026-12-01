export const routes = {
  workspaces: [ 'GET', '/api/workspaces' ],
  projects: [ 'GET', '/api/workspaces/:workspace_id/project-bindings' ],
  'settings-projects': [ 'GET', '/api/workspaces/:workspace_id/projects' ],
  'settings-workspace': [ 'POST', '/api/workspaces' ],
  'settings-workspace-rename': [ 'POST', '/api/workspaces/:workspace_id/rename' ],
  'settings-project': [ 'POST', '/api/workspaces/:workspace_id/projects' ],
  'settings-project-rename': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/rename' ],
  'settings-auto-memory': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/automatic-memory' ],
  'settings-recall': [ 'GET,POST', '/api/settings/recall' ],
  'settings-backup': [ 'GET,POST', '/api/settings/memory-backup' ],
  'backup-inspect': [ 'POST', '/api/settings/memory-backup/inspect' ],
  'backup-initialize': [ 'POST', '/api/settings/memory-backup/initialize' ],
  'backup-run': [ 'POST', '/api/settings/memory-backup/run' ],
  'backup-restore-status': [ 'GET', '/api/settings/memory-backup/restore' ],
  'backup-restore-snapshots': [ 'POST', '/api/settings/memory-backup/restore/snapshots' ],
  'backup-restore-download': [ 'POST', '/api/settings/memory-backup/restore/download' ],
  'backup-restore-cancel': [ 'POST', '/api/settings/memory-backup/restore/cancel' ],
  'backup-restore-apply': [ 'POST', '/api/settings/memory-backup/restore/apply' ],
  'settings-behavior': [ 'GET,POST', '/api/settings/memory-behavior' ],
  'settings-relation-maintenance': [ 'GET,POST', '/api/settings/relation-maintenance' ],
  'settings-relation-ai': [ 'GET,POST', '/api/settings/relation-maintenance/ai' ],
  'settings-relation-inspector': [ 'GET,POST', '/api/settings/relation-maintenance/inspector' ],
  'relation-inspector-status': [ 'GET', '/api/inspections/status' ],
  'relation-inspector-claim': [ 'POST', '/api/inspections/claim' ],
  'relation-inspector-finish': [ 'POST', '/api/inspections/finish' ],
  'relation-maintenance-queue': [ 'GET', '/api/settings/relation-maintenance/queue' ],
  'audit-relations': [ 'POST', '/api/settings/relation-maintenance/audit' ],
  'settings-directories': [ 'GET', '/api/project-contexts/bindings' ],
  'settings-unbind': [ 'POST', '/api/project-contexts/unbind' ],
  'global-recall': [ 'GET', '/api/memories/search' ],
  'overview-search': [ 'GET', '/api/memories/search' ],
  search: [ 'GET', '/api/memories/search' ],
  'ordinary-recall': [ 'GET', '/api/memories/ordinary/search' ],
  profile: [ 'GET', '/api/project-contexts/profile' ],
  'set-project-profile': [ 'POST', '/api/project-contexts/profile' ],
  'applicable-profile-scopes': [ 'GET', '/api/project-contexts/applicable-profile-scopes' ],
  'create-authored-profile': [ 'POST', '/api/profiles' ],
  'update-authored-profile': [ 'POST', '/api/profiles/:profile_id' ],
  'authored-profile-revisions': [ 'GET', '/api/profiles/:profile_id/revisions' ],
  'applicable-profiles': [ 'GET', '/api/profiles/applicable' ],
  'workspace-profile': [ 'GET', '/api/workspaces/:workspace_id/profile' ],
  'set-workspace-profile': [ 'POST', '/api/workspaces/:workspace_id/profile' ],
  'personal-profile': [ 'GET', '/api/personal/profile' ],
  'save-personal-profile': [ 'POST', '/api/personal/profile' ],
  'create-managed-personal-profile': [ 'POST', '/api/personal/profile/entries' ],
  'personal-profile-revisions': [ 'GET', '/api/personal/profile/:profile_id/revisions' ],
  'revise-personal-profile': [ 'POST', '/api/personal/profile/:profile_id/revisions' ],
  'set-personal-analysis-profile': [ 'POST', '/api/personal/profile/analysis' ],
  'overview-profile': [ 'GET', '/api/memories/project-profile' ],
  source: [ 'GET', '/api/project-contexts/memory-source' ],
  graph: [ 'GET', '/api/project-contexts/graph' ],
  policy: [ 'GET', '/api/project-contexts/automatic-memory' ],
  authorize: [ 'POST', '/api/project-contexts/automatic-memory/authorize' ],
  revoke: [ 'POST', '/api/project-contexts/automatic-memory/revoke' ],
  candidates: [ 'GET', '/api/project-contexts/candidates' ],
  history: [ 'GET', '/api/project-contexts/memory-history' ],
  confirm: [ 'POST', '/api/project-contexts/candidates/confirm' ],
  'resolve-conflict': [ 'POST', '/api/project-contexts/candidates/resolve-conflict' ],
  'relation-pair': [ 'GET', '/api/project-contexts/relations/pair' ],
  'relation-advice': [ 'POST', '/api/project-contexts/relations/advice' ],
  'relation-ai-status': [ 'GET', '/api/project-contexts/relations/ai/status' ],
  'relation-ai-claim': [ 'POST', '/api/project-contexts/relations/ai/claim' ],
  'relation-ai-finish': [ 'POST', '/api/project-contexts/relations/ai/finish' ],
  propose: [ 'POST', '/api/project-contexts/candidates/propose' ],
  review: [ 'POST', '/api/project-contexts/candidates/review' ],
  promote: [ 'POST', '/api/project-contexts/candidates/publish' ],
  'project-type': [ 'POST', '/api/project-contexts/project-type' ],
  link: [ 'POST', '/api/project-contexts/project-links' ],
  capture: [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/captures' ],
  'import-project-knowledge': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/imports' ],
  'save-personal-memory': [ 'POST', '/api/personal/memories' ],
  'submit-project-note': [ 'POST', '/api/workspaces/:workspace_id/projects/:project_id/memory-candidates' ],
  'enqueue-profile-recommendations': [ 'POST', '/api/profile-recommendations/queue' ],
  'review-profile-recommendation': [ 'POST', '/api/profile-recommendations/:id/decision' ],
  'memory-review-queue': [ 'GET', '/api/memory-reviews' ],
  'memory-review-source': [ 'GET', '/api/memory-reviews/source' ],
  'memory-review-decision': [ 'POST', '/api/memory-reviews/:id/decisions' ],
  'workspace-candidates': [ 'GET', '/api/workspaces/:workspace_id/memory-candidates' ],
  'import-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates' ],
  'workspace-candidate-source': [ 'GET', '/api/workspaces/:workspace_id/memory-candidates/:id/source' ],
  'review-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates/:id/reviews' ],
  'publish-workspace-candidate': [ 'POST', '/api/workspaces/:workspace_id/memory-candidates/:id/publish' ],
  'archive-file': [ 'GET', '/api/sources/files' ],
  catalog: [ 'GET', '/api/memories' ],
  'memory-updates': [ 'GET', '/api/memories/updates' ],
  'catalog-source': [ 'GET', '/api/memories/source' ],
  'memory-revisions': [ 'GET', '/api/memories/revisions' ],
  'memory-relations': [ 'GET', '/api/memories/relations' ],
  'confirm-relation': [ 'POST', '/api/memories/relations/confirm' ],
  'relation-candidates': [ 'GET', '/api/memories/relations/maintenance/candidates' ],
  'relation-candidate': [ 'GET', '/api/memories/relations/maintenance/candidate' ],
  'review-relation-candidate': [ 'POST', '/api/memories/relations/maintenance/review' ],
  'relation-reason': [ 'POST', '/api/memories/relations/reason' ],
  diagram: [ 'GET', '/api/memories/diagram' ],
  'diagram-personal-source': [ 'GET', '/api/personal/memory-source' ],
  'search-history': [ 'GET', '/api/search-history' ],
  'search-history-entry': [ 'GET', '/api/search-history/entry' ],
  'search-history-remove': [ 'POST', '/api/search-history/remove' ],
  'search-history-clear': [ 'POST', '/api/search-history/clear' ],
  'search-history-rerun': [ 'POST', '/api/search-history/rerun' ],
  'recent-hit-queries': [ 'GET', '/api/search-history/recent-hits' ],
  'recall-queries': [ 'GET', '/api/search-history/suggestions' ],
  'homepage-summary': [ 'GET', '/api/home/summary' ],
  'homepage-recall': [ 'GET', '/api/home/latest-search' ],
}

export function memoryRequest(operation, values = {}, mutation = false, table = routes) {
  const params = { ...values }
  const [, template] = table[operation]
  const path = template.replace(/:(\w+)/g, (_, key) => {
    const value = params[key]
    if (!value) throw new Error('缺少接口路径参数 ' + key)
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
  operation, methods:methods.split(','), pattern:new RegExp('^' + template.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$')
}))

export function resolveMemoryRoute(pathname, method) {
  let allowed
  for (const route of compiled) {
    const match = route.pattern.exec(pathname)
    if (!match) continue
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
