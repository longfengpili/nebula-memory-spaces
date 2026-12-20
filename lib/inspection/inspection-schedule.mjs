// Persist a stable cursor for each task so a restart resumes the current scan.
const week = 7 * 24 * 60 * 60 * 1000
const sourceTasks = new Set(['recommend_profile','promote_workspace','promote_personal'])

function groupSourcesByScope(rows) {
  const groups = new Map()
  for (const row of rows) {
    const scope = {scope:row.owner_level}
    if (row.workspace_id) scope.workspace_id = row.workspace_id
    if (row.project_id) scope.project_id = row.project_id
    if (row.context_id) scope.context_id = row.context_id
    const key = JSON.stringify(scope)
    if (!groups.has(key)) groups.set(key,{...scope,record_ids:[]})
    groups.get(key).record_ids.push(row.record_id)
  }
  return groups
}

export function scheduleInspectionSources(service, capabilities, since, at = Date.now(), limit = 16) {
  const db = service.database.db
  db.exec(`CREATE TABLE IF NOT EXISTS inspection_source_cursors (
    task TEXT PRIMARY KEY, floor TEXT NOT NULL, stamp TEXT NOT NULL, last_id TEXT NOT NULL, cycle INTEGER NOT NULL
  ) STRICT`)
  const floor = since == null ? '' : new Date(since).toISOString()
  const save = db.prepare('INSERT OR REPLACE INTO inspection_source_cursors VALUES(?,?,?,?,?)')
  const scans = capabilities.filter(task => sourceTasks.has(task)).flatMap(task =>
    task==='recommend_profile' ? [{task,target:false}] : [{task,target:false},{task,target:true}])
  for (const {task,target} of scans) {
    const key = target ? task+'-target' : task
    let cursor = db.prepare('SELECT * FROM inspection_source_cursors WHERE task=?').get(key)
    if (!cursor || cursor.floor !== floor || at - cursor.cycle >= week) {
      cursor = { stamp:floor, last_id:'', cycle:at }
    }
    const level = task === 'promote_workspace' ? (target ? 'workspace' : 'project') :
      task === 'promote_personal' ? (target ? 'personal' : 'workspace') : null
    const rows = db.prepare(`SELECT * FROM (
      SELECT entry_id AS id,record_id,owner_level,workspace_id,project_id,context_id,coalesce(updated_at,'') AS stamp
      FROM memory_entries WHERE status='published' AND entry_type='memory' AND (? IS NULL OR owner_level=?)
      UNION ALL
      SELECT 'source-archive:'||id||':'||version,'source-archive:'||id||':'||version,'personal',NULL,NULL,NULL,updated_at
      FROM source_archives WHERE ? IS NULL AND scope_json IS NULL AND id NOT LIKE 'D%'
        AND CASE WHEN json_valid(provenance_json) THEN json_extract(provenance_json,'$.kind') END='published_wiki'
    ) WHERE (stamp,id)>(?,?) AND stamp<=? ORDER BY stamp,id LIMIT ?`)
      .all(level,level,level,cursor.stamp,cursor.last_id,new Date(at).toISOString(),limit)
    const groups = groupSourcesByScope(rows)
    for (const input of groups.values()) {
      if (input.context_id && !service.database.relationMaintenance.aiScopeAvailable(input)) continue
      if (task==='recommend_profile') service.profileRecommendations.queue({...input,exact_scope:true},at)
      else if (target) service.promotionRecommendations.queueTargetChanges({...input,task_type:task},at)
      else service.promotionRecommendations.queue({...input,task_type:task},at)
    }
    const last = rows.at(-1)
    if (last) save.run(key,floor,last.stamp,last.id,cursor.cycle)
  }
}
