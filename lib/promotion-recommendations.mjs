import {createHash,randomUUID} from 'node:crypto'

export const promotionTasks=['promote_workspace','promote_personal']
export const promotionSchema=`
  CREATE TABLE IF NOT EXISTS promotion_recommendations (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL,
    layer TEXT NOT NULL, snapshot TEXT NOT NULL, draft TEXT NOT NULL, created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', decided_at TEXT, published_id TEXT, decision_ref TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS promotion_scope ON promotion_recommendations(workspace_id,status,project_id);
`
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const bounded=(value,name,max)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max) throw new Error(name+'无效')
  return value.trim()
}
const revision=s=>hash([s.title,s.scope,s.definition,s.concept_key,s.targets,s.target_scope,s.sources,s.supplementary_sources,s.context_id])
const describe=s=>({id:s.id,project_id:s.project_id??'',title:s.title,scope:s.scope,body:s.definition.slice(0,6000),
  body_truncated:s.definition.length>6000})
const personalText=(...fields)=>{
  if(fields.some(v=>/\b(?:https?:|file:)|[a-z]:[/\\]|\\\\|\b(?:P\d+|C\d+)\b/i.test(v))) throw new Error('个人提炼须去除内部标识、路径和链接')
}
const normalizedTitle=s=>s?.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu,'') || ''
const versions=items=>items.map(s=>[s.id,revision(s)]).sort(([a],[b])=>a.localeCompare(b))

function sourceGroups(entries) {
  // A shared identifier or normalized title is a lead. The evidence still needs review.
  const parents=new Map(),byKey=new Map()
  const root=id=>{
    while(parents.get(id)!==id) { parents.set(id,parents.get(parents.get(id))); id=parents.get(id) }
    return id
  }
  for(const s of entries) {
    parents.set(s.id,s.id)
    for(const key of [s.concept_key && 'concept:'+s.concept_key,normalizedTitle(s.title) && 'title:'+normalizedTitle(s.title)].filter(Boolean)) {
      if(byKey.has(key)) parents.set(root(s.id),root(byKey.get(key)))
      else byKey.set(key,s.id)
    }
  }
  const groups=new Map()
  for(const s of entries) {
    const id=root(s.id)
    if(!groups.has(id)) groups.set(id,[])
    groups.get(id).push(s)
  }
  return groups.values()
}

const active=s=>s.status==='confirmed'&&!s.superseded_by

export class PromotionRecommendations {
  constructor(service) {
    this.service=service
    this.database=service.database
    this.db=this.database.db
  }

  material(workspace,task) {
    if(this.service.workspace(workspace).storage!=='native') throw new Error('升级仅适用于原生空间')
    const state=this.service.native.load(workspace)
    const maintenance=this.database.relationMaintenance
    const bindings=maintenance.aiBindings({workspaces:new Set([workspace])})
    const projectEligible=s=>Object.hasOwn(state.projects??{},s.project_id)&&(!s.context_id||
      bindings.some(b=>b.project_id===s.project_id&&b.context_id===s.context_id))
    const company=s=>this.service.native.isCurrentWorkspaceMemory(s,state,bindings)
    const entries=state.items.filter(s=>active(s)&&(task==='promote_workspace'?
      s.level==='project'&&projectEligible(s):s.level==='company'&&company(s)))
    return {state,entries,bindings}
  }

  queue({workspace_id,project_id,task_type,record_ids,since},at=Date.now()) {
    if(!promotionTasks.includes(task_type)) throw new Error('记忆升级类型无效')
    const m=this.database.relationMaintenance
    const policy=m.aiJobs.policy()
    if(!m.automation().enabled||!policy?.enabled) throw new Error('请先开启自动巡检和 AI 巡检')
    const material=this.material(workspace_id,task_type)
    const {state,entries}=material
    if(project_id&&!Object.hasOwn(state.projects??{},project_id)) throw new Error('请选择已登记项目')
    const changed=record_ids?new Set(record_ids):since?new Set(this.db.prepare(
      'SELECT record_id FROM memory_entries WHERE workspace_id=? AND julianday(updated_at)>=julianday(?)'
    ).all(workspace_id,new Date(since).toISOString()).map(r=>r.record_id)):null
    const accepted=new Set(this.db.prepare(`SELECT snapshot,draft,published_id FROM promotion_recommendations
      WHERE workspace_id=? AND layer=? AND status='confirmed'`).all(workspace_id,task_type==='promote_workspace'?'workspace':'personal')
      .map(r=>hash([JSON.parse(r.snapshot).sources,JSON.parse(r.draft).published_targets])))
    const targets=this.targetsFor(workspace_id,task_type,material)
    const batches=[]
    for(const rows of sourceGroups(entries)) {
      rows.sort((a,b)=>a.id.localeCompare(b.id))
      for(let i=0;i<rows.length;i+=8) {
        const portion=rows.slice(i,i+8)
        if(changed&&!portion.some(s=>changed.has(s.id))||project_id&&!portion.some(s=>s.project_id===project_id)) continue
        const scope={workspace_id,project_id:task_type==='promote_workspace'?portion[0].project_id:'',context_id:''}
        const sources=portion.map(s=>({id:s.id,revision:revision(s),project_id:task_type==='promote_workspace'?s.project_id:''}))
        const matched=versions(this.matchTargets(workspace_id,portion,targets))
        if(accepted.has(hash([sources,matched]))) continue
        const id='upgrade-'+hash([workspace_id,task_type,sources,matched])
        batches.push({scope,groups:[[{task:task_type,id,sources,target_versions:matched}]]})
      }
    }
    return {queued:m.aiJobs.enqueue(batches,at,policy.enabled_at)}
  }

  queueTargetChanges({workspace_id,task_type,record_ids},at=Date.now()) {
    if(!promotionTasks.includes(task_type)||!Array.isArray(record_ids)||!record_ids.length) throw new Error('目标变更范围无效')
    const ids=new Set(record_ids)
    const sourceGroups=new Map()
    const add=(workspace,sources)=>{
      if(!sourceGroups.has(workspace)) sourceGroups.set(workspace,new Set())
      for(const source of sources) sourceGroups.get(workspace).add(source.id)
    }
    if(task_type==='promote_workspace') {
      if(!workspace_id) throw new Error('请指定目标空间')
      const material=this.material(workspace_id,task_type)
      const changed=this.targetsFor(workspace_id,task_type,material).filter(s=>ids.has(s.id))
      add(workspace_id,material.entries.filter(s=>this.matchTargets(workspace_id,[s],changed).length))
    }
    // Re-evaluate only the original source workspaces of known target memories.
    const params=[task_type,JSON.stringify(record_ids)]
    const restrict=workspace_id?' AND workspace_id=?':''
    if(workspace_id) params.push(workspace_id)
    const jobs=this.db.prepare(`SELECT workspace_id,payload FROM relation_ai_jobs
      WHERE json_extract(payload,'$.task')=? AND EXISTS (SELECT 1 FROM json_each(payload,'$.target_versions') t
      WHERE json_extract(t.value,'$[0]') IN (SELECT value FROM json_each(?)))`+restrict).all(...params)
    for(const row of jobs) add(row.workspace_id,JSON.parse(row.payload).sources)
    const decided=this.db.prepare(`SELECT workspace_id,snapshot FROM promotion_recommendations
      WHERE status='confirmed' AND layer=? AND published_id IN (SELECT value FROM json_each(?))`+restrict)
      .all(task_type==='promote_workspace'?'workspace':'personal',...params.slice(1))
    for(const row of decided) add(row.workspace_id,JSON.parse(row.snapshot).sources)
    let queued=0
    for(const [workspace,records] of sourceGroups) if(records.size) {
      queued+=this.queue({workspace_id:workspace,task_type,record_ids:[...records]},at).queued
    }
    return {queued}
  }

  targetsFor(workspace,task,{state,bindings}) {
    if(task==='promote_workspace') return state.items.filter(s=>s.level==='company' && active(s) &&
      this.service.native.isCurrentWorkspaceMemory(s,state,bindings))
    return [...this.database.personalKnowledge(),...this.service.sourceArchive.entries()
      .filter(s=>s.level==='personal_knowledge').map(s=>({id:s.id,title:s.title,concept_key:s.source_id,scope:'个人知识',read_only:true}))]
  }

  matchTargets(workspace,sources,potential) {
    const concepts=new Set(sources.map(s=>s.concept_key).filter(Boolean))
    const titles=new Set(sources.map(s=>normalizedTitle(s.title)).filter(Boolean))
    return potential.filter(s=>concepts.has(s.concept_key)||titles.has(normalizedTitle(s.title))||
      s.promotion_key===hash([workspace,sources[0].concept_key])).map(s=>s.read_only?
        {...s,definition:this.service.sourceArchive.document(s.id).text}:s)
  }

  current(scope,job) {
    const material=this.material(scope.workspace_id,job.task)
    const sources=job.sources.map(ref=>material.entries.find(s=>s.id===ref.id&&revision(s)===ref.revision))
    if(sources.some(s=>!s)) return null
    const members=[...sourceGroups(material.entries)].find(group=>group.some(s=>s.id===sources[0].id))
      .sort((a,b)=>a.id.localeCompare(b.id))
    const offset=Math.floor(members.findIndex(s=>s.id===sources[0].id)/8)*8
    if(hash(members.slice(offset,offset+8).map(s=>s.id))!==hash(sources.map(s=>s.id))) return null
    const existing=this.matchTargets(scope.workspace_id,sources,this.targetsFor(scope.workspace_id,job.task,material))
    if(hash(job.target_versions)!==hash(versions(existing))) return null
    return {state:material.state,sources,existing}
  }

  conflict(scope,job,data,result) {
    if(!Array.isArray(result.quotes)||result.quotes.length!==2) throw new Error('差异关系需要两条来源原文')
    const rows=result.quotes.map(q=>data.sources.find(s=>s.id===q?.id))
    if(rows.some(s=>!s)||rows[0].id===rows[1].id) throw new Error('差异关系需要两个不同来源')
    const workspace=scope.workspace_id
    const resource=s=>'business:'+JSON.stringify([workspace,'native/'+s.id])
    const project=s=>job.task==='promote_workspace'?s.project_id:''
    const left={workspace_id:workspace,project_id:project(rows[0]),context_id:project(rows[0])?rows[0].context_id??'':''}
    const other={project_id:project(rows[1]),context_id:project(rows[1])?rows[1].context_id??'':''}
    const cross=left.project_id!==other.project_id||left.context_id!==other.context_id ? other : undefined
    const endpoints={...left,from:resource(rows[0]),to:resource(rows[1])}
    const m=this.database.relationMaintenance
    const pair=m.adviceContext(endpoints,cross)
    if(pair.existing?.automatic || pair.existing?.type==='difference') return {status:'done'}
    const candidate=m.draftAdvice({...endpoints,snapshot:pair.snapshot,task:pair.existing?'review_existing':'discover_existing',
      action:pair.existing?'replace':'add',type:'difference',reason:result.reason,
      quotes:{from:result.quotes[0].quote,to:result.quotes[1].quote}},pair)
    return {status:'done',candidate_id:m.log.recordAdvice(candidate).id}
  }

  claim(scope,job) {
    const data=this.current(scope,job)
    if(!data) return null
    const layer=job.task==='promote_workspace'?'workspace':'personal'
    return {target_layer:layer,sources:data.sources.map(describe),existing_targets:data.existing.map(describe),
      projects:layer==='workspace'?Object.entries(data.state.projects??{}).map(([id,p])=>({id,name:p.name})):[]}
  }

  finish(scope,job,input,at) {
    const data=this.current(scope,job)
    if(!data) return {status:'stale'}
    if(input.retry===true) return {status:'retry'}
    const result=input.result
    if(result?.skip===true) return {status:'done'}
    if(!result||typeof result!=='object') throw new Error('记忆升级结果无效')
    if(result.action==='conflict') return this.conflict(scope,job,data,result)
    const {sources,existing,state}=data
    const draft={}
    for(const [k,max] of Object.entries({title:160,scope:600,definition:12000,reason:1600,differences:1600})) {
      draft[k]=bounded(result[k],k,max)
    }
    if(!Array.isArray(result.quotes)||result.quotes.length!==sources.length) throw new Error('每条来源都须有原文')
    draft.sources=sources.map(s=>{
      const quote=bounded(result.quotes.find(q=>q?.id===s.id)?.quote,'来源原文',600)
      if(!s.definition.slice(0,6000).includes(quote)) throw new Error('来源原文须为连续摘录')
      return {...describe(s),quote}
    })
    if(existing.length) {
      const target=existing.find(s=>s.id===result.target_id)
      if(!target) throw new Error('已有上层记忆，请指定应修订的目标')
      draft.existing_target={...describe(target),revision:revision(target),read_only:Boolean(target.read_only)}
    } else if(result.target_id) throw new Error('指定的目标记忆不存在')
    const layer=job.task==='promote_workspace'?'workspace':'personal'
    if(layer==='workspace') {
      draft.targets=this.targets(state,result.targets)
      if(new Set(sources.map(s=>s.project_id)).size===1) {
        const authority=bounded(result.authority_quote,'单项目推广的权威依据原文',600)
        if(!sources.some(s=>s.scope?.includes(authority)||s.definition.slice(0,6000).includes(authority))) {
          throw new Error('权威依据须来自同一来源的适用范围或正文')
        }
        draft.authority_quote=authority
      }
    }
    else personalText(draft.title,draft.definition,draft.scope)
    this.db.prepare(`INSERT INTO promotion_recommendations
      (id,workspace_id,project_id,layer,snapshot,draft,created_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO NOTHING`).run(job.id,scope.workspace_id,scope.project_id,layer,JSON.stringify(job),
        JSON.stringify(draft),new Date(at).toISOString())
    return {status:'done',candidate_id:job.id}
  }

  targets(state,targets) {
    if(!Array.isArray(targets)||!targets.length||targets.some(id=>!Object.hasOwn(state.projects??{},id))) throw new Error('须选择有效的目标项目')
    return [...new Set(targets)]
  }

  fresh(row) {
    const data=this.current(row,JSON.parse(row.snapshot))
    if(!data) return null
    const target=JSON.parse(row.draft).existing_target
    if(target?!data.existing.some(s=>s.id===target.id&&revision(s)===target.revision):data.existing.length) return null
    return data
  }

  reviews(workspace,project_id,status,id=null) {
    if(!workspace||status==='review_failed') return []
    const {workspace_id,name}=workspace
    const rows=this.db.prepare(`SELECT * FROM promotion_recommendations WHERE workspace_id=? AND status=?
      AND (? IS NULL OR id=?) ORDER BY created_at DESC`).all(workspace_id,status==='superseded'?'pending':status,id,id)
    if(!rows.length) return []
    const state=this.service.native.load(workspace_id)
    const bindings=this.database.relationMaintenance.aiBindings({workspaces:new Set([workspace_id])})
    const allowed=source=>source && (source.level==='company'?this.service.native.isCurrentWorkspaceMemory(source,state,bindings):
      Object.hasOwn(state.projects??{},source.project_id) && (!source.context_id ||
        bindings.some(b=>b.project_id===source.project_id && b.context_id===source.context_id)))
    const index=new Map(state.items.map(source=>[source.id,source]))
    return rows.flatMap(row=>{
      let draft=JSON.parse(row.draft)
      if(project_id&&row.project_id!==project_id&&!draft.sources.some(s=>s.project_id===project_id)&&!draft.targets?.includes(project_id)) return []
      const data=row.status==='pending'?this.fresh(row):null
      const review_state=row.status==='pending'&&!data?'superseded':row.status
      if(review_state!==status) return []
      if(!draft.sources.every(ref=>allowed(index.get(ref.id)))) {
        draft={title:'来源超出当前可访问范围',scope:'',definition:'',sources:[],targets:[],reason:'来源不可访问',differences:''}
      }
      const projects=Object.entries(state.projects??{}).map(([id,p])=>({id,name:p.name}))
      const memoryId=(space,prefix,id)=>'business:'+JSON.stringify([space,prefix+'/'+id])
      const sources=draft.sources.map(s=>({...s,memory_id:memoryId(row.workspace_id,'native',s.id)}))
      const existing_target=draft.existing_target && {...draft.existing_target,memory_id:row.layer==='personal'?
        (draft.existing_target.read_only?draft.existing_target.id:memoryId('personal','personal',draft.existing_target.id)):memoryId(row.workspace_id,'native',draft.existing_target.id)}
      return [{...draft,sources,existing_target,id:row.id,kind:'promotion',level:row.layer,target_layer:row.layer,review_state,workspace_id,workspace_name:name,
        project_id:row.project_id,created_at:row.created_at,review_decided_at:row.decided_at,decision_ref:row.decision_ref,
        published_id:row.published_id,projects}]
    })
  }

  review(input,at=Date.now()) {
    return this.database.transaction(()=>{
      const row=this.db.prepare('SELECT * FROM promotion_recommendations WHERE id=? AND workspace_id=?').get(input.id,input.workspace_id)
      if(!row) throw new Error('找不到升级建议')
      if(!['PASS','FAIL'].includes(input.decision)) throw new Error('请选择通过或驳回')
      const status=input.decision==='PASS'?'confirmed':'rejected'
      if(row.status===status) return {id:row.id,review_state:status,published_id:row.published_id}
      if(row.status!=='pending') throw new Error('该升级建议已审核')
      const data=this.fresh(row)
      if(!data) throw new Error('升级来源或目标已变化，请重新巡检')
      const draft=JSON.parse(row.draft)
      const time=new Date(at).toISOString()
      let published=null
      if(status==='confirmed') {
        for(const [k,max] of Object.entries({title:160,scope:600,definition:12000})) {
          if(input[k]!==undefined) draft[k]=bounded(input[k],k,max)
        }
        const fields={title:draft.title,scope:draft.scope,definition:draft.definition}
        published=draft.existing_target?.id??randomUUID()
        const mode=input.update_mode??(draft.existing_target?'link':'create')
        if(draft.existing_target ? !['link','revise'].includes(mode) || mode==='revise' && draft.existing_target.read_only :
            mode!=='create') throw new Error('目标记忆不支持此发布方式')
        draft.update_mode=mode
        if(row.layer==='workspace') {
          draft.targets=this.targets(data.state,input.targets??draft.targets)
          const old=draft.existing_target?data.state.items.find(s=>s.id===published):null
          if(old && mode==='link') {
            old.supplementary_sources=[...new Set([...(old.supplementary_sources??[]),...data.sources.map(s=>s.id)])]
          } else {
            const updated={...old,...fields,id:published,level:'company',status:'confirmed',confirmed_at:time,
              targets:old && input.targets===undefined?old.targets:draft.targets,
              target_scope:old && input.targets===undefined?old.target_scope:'selected_projects',
              concept_key:old?.concept_key??data.sources[0].concept_key,context_id:old?.context_id??null,
              confirmation_ref:'记忆升级审核通过',submission_source:old?.submission_source??'inspection_promotion',
              publication_mode:old?.publication_mode??'confirmed_promotion',
              promotion_sources:[...new Set([...(old?.promotion_sources??[]),...data.sources.map(s=>s.id)])],
              sources:[...new Set([...(old?.sources??[]),...data.sources.map(s=>s.id)])]}
            if(old) Object.assign(old,updated)
            else data.state.items.push(updated)
          }
          this.service.native.save(row.workspace_id,data.state)
        } else {
          if(input.portable!==true) throw new Error('须明确授权跨公司保留')
          personalText(fields.title,fields.scope,fields.definition)
          const old=data.existing.find(s=>s.id===published)
          const updated={...old,...fields,id:published,level:'personal',
            concept_key:old?.concept_key??'method-'+published,confirmed_at:time,
            promotion_key:hash([row.workspace_id,data.sources[0].concept_key])}
          // Workspace evidence remains in the originating workspace's review trail.
          if(mode!=='link') this.database.putPersonalKnowledge(updated)
        }
        const task=JSON.parse(row.snapshot).task
        const material=this.material(row.workspace_id,task)
        draft.published_targets=versions(this.matchTargets(row.workspace_id,data.sources,this.targetsFor(row.workspace_id,task,material)))
      }
      this.db.prepare('UPDATE promotion_recommendations SET status=?,decided_at=?,published_id=?,decision_ref=?,draft=? WHERE id=?')
        .run(status,time,published,bounded(input.evidence_ref??(status==='rejected'?'网页驳回':'网页确认发布'),'审核依据',600),
          JSON.stringify(draft),row.id)
      return {id:row.id,review_state:status,published_id:published}
    })
  }
}
