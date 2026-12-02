import { createHash } from 'node:crypto'

export const profileRecommendationTask = 'recommend_profile'
export const profileRecommendationSchema = `
  CREATE TABLE IF NOT EXISTS profile_recommendations (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, context_id TEXT NOT NULL,
    path TEXT NOT NULL, source_revision TEXT NOT NULL, title TEXT NOT NULL,
    reason TEXT NOT NULL, quote TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected'))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS profile_recommendations_scope
    ON profile_recommendations(workspace_id,project_id,status,created_at);
`

export const profileRecommendationLayer = scope => scope.project_id ? 'project' : scope.workspace_id ? 'workspace' : 'personal'
const emptyScope = {workspace_id:'',project_id:'',context_id:''}

const maxExcerptSource = 12000
const validText = (value,limit) => typeof value === 'string' && value.trim() && value.length <= limit
const taskKey = (scope,item) => 'profile-' + createHash('sha256')
  .update(JSON.stringify([scope.workspace_id,scope.project_id,scope.context_id,item.path,item.source.revision])).digest('hex')

export class ProfileRecommendations {
  constructor(service) {
    this.service = service
    this.database = service.database
    this.db = this.database.db
  }

  scope(input) {
    if (input.scope !== undefined && input.layer !== undefined && input.scope !== input.layer) throw new Error('请核对画像推荐范围')
    const layer = input.scope ?? input.layer ?? 'project'
    if (layer==='project') {
      if (input.context_id === undefined) return {...this.service.projectProfileScope(input),context_id:''}
      if (typeof input.context_id!=='string' || !input.context_id.trim()) throw new Error('目录上下文无效')
      return this.database.relationMaintenance.aiScope(input)
    }
    if (input.project_id || input.context_id) throw new Error('请核对画像推荐范围')
    if (layer==='personal' && !input.workspace_id) return {...emptyScope}
    if (layer==='workspace' && input.workspace_id && this.service.workspace(input.workspace_id).storage==='native') {
      return {...emptyScope,workspace_id:input.workspace_id}
    }
    throw new Error('请核对画像推荐范围')
  }

  entries(scope) {
    const layer = profileRecommendationLayer(scope)
    if (layer==='personal') return this.service.personalMemoryProfileEntries()
    if (layer==='workspace') return this.service.workspaceProfile({workspace_id:scope.workspace_id,manage:true}).entries
      .filter(item=>!item.authored && item.source?.revision)
    if (scope.context_id && !this.database.relationMaintenance.aiScopeAvailable(scope)) {
      throw new Error('工作空间内缺少有效目录绑定')
    }
    return this.service.profile({...scope,manage:true}).entries.filter(item=>!item.authored &&
      (item.source_context_id ?? '')===scope.context_id && item.path?.startsWith('native/') && item.source?.revision)
  }

  eligible(scope) {
    const entries = this.entries(scope)
    const selectedConcepts = new Set(entries.filter(item=>item.selected).map(item=>item.concept_key).filter(Boolean))
    return entries.filter(item=>!item.selected && item.state==='eligible' && !selectedConcepts.has(item.concept_key) &&
      item.selected_snapshot?.revision !== item.source.revision)
  }

  queue(input,at=Date.now()) {
    const maintenance = this.database.relationMaintenance
    const policy = maintenance.aiJobs.policy()
    if (!maintenance.automation().enabled || !policy?.enabled) throw new Error('请先开启自动巡检和 AI 维护')
    const scope = this.scope(input)
    const wanted = input.record_ids ? new Set(input.record_ids) : null
    const matches = item => !wanted || wanted.has(item.path) ||
      wanted.has(item.path?.replace(/^(native|personal)\//,''))
    const scopes = [scope]
    if (scope.project_id && !scope.context_id && !input.exact_scope) {
      const projects=new Set([JSON.stringify([scope.workspace_id,scope.project_id])])
      scopes.push(...maintenance.aiBindings({projects}))
    }
    const batches = scopes.map(owner=>{
      const jobs=this.eligible(owner).filter(matches).map(item=>({
        task:profileRecommendationTask,id:taskKey(owner,item),path:item.path,source_revision:item.source.revision
      }))
      return {scope:owner,groups:wanted ? jobs.map(job=>[job]) : [jobs]}
    })
    const queued = maintenance.aiJobs.enqueue(batches,at,policy.enabled_at)
    return {queued}
  }

  current(scope,job,actionable=true) {
    try {
      const entries = actionable ? this.eligible(scope) : this.entries(scope)
      return entries.find(item=>item.path===job.path && item.source.revision===job.source_revision)
    } catch {
      // Revoked and moved bindings no longer grant access to the source.
      return undefined
    }
  }

  claim(scope,job) {
    const source = this.current(scope,job)
    if (!source) return null
    return {id:source.id,title:source.title,scope:source.scope,source_revision:job.source_revision,
      body:source.definition.slice(0,maxExcerptSource),body_truncated:source.definition.length>maxExcerptSource}
  }

  finish(scope,job,input,at) {
    const source = this.current(scope,job)
    if (!source) return {status:'stale'}
    if (input.retry===true) return {status:'retry'}
    const result = input.result
    if (!result || typeof result!=='object' || Array.isArray(result)) throw new Error('画像推荐结果无效')
    if (result.skip===true) return {status:'done'}
    if (!validText(result.reason,600)) throw new Error('请说明为什么这条规则值得提前加载')
    if (!validText(result.quote,600) || !source.definition.slice(0,maxExcerptSource).includes(result.quote.trim())) {
      throw new Error('依据必须是来源记忆中的连续原文')
    }
    this.db.prepare(`INSERT INTO profile_recommendations
      (id,workspace_id,project_id,context_id,path,source_revision,title,reason,quote,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(job.id,scope.workspace_id,scope.project_id,scope.context_id,
      job.path,job.source_revision,source.title,result.reason.trim(),result.quote.trim(),new Date(at).toISOString())
    return {status:'done',candidate_id:job.id}
  }

  reviews(workspace,projectId,status,id=null) {
    const {workspace_id='',name} = workspace ?? {}
    if (status==='review_failed') return []
    const projects = workspace_id ? this.database.businessMetadata(workspace_id).projects ?? {} : {}
    return this.db.prepare(`SELECT * FROM profile_recommendations
      WHERE workspace_id=? AND (? IS NULL OR project_id=?) AND status=? AND (? IS NULL OR id=?)`)
      .all(workspace_id,projectId ?? null,projectId ?? null,status==='superseded'?'pending':status,id,id).flatMap(row=>{
        const source = this.current(row,row,row.status==='pending')
        const review_state = row.status==='pending' && !source ? 'superseded' : row.status
        if (review_state!==status) return []
        const layer = profileRecommendationLayer(row)
        return [{id:row.id,kind:'profile',level:layer,profile_layer:layer,title:row.title,review_state,
          ...(workspace_id ? {workspace_id,workspace_name:name} : {}),
          ...(row.project_id ? {project_id:row.project_id,project_name:projects[row.project_id]?.name,
            context_id:row.context_id} : {}),
          created_at:row.created_at,review_decided_at:row.decided_at,
          ...(source ? {scope:source.scope,definition:source.definition,reason:row.reason,quote:row.quote,
            source_id:source.id,source_date:source.confirmed_timestamp ?? source.confirmed_at} : {})}]
      })
  }

  enable(row,source) {
    const {workspace_id,project_id,context_id,path,source_revision} = row
    const scope = {workspace_id,project_id,context_id}
    const selection = {id:source.id,enabled:true,expected_revision:source_revision,
      confirmation_ref:'在记忆审核确认 AI 画像推荐'}
    const layer = profileRecommendationLayer(row)
    if (layer==='personal') this.service.setPersonalProfile(selection)
    else if (layer==='workspace') this.service.setWorkspaceProfile({workspace_id,...selection})
    else this.service.setProjectProfile({...scope,path,...selection})
    const active = layer==='personal' ? this.service.personalProfile().items :
      layer==='workspace' ? this.service.workspaceProfile({workspace_id}).items : this.service.analysisProfile(scope).project
    if (!active.some(item=>item.id===source.id)) throw new Error('这条规则与已加载画像冲突，未启用')
  }

  review({workspace_id='',layer,id,decision},at=Date.now()) {
    if (!['PASS','FAIL'].includes(decision)) throw new Error('请选择启用或驳回')
    return this.database.transaction(()=>{
      const row = this.db.prepare('SELECT * FROM profile_recommendations WHERE workspace_id=? AND id=?').get(workspace_id,id)
      if (!row || (layer !== undefined && layer !== profileRecommendationLayer(row))) {
        throw new Error('找不到当前范围的画像推荐')
      }
      const status = decision==='PASS'?'confirmed':'rejected'
      if (row.status===status) return {id,review_state:status}
      if (row.status!=='pending') throw new Error('这条画像推荐已经审核')
      const source = this.current(row,row)
      if (!source) throw new Error('来源已变化或已经选用，请刷新审核列表')
      if (decision==='PASS') this.enable(row,source)
      this.db.prepare('UPDATE profile_recommendations SET status=?,decided_at=? WHERE id=?')
        .run(status,new Date(at).toISOString(),id)
      return {id,review_state:status}
    })
  }
}
