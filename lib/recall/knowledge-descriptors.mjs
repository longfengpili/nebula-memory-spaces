import { createHash } from 'node:crypto'
import { trackBackupChanges } from '../backup/backup-snapshot.mjs'

const domains={
  数据分析:/数据分析|指标|报表|对账|埋点|DWS|DAU|SQL/i, 软件工程:/接口|工程|代码|缓存|部署|API|SQL/i,
  人工智能:/模型|AI\b|向量|推理/i, 产品管理:/产品|需求|版本/, 设计创意:/设计|界面|布局|配色|排版|UI\b/i,
  游戏:/游戏|关卡|通关|玩家/, 商业经营:/经营|投放|付费|渠道|订单/, 组织管理:/管理|团队|招聘|面试/,
  财务投资:/理财|预算|投资/, 学习教育:/学习|课程|考试/, 科学研究:/实验|研究|论文/,
  写作表达:/写作|文案|演讲/, 健康运动:/运动|训练|健身/, 日常生活:/住宿|旅行|酒店|家庭|家居/,
  人际家庭:/家庭|沟通|亲子/, 个人成长:/目标|习惯|成长/
}
const types={
  定义:/定义|口径|公式|计算|统计|分母|分子/,规则:/规范|规则|必须|禁止/,偏好:/偏好|喜欢|倾向/,
  方法:/方法|做法|技巧/,流程:/步骤|流程|核验|对账|排查|手册/,经验:/经验|复盘|教训/,
  决策:/决策|选型|决定/,事件:/事件|日志|发生/,计划:/计划|规划|安排/,资料:/资料|原文|模板|文档/,事实:/事实|记录/
}
const fields=['domains','knowledge_types','entities','expressions','synonyms','questions','conditions']
const detect=(map,text)=>Object.keys(map).filter(k=>map[k].test(text))
export const detectDomains=text=>detect(domains,text)
export const ruleVersion=1
const batchSize=20
const descriptorJoin='FROM descriptor_sources s LEFT JOIN memory_descriptors d ON s.id=d.id AND d.active=1'
const pending="d.id IS NULL OR (d.origin='rules' AND d.rule<>?)"
export function describeKnowledge(title,body=''){
  const text=title+' '+body.slice(0,6000)
  const purpose=detect(types,title)
  const entities=[...new Set(text.match(/[a-z_][\w.]*(?:_[\w]+)+|\b[A-Z][A-Z0-9]{1,10}\b/g)??[])].slice(0,20)
  const expressions=[...new Set([title,...(text.match(/【[^】]{2,40}】|「[^」]{2,40}」/g)??[]).map(s=>s.slice(1,-1))])]
  return {domains:detectDomains(text).slice(0,6),knowledge_types:purpose.length?purpose:detect(types,text).slice(0,4),
    entities,expressions:expressions.slice(0,12).map(s=>s.slice(0,120))}
}

const sources=[
  ['memory_entries',"'business:'||entry_id","status='published'","updated_at",'body'],
  ['profiles',"'profile:'||entry_id","status='published' AND origin='text'",'updated_at','body'],
  ['source_archives',"'source-archive:'||id||':'||version",'1','coalesce(updated_at,saved_at)',"coalesce(chat_summary,'')"]
]
function installEnhancements(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS description_jobs(
    id TEXT NOT NULL, revision INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL,
    scope TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    lease TEXT, due INTEGER NOT NULL DEFAULT 0, review TEXT, reviewer TEXT, updated INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS description_jobs_source ON description_jobs(id,fingerprint,state);
  CREATE INDEX IF NOT EXISTS description_jobs_due ON description_jobs(state,due);
  CREATE TRIGGER IF NOT EXISTS description_stale AFTER UPDATE OF active ON memory_descriptors
  WHEN NEW.active=0 BEGIN UPDATE description_jobs SET state='stale',lease=NULL
    WHERE revision=OLD.revision AND state IN ('ready','running','review'); END;`)
  trackBackupChanges(db,['description_jobs'])
}

export function installDescriptors(db){
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_vocabulary (
    kind TEXT NOT NULL, term TEXT NOT NULL, canonical TEXT NOT NULL, PRIMARY KEY(kind,term)) STRICT;
    CREATE TABLE IF NOT EXISTS memory_descriptors (
      revision INTEGER PRIMARY KEY, id TEXT NOT NULL, fingerprint TEXT NOT NULL, origin TEXT NOT NULL, confidence TEXT NOT NULL,
      rule INTEGER NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS descriptor_layers (
      revision INTEGER PRIMARY KEY REFERENCES memory_descriptors(revision) ON DELETE CASCADE,
      state TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS descriptor_history ON memory_descriptors(id,revision DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS descriptor_active ON memory_descriptors(id) WHERE active=1;
    CREATE INDEX IF NOT EXISTS descriptor_manual ON memory_descriptors(id) WHERE active=1 AND origin='manual';
    CREATE VIRTUAL TABLE IF NOT EXISTS descriptor_terms USING fts5(terms,tokenize='trigram');
    CREATE TRIGGER IF NOT EXISTS descriptor_retire AFTER UPDATE OF active ON memory_descriptors
    WHEN NEW.active=0 BEGIN DELETE FROM descriptor_terms WHERE rowid=OLD.revision; END;`)
  const insert=db.prepare('INSERT OR IGNORE INTO knowledge_vocabulary VALUES (?,?,?)')
  for(const [kind,map] of [['domains',domains],['knowledge_types',types]]){
    for(const key of Object.keys(map))insert.run(kind,key,key)
  }
  const views=[]
  for(const [table,key,status,date,body] of sources){
    if(!db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table))continue
    views.push('SELECT '+key+' id,title,'+body+' body,'+date+' stamp FROM '+table+' WHERE '+status)
    const oldKey=key.replace(/\b(entry_id|id|version)\b/g,'OLD.$1')
    for(const action of ['UPDATE','DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS descriptor_${table}_${action}
      AFTER ${action} ON ${table} BEGIN UPDATE memory_descriptors SET active=0 WHERE id=${oldKey} AND active=1; END;`)
  }
  db.exec('CREATE TEMP VIEW IF NOT EXISTS descriptor_sources AS '+views.join(' UNION ALL '))
  installEnhancements(db)
  trackBackupChanges(db,['memory_descriptors','knowledge_vocabulary','descriptor_layers'])
}
const fingerprint=row=>createHash('sha256').update(JSON.stringify(row)).digest('hex')
const unpack=row=>row && {...row,payload:{synonyms:[],questions:[],conditions:[],...JSON.parse(row.payload)}}
export function descriptorStore(database){
  const db=database.db
  installDescriptors(db)
  const source=db.prepare('SELECT * FROM descriptor_sources WHERE id=?')
  const current=db.prepare('SELECT * FROM memory_descriptors WHERE id=? AND active=1')
  const vocabulary=()=>db.prepare('SELECT * FROM knowledge_vocabulary ORDER BY kind,term').all()
  const history=db.prepare('SELECT revision,fingerprint,origin,created,payload FROM memory_descriptors WHERE id=? ORDER BY revision DESC LIMIT 20')
  const layer=db.prepare('SELECT state FROM descriptor_layers WHERE revision=?')
  function layersFor(record,sourceRow) {
    const saved=record && layer.get(record.revision)
    if(saved)return JSON.parse(saved.state)
    // 旧人工记录没有逐字段操作日志，保守锁住其原有的四项。
    const locks=record?.origin==='manual'?Object.fromEntries(fields.slice(0,4).map(k=>[k,record.payload[k]])):{}
    const base=record?.origin==='rules'?record.payload:describeKnowledge(sourceRow.title??'',sourceRow.body??'')
    return {base,locks,ai:{},held:{}}
  }
  function inspect(id,includeHistory=false){
    const row=source.get(id)
    if(!row)throw new Error('找不到可用来源')
    const record=unpack(current.get(id))
    const layers=layersFor(record,row)
    const result={id,fingerprint:fingerprint(row),current:record,layers}
    if(includeHistory)result.history=history.all(id).map(item=>({...unpack(item),stale:item.fingerprint!==result.fingerprint}))
    return result
  }
  function save({id,fingerprint:expected,revision,payload,unlock=[],lock=[]},action='manual',metadata){
    return database.transaction(()=>{
      const state=inspect(id)
      if(state.fingerprint!==expected || (state.current?.revision??0)!==revision)throw new Error('内容已更新，请刷新')
      if(![lock,unlock].every(list=>Array.isArray(list)&&list.every(k=>fields.includes(k))))throw new Error('未知知识字段')
      const layers=state.layers
      const previous=state.current
      if(action==='rules'){
        const prior=previous??unpack(history.get(id))
        const old=prior&&layersFor(prior,source.get(id))
        layers.base=payload
        if(old&&prior.fingerprint===expected)Object.assign(layers,{...old,base:payload})
        else if(old)layers.held={...old.held,...old.locks}
      }else if(action==='ai'){
        layers.ai=payload
        layers.metadata=metadata
      }else if(action==='reset'){
        layers.locks={}
        layers.held={}
      }else{
        for(const key of fields){
          if(unlock.includes(key)){delete layers.locks[key];delete layers.held[key];continue}
          if(!Object.hasOwn(payload??{},key)){
            if(fields.indexOf(key)<4||lock.includes(key))throw new Error('知识描述格式无效')
            continue
          }
          if(lock.includes(key)||JSON.stringify(payload[key])!==JSON.stringify(previous?.payload[key])){
            layers.locks[key]=payload[key]
            delete layers.held[key]
          }
        }
      }
      const origin=Object.keys(layers.locks).length||action==='manual'&&!unlock.length?'manual':
        Object.keys(layers.ai).length?'ai':'rules'
      const values={}
      for(const key of fields){
        const base=layers.base[key]??[]
        const list=Object.hasOwn(layers.locks,key)?layers.locks[key]:[...new Set([...base,...(layers.ai[key]??[])])].slice(0,30)
        if(!Array.isArray(list)||list.length>30||list.some(s=>typeof s!=='string'||!s.trim()||s.length>120))
          throw new Error('知识描述格式无效')
        values[key]=[...new Set(list.map(s=>s.trim()))]
      }
      for(const key of fields.slice(0,2)){
        const terms=new Map(vocabulary().filter(v=>v.kind===key).map(v=>[v.term,v.canonical]))
        values[key]=[...new Set(values[key].map(v=>{if(!terms.has(v))throw new Error('未知分类');return terms.get(v)}))]
      }
      for(const key of Object.keys(layers.locks))layers.locks[key]=values[key]
      db.prepare('UPDATE memory_descriptors SET active=0 WHERE id=? AND active=1').run(id)
      const row=db.prepare('INSERT INTO memory_descriptors(id,fingerprint,origin,confidence,rule,payload,created) VALUES(?,?,?,?,?,?,?) RETURNING revision')
        .get(id,expected,origin,origin==='manual'?'confirmed':'inferred',ruleVersion,JSON.stringify(values),new Date().toISOString())
      db.prepare('INSERT INTO descriptor_layers VALUES (?,?)').run(row.revision,JSON.stringify(layers))
      db.prepare('INSERT INTO descriptor_terms(rowid,terms) VALUES(?,?)').run(row.revision,[...values.entities,...values.expressions,...values.synonyms,...values.questions].join(' '))
      return inspect(id,true)
    })
  }
  function generate(id,revision){
    const row=source.get(id)
    if(!row)throw new Error('来源已撤回')
    return save({id,revision,fingerprint:fingerprint(row),payload:describeKnowledge(row.title??'',row.body??'')},'rules')
  }
  function batch(){
    const ids=db.prepare(`SELECT s.id,coalesce(d.revision,0) revision ${descriptorJoin}
      WHERE ${pending} LIMIT ?`).all(ruleVersion,batchSize)
    for(const {id,revision} of ids)generate(id,revision)
    return ids.length
  }
  function progress(){
    const row=db.prepare(`SELECT count(*) total, count(*) FILTER(WHERE ${pending}) pending,
      count(*) FILTER(WHERE d.origin='manual') manual, max(d.created) latest ${descriptorJoin}`).get(ruleVersion)
    return {...row,completed:row.total-row.pending,batch_size:batchSize}
  }
  function list({domain,usage,state,offset='0'}){
    const limit=25
    if(!/^\d{1,8}$/.test(offset) || !['','pending','rules','manual','ai'].includes(state??''))throw new Error('知识描述筛选参数无效')
    const filters=[],args=[ruleVersion]
    if(state){filters.push('state=?');args.push(state)}
    for(const [kind,value] of [['domains',domain],['knowledge_types',usage]]){
      if(!value)continue
      filters.push(`state<>'pending' AND EXISTS(SELECT 1 FROM json_each(payload,'$.${kind}') j
        LEFT JOIN knowledge_vocabulary v ON v.kind='${kind}' AND v.term=j.value
        WHERE coalesce(v.canonical,j.value)=?)`)
      args.push(value)
    }
    const rows=db.prepare(`WITH entries AS (
      SELECT s.id,s.title,d.created,d.revision,d.payload,CASE WHEN ${pending} THEN 'pending' ELSE d.origin END state
      ${descriptorJoin})
      SELECT id,title,created,state,payload FROM entries ${filters.length?'WHERE '+filters.join(' AND '):''}
      ORDER BY revision DESC,id LIMIT ? OFFSET ?`).all(...args,limit+1,Number(offset))
    const mapping=aliases.all()
    const items=rows.slice(0,limit).map(row=>row.state==='pending'
      ? {id:row.id,title:row.title,state:row.state} : canonicalize(row,mapping))
    return {items,more:rows.length>limit,limit}
  }
  const short=db.prepare("SELECT id FROM memory_descriptors WHERE active=1 AND origin IN ('manual','ai')")
  const indexed=db.prepare(`SELECT id FROM descriptor_terms JOIN memory_descriptors ON descriptor_terms.rowid=revision
    WHERE descriptor_terms MATCH ? AND active=1`)
  function matches(text,allowed){
    if(text.length<2||text.length>120||text.includes('\0'))return []
    const ids=text.length<3?short.all():indexed.all('"'+text.replaceAll('"','""')+'"')
    return ids.filter(row=>!allowed||allowed.has(row.id)).map(row=>row.id)
  }
  function term({kind,term,canonical=term}){
    if(!fields.slice(0,2).includes(kind)||![term,canonical].every(s=>typeof s==='string'&&/^[\p{L}\p{N}_-]{1,32}$/u.test(s)))
      throw new Error('分类名称无效')
    return database.transaction(()=>{
      const list=vocabulary().filter(v=>v.kind===kind)
      if(term!==canonical&&!list.some(v=>v.term===canonical&&v.canonical===canonical))throw new Error('合并目标不存在')
      if(term!==canonical){
        db.prepare('UPDATE knowledge_vocabulary SET canonical=? WHERE kind=? AND canonical=?').run(canonical,kind,term)
      }
      db.prepare('INSERT OR REPLACE INTO knowledge_vocabulary VALUES (?,?,?)').run(kind,term,canonical)
      return vocabulary()
    })
  }
  function canonicalize(record,mapping){
    const row=unpack(record)
    if(row)for(const {kind,term,canonical} of mapping??aliases.all()){
      row.payload[kind]=[...new Set(row.payload[kind].map(v=>v===term?canonical:v))]
    }
    return row
  }
  function get(id,mapping){
    return canonicalize(current.get(id),mapping)
  }
  const aliases=db.prepare('SELECT * FROM knowledge_vocabulary WHERE term<>canonical')
  function edit(input){
    return database.transaction(()=>{
      const state=inspect(input.id)
      if(state.fingerprint!==input.fingerprint||(state.current?.revision??0)!==input.revision)throw new Error('内容已更新，请刷新')
      return save(input,input.reset?'reset':'manual')
    })
  }
  return {inspect,save,batch,progress,list,generate,vocabulary,matches,get,term,edit,aliases:()=>aliases.all()}
}
