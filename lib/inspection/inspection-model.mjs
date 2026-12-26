import {background,blockReason,featureOf,policyDefaults,patchPolicy} from './ai-policy.mjs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from '../node-sqlite.mjs'
import { checkScope, endpoint, localEndpoint, modelRequest, ModelCredentials, taskCapabilities } from './inspection-model-provider.mjs'

const defaults={policy:policyDefaults,enabled:false,capture_comparison:false,base_url:'',model:'',daily_limit:0,include_backlog:false,
  relations:true,profiles:true,project_upgrades:true,personal_upgrades:false,
  scopes:{all:true,personal:false,workspaces:[],projects:[]},started_at:null,key_id:null}
const flags=['enabled','capture_comparison','include_backlog','relations','profiles','project_upgrades','personal_upgrades']
const settingsKey='inspection-model'
const modelConfigured = ({base_url,model},hasKey) => Boolean(base_url && model && (localEndpoint(base_url) || hasKey))
const schema=`
  CREATE TABLE IF NOT EXISTS app_settings (
    kind TEXT NOT NULL CHECK(kind IN ('settings','recall-settings')),key TEXT NOT NULL,
    value TEXT NOT NULL CHECK(json_valid(value)),PRIMARY KEY(kind,key)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS inspection_model_control (
    id INTEGER PRIMARY KEY CHECK(id=1), lock_id TEXT, lock_until INTEGER,
    paused_reason TEXT, next_request INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT OR IGNORE INTO inspection_model_control(id) VALUES(1);
  CREATE TABLE IF NOT EXISTS inspection_model_runs (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL,job_id TEXT NOT NULL,task TEXT NOT NULL,
    model TEXT NOT NULL,status TEXT NOT NULL,message TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS inspection_model_runs_at ON inspection_model_runs(at);
`
function scopes(input) {
  if (!input || typeof input.all!=='boolean' || typeof input.personal!=='boolean' ||
      !Array.isArray(input.workspaces) || !Array.isArray(input.projects)) throw new Error('巡检范围格式无效')
  const valid=id=>typeof id==='string' && id.length>0 && id.length<=256
  if (!input.workspaces.every(valid) || !input.projects.every(project=>project && valid(project.workspace_id) && valid(project.project_id))) throw new Error('巡检范围标识无效')
  return {all:input.all,personal:input.personal,workspaces:[...new Set(input.workspaces)],
    projects:input.projects.map(({workspace_id,project_id})=>({workspace_id,project_id}))}
}
const memoryTasks=['match_new','discover_existing','review_existing','recommend_profile','promote_workspace','promote_personal']
const runSourceSql=`CASE
  WHEN task IN ('directory_inspect','directory_review','directory_reconcile','project_directory','directory_wiki') THEN 'directory'
  WHEN task IN ('recall_judge','recall_select','recall_verify') THEN 'recall'
  WHEN task='recall_describe' THEN 'description'
  WHEN task='capture_comparison' THEN 'capture'
  WHEN task IN (${memoryTasks.map(task=>"'"+task+"'").join(',')}) THEN 'memory'
  ELSE 'other' END`
const memoryTaskSql=memoryTasks.map(task=>"'"+task+"'").join(',')
function midnight(at) {const date=new Date(at);date.setHours(0,0,0,0);return date.getTime()}

export class InspectionModel {
  constructor({dataRoot,secretRoot,claim,finish,clock=Date.now,fetchImpl=fetch}) {
    this.file=path.join(dataRoot,'nebula.sqlite3')
    this.credentials=new ModelCredentials(dataRoot,secretRoot)
    this.claim=claim
    this.finish=finish
    this.clock=clock
    this.fetchImpl=fetchImpl
    this.pending=null
    this.suspended=false
    this.requests=new Set()
    this.probes=new Set()
    this.comparisons=new Set()
  }

  db(action,write=false) {
    const db=new DatabaseSync(this.file)
    try {
      db.exec('PRAGMA busy_timeout=3000')
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='inspection_model_runs'").get()) db.exec(schema)
      if (write) db.exec('BEGIN IMMEDIATE')
      const result=action(db)
      if (write) db.exec('COMMIT')
      return result
    } finally {db.close()}
  }

  stored(db) {
    const row=db.prepare("SELECT value FROM app_settings WHERE kind='settings' AND key=?").get(settingsKey)
    return {...defaults,...(row ? JSON.parse(row.value) : {})}
  }

  settings() {
    const {key_id,...values}=this.db(db=>this.stored(db))
    const has_key=this.credentials.has(key_id,values.base_url)
    return {...values,has_key,model_configured:modelConfigured(values,has_key),key_persistence:this.credentials.persistence}
  }

  configure(patch) {
    if (!patch || typeof patch!=='object' || Array.isArray(patch) ||
        Object.keys(patch).some(key=>![...flags,'model','base_url','daily_limit','api_key','clear_key','scopes','policy'].includes(key))) throw new Error('巡检模型配置无效')
    for (const key of [...flags,'clear_key']) if (key in patch && typeof patch[key]!=='boolean') throw new Error('巡检开关必须为布尔值')
    if ('model' in patch && (typeof patch.model!=='string' || patch.model.length>200)) throw new Error('模型名称无效')
    if ('daily_limit' in patch && (!Number.isInteger(patch.daily_limit) || patch.daily_limit<0 || patch.daily_limit>9999)) throw new Error('每日调用上限应为 0 至 9999 的整数')
    if ('api_key' in patch && (typeof patch.api_key!=='string' || patch.api_key.length>8192 || /[\r\n]/.test(patch.api_key))) throw new Error('API Key 无效')
    const key=patch.api_key?.trim()
    if (key && patch.clear_key) throw new Error('不能同时清除和写入 API Key')
    let previous,newCredential
    try {
      this.db(db=>{
        const old=this.stored(db), next={...old}
        previous=old
        if('policy' in patch)next.policy=patchPolicy(old.policy,patch.policy)
        if(next.policy.enhance&&!old.policy.enhance)next.enhance_since=this.clock()
        for (const field of [...flags,'daily_limit']) if (field in patch) next[field]=patch[field]
        if ('model' in patch) next.model=patch.model.trim()
        if ('base_url' in patch) next.base_url=endpoint(patch.base_url)
        if ('scopes' in patch) next.scopes=scopes(patch.scopes)
        const endpointChanged=next.base_url!==old.base_url
        if (endpointChanged || patch.clear_key) next.key_id=null
        if (key) {
          if (!next.base_url) throw new Error('请先填写模型服务地址')
          next.key_id=this.credentials.save(next.base_url,key)
          newCredential=next
        }
        const available=modelConfigured(next,this.credentials.has(next.key_id,next.base_url))
        if (!available && (patch.enabled===true || patch.capture_comparison===true || patch.policy?.enhance===true)) throw new Error('启用前请设置模型地址、名称和远程服务的 API Key')
        if (!available) {
          next.policy={...next.policy,enhance:false}
          next.enabled=false
          next.capture_comparison=false
        }
        if (next.enabled && next.started_at===null) next.started_at=this.clock()
        db.prepare("INSERT INTO app_settings VALUES('settings',?,?) ON CONFLICT(kind,key) DO UPDATE SET value=excluded.value")
          .run(settingsKey,JSON.stringify(next))
        if (key || endpointChanged || patch.clear_key) db.exec('UPDATE inspection_model_control SET paused_reason=NULL,next_request=0 WHERE id=1')
      },true)
    } catch (error) {
      if (newCredential) this.credentials.forget(newCredential.key_id,newCredential.base_url)
      throw error
    }
    if (key || patch.clear_key || ('base_url' in patch && previous.base_url!==endpoint(patch.base_url))) {
      this.credentials.forget(previous.key_id,previous.base_url)
    }
    for (const controller of this.requests) controller.abort()
    return this.settings()
  }

  status(source) {
    if (source && !['memory','directory','recall','capture','description','other'].includes(source)) throw new Error('模型调用来源无效')
    return this.db(db=>{
      const config=this.stored(db), at=this.clock()
      const {paused_reason,next_request,lock_until}=db.prepare('SELECT * FROM inspection_model_control WHERE id=1').get()
      const recent=db.prepare(`SELECT at,job_id,task,model,status,message,${runSourceSql} AS source
        FROM inspection_model_runs WHERE ? IS NULL OR ${runSourceSql}=? ORDER BY id DESC LIMIT 30`)
        .all(source ?? null,source ?? null)
        .map(row=>({...row,at:new Date(row.at).toISOString(),executor:'builtin'}))
      const counts={suggested:0,skipped:0,failed:0,stale:0}
      for (const row of db.prepare(`SELECT status,count(*) AS n FROM inspection_model_runs
        WHERE task IN (${memoryTaskSql}) GROUP BY status`).all()) {
        if (Object.hasOwn(counts,row.status)) counts[row.status]=row.n
      }
      const dailyBySource={memory:0,directory:0,recall:0,capture:0,other:0}
      for (const row of db.prepare(`SELECT ${runSourceSql} AS source,count(*) AS n
        FROM inspection_model_runs WHERE at>=? AND at<=? GROUP BY source`).all(midnight(at),at)) {
        dailyBySource[row.source]=row.n
      }
      const daily_calls=Object.values(dailyBySource).reduce((a,b)=>a+b,0)
      const missingKey=config.enabled && !localEndpoint(config.base_url) && !this.credentials.has(config.key_id,config.base_url)
      return {usage:this.usage(db,at),recent,counts,daily_calls,daily_limit:config.daily_limit,daily_by_source:dailyBySource,remaining:config.daily_limit===0 ? null : Math.max(0,config.daily_limit-daily_calls),
        paused_reason:missingKey ? '本机缺少模型凭据，请重新输入 API Key' : paused_reason ?? (next_request>at?'模型服务限流，稍后自动重试':null),running:lock_until>at}
    })
  }

  usage(db,at) {
    const result={total:0}
    for(const {task,n,auto} of db.prepare("SELECT task,count(*) n,job_id LIKE 'enhance/%' auto FROM inspection_model_runs WHERE at>=? AND at<=? GROUP BY task,auto").all(midnight(at),at)){
      const name=auto?'enhance':task==='recall_describe'?'manual_description':featureOf(task)
      result[name]=(result[name]??0)+n
      result.total+=n
    }
    return result
  }

  calls(db,at) {
    return db.prepare('SELECT count(*) AS n FROM inspection_model_runs WHERE at>=? AND at<=?').get(midnight(at),at).n
  }

  async request(config,job,timeout=45000,onDispatch) {
    if (this.suspended || config.policy.pause_all) throw new Error('巡检执行器已暂停')
    const controller=new AbortController()
    this.requests.add(controller)
    try {
      const key=this.credentials.get(config.key_id,config.base_url)
      if (!config.base_url || !config.model || (!key && !localEndpoint(config.base_url))) throw new Error('请先设置模型地址、名称和远程服务的 API Key')
      const fetchImpl=onDispatch ? (...args)=>{ onDispatch(); return this.fetchImpl(...args) } : this.fetchImpl
      return await modelRequest({settings:config,key,job,fetchImpl,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(timeout)])})
    } finally {this.requests.delete(controller)}
  }

  probe() {
    if (this.probes.size) throw new Error('正在测试模型连接')
    const pending=this.request(this.db(db=>this.stored(db)),null).then(reply=>{
      this.db(db=>db.exec('UPDATE inspection_model_control SET paused_reason=NULL,next_request=0 WHERE id=1'))
      return reply
    }).finally(()=>this.probes.delete(pending))
    this.probes.add(pending)
    return pending
  }

  compareCapture(job) {
    const pending=this.executeCaptureComparison(job).finally(()=>this.comparisons.delete(pending))
    this.comparisons.add(pending)
    return pending
  }

  directoryBatch(job) {
    if (!['project_directory','directory_wiki'].includes(job.task)) throw new Error('目录任务类型无效')
    const pending=this.executeInteractive(job,true).finally(()=>this.comparisons.delete(pending))
    this.comparisons.add(pending)
    return pending
  }

  recallEvidence(job,onDispatch) {
    if (!['recall_describe','recall_judge','recall_select','recall_verify','directory_inspect','directory_review','directory_reconcile'].includes(job.task)) throw new Error('未知召回任务')
    const pending=this.executeInteractive(job,true,onDispatch).finally(()=>this.comparisons.delete(pending))
    this.comparisons.add(pending)
    return pending
  }

  async executeCaptureComparison(job) { return this.executeInteractive(job,false) }

  async executeInteractive(job,directory,onDispatch) {
    const {config,status,record}=this.db(db=>{
      const config=this.stored(db)
      const reason=blockReason(config,featureOf(job.task),!!background.getStore(),this.usage(db,this.clock()))
      if(reason)return {status:reason}
      if (!directory && !config.capture_comparison) return {status:'disabled'}
      if (!checkScope(job,config.scopes)) return {status:'out_of_scope'}
      const at=this.clock(), ctl=db.prepare('SELECT * FROM inspection_model_control WHERE id=1').get()
      if (this.suspended || ctl.paused_reason || ctl.next_request>at ||
          !modelConfigured(config,this.credentials.has(config.key_id,config.base_url))) return {status:'paused'}
      if (config.daily_limit>0 && this.calls(db,at)>=config.daily_limit) return {status:'budget'}
      if (this.comparisons.size) return {status:'busy'}
      const record=db.prepare("INSERT INTO inspection_model_runs(at,job_id,task,model,status) VALUES(?,?,?,?,'running')")
        .run(at,job.id,job.task,config.model).lastInsertRowid
      return {config,record}
    },true)
    if (status) return {status}
    try {
      const reply=await this.request(config,job,job.task.startsWith('recall_') ? 20000 : directory ? 60000 : 8000,onDispatch)
      if (this.suspended || JSON.stringify(this.db(db=>this.stored(db)))!==JSON.stringify(config)) throw new Error('模型配置已变更')
      // Counts for background advice remain separate from interactive comparison results.
      const inspection=['directory_inspect','directory_review','directory_reconcile'].includes(job.task)
      this.db(db=>db.prepare("UPDATE inspection_model_runs SET status=? WHERE id=?").run(inspection || job.task.startsWith('recall_') ? 'evaluated' : directory ? 'drafted' : 'compared',record))
      return {status:'ok',reply,...(inspection ? {record_id:record} : {})}
    } catch (error) {
      this.db(db=>{
        if (error.code==='authorization') db.prepare('UPDATE inspection_model_control SET paused_reason=? WHERE id=1')
          .run('模型认证失败，请更新凭据或测试连接')
        if (error.code==='rate_limit') db.prepare('UPDATE inspection_model_control SET next_request=? WHERE id=1').run(this.clock()+60000)
        db.prepare('UPDATE inspection_model_runs SET status=?,message=? WHERE id=?')
          .run(directory?'draft_failed':'comparison_failed',directory?'目录模型调用未完成':'模型调用未完成，已按本地规则处理',record)
      },true)
      return {status:'failed'}
    }
  }

  directoryValidationFailed(record,detail) {
    this.db(db=>db.prepare("UPDATE inspection_model_runs SET status='validation_failed',message=? WHERE id=? AND task IN ('directory_inspect','directory_review','directory_reconcile')")
      .run(detail,record),true)
  }

  async stop() {
    this.suspended=true
    for (const controller of this.requests) controller.abort()
    await Promise.allSettled([...this.probes,...this.comparisons,this.pending].filter(Boolean))
  }

  resume() {this.suspended=false}

  run({manual=false}={}) {
    if (this.suspended) return Promise.resolve({status:'paused'})
    if (this.pending) return Promise.resolve({status:'busy'})
    this.pending=this.execute(manual).finally(()=>{this.pending=null})
    return this.pending
  }

  async execute(manual) {
    const owner=randomUUID(),at=this.clock()
    const {config,status}=this.db(db=>{
      const config=this.stored(db),ctl=db.prepare('SELECT * FROM inspection_model_control WHERE id=1').get()
      if(config.policy.pause_all || !manual&&!config.policy.background)return {status:'paused'}
      if (!config.enabled && !manual) return {status:'disabled'}
      if (ctl.paused_reason || ctl.next_request>at ||
          !modelConfigured(config,this.credentials.has(config.key_id,config.base_url))) return {status:'paused'}
      if (ctl.lock_until>at) return {status:'busy'}
      if (config.daily_limit>0 && this.calls(db,at)>=config.daily_limit) return {status:'budget'}
      db.prepare('UPDATE inspection_model_control SET lock_id=?,lock_until=? WHERE id=1').run(owner,at+120000)
      db.prepare(`UPDATE inspection_model_runs SET status='failed',message='上次执行中断，任务依租约重试'
        WHERE status='running' AND task IN (${memoryTaskSql})`).run()
      return {config}
    },true)
    if (status) return {status}
    let job,record,posting=false
    try {
      const usage=this.db(db=>this.usage(db,at))
      const capabilities=taskCapabilities(config).filter(task=>!blockReason(config,featureOf(task),!manual,usage))
      if(!capabilities.length && taskCapabilities(config).length)return {status:'budget'}
      if (!capabilities.length) return {status:'idle'}
      job=await this.claim({capabilities,since:config.include_backlog ? null : config.started_at,scopes:config.scopes})
      if (!job) return {status:'idle'}
      if (this.suspended || !capabilities.includes(job.task) || !checkScope(job,config.scopes)) throw new Error('任务不在当前允许范围')
      if (JSON.stringify(this.db(db=>this.stored(db)))!==JSON.stringify(config)) throw new Error('巡检配置已变更')
      record=this.db(db=>{
        const at=this.clock()
        if(blockReason(config,featureOf(job.task),!manual,this.usage(db,at)))return null
        return db.prepare("INSERT INTO inspection_model_runs(at,job_id,task,model,status) VALUES(?,?,?,?,'running')")
          .run(at,job.id,job.task,config.model).lastInsertRowid
      },true)
      if (record===null) {
        await this.finish({id:job.id,lease:job.lease,retry:true})
        return {status:'budget'}
      }
      const result=await this.request(config,job)
      if (this.suspended || JSON.stringify(this.db(db=>this.stored(db)))!==JSON.stringify(config)) throw new Error('巡检配置已变更')
      posting=true
      const outcome=await this.finish({id:job.id,lease:job.lease,result})
      const state=outcome.status==='stale'?'stale':outcome.candidate_id?'suggested':'skipped'
      this.db(db=>db.prepare('UPDATE inspection_model_runs SET status=? WHERE id=?').run(state,record))
      return {status:state}
    } catch(error) {
      let detail=error.code==='authorization'?'模型认证失败，请更新凭据或测试连接':error.code==='rate_limit'?'模型限流，稍后重试':
        posting?'巡检结果与当前来源或证据不符':job?'模型调用未完成，任务依队列策略重试':'巡检任务领取失败'
      if (job) {
        try {await this.finish({id:job.id,lease:job.lease,retry:true})} catch {detail+='；租约到期后重新核验'}
      }
      this.db(db=>{
        if (error.code==='authorization') db.prepare('UPDATE inspection_model_control SET paused_reason=? WHERE id=1').run(detail)
        if (error.code==='rate_limit') db.prepare('UPDATE inspection_model_control SET next_request=? WHERE id=1').run(this.clock()+60000)
        if (record) db.prepare("UPDATE inspection_model_runs SET status='failed',message=? WHERE id=?").run(detail,record)
      },true)
      return {status:'failed',detail}
    } finally {
      this.db(db=>db.prepare('UPDATE inspection_model_control SET lock_id=NULL,lock_until=NULL WHERE id=1 AND lock_id=?').run(owner))
    }
  }
}
