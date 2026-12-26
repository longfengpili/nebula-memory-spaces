import './test-support/isolated-data-agent.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {MemoryDatabase} from '../lib/memory-database.mjs'
import {ProjectMemory} from '../lib/project-memory.mjs'
import {pilotRecall,recallWikiEvidence} from '../lib/recall/wiki-evidence.mjs'
import {SourceArchive} from '../lib/storage/source-archive.mjs'
import {configureDirectory} from '../lib/wiki/project-directory.mjs'

const scope={workspace_id:'studio',project_id:'P001',context_id:'C001'}
const workspace={workspace_id:scope.workspace_id}
const target='casual.ads_sample.total'

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-sql-lineage-'))
  const database=MemoryDatabase.prepare(path.join(root,'spaces'))
  t.after(()=>{
    database.close()
    fs.rmSync(root,{recursive:true,force:true})
  })
  const sourceArchive=new SourceArchive(root,database.db)
  const service={database,sourceArchive,sourceVisibility:()=>()=>true,configRecord:()=>undefined,
    inspectionModel:{recallEvidence:async ()=>assert.fail('SQL 原件正文交给了模型')}}
  function archive(number,origin,files,version='v001') {
    const id='S'+String(number).padStart(6,'0')
    sourceArchive.save({id,version,title:'测试资料 '+number,scope:origin,files:files.map(([name,body],index)=>{
      const source=path.join(root,id+'-'+version+'-'+index+'.sql')
      fs.writeFileSync(source,body)
      return {source,name}
    })})
    return 'source-archive:'+id+':'+version
  }
  async function ask(field=target,overrides={}) {
    const {evidence}=await recallWikiEvidence(service,{...scope,query:'核对 '+field+' 的跨文件 SQL 血缘和计算原件',
      layered:'true',...overrides},{scope,hits:[]},{visiblePages:()=>[]})
    return evidence
  }
  return {archive,ask,sourceArchive}
}

const ads=namespace=>`-- INSERT INTO casual.ads_sample (total) SELECT fabricated FROM hidden.data;
INSERT INTO ${namespace}.ads_sample (slice, total)
WITH base AS (
  SELECT event_count AS count_for_rollup FROM ${namespace}.dws_sample
)
SELECT 'sample', COALESCE(SUM(b.count_for_rollup), 0)
FROM base AS b;`
const dws=namespace=>`CREATE TABLE ${namespace}.dws_sample (
  slice TEXT,
  event_count BIGINT
);`

test('跨文件血缘区分同名表的 schema，引用 ADS 计算与 DWS 声明并固定版本和哈希',async t=>{
  const {archive,ask}=setup(t)
  const adsFile=archive(1,scope,[['calculation.sql',ads('casual')],['same_name.sql',ads('money')]])
  const dwsFile=archive(2,workspace,[['schema.sql',dws('casual')],['same_name.sql',dws('money')]],'v002')
  for (const [namespace,index] of [['casual',0],['money',1]]) {
    const result=await ask(namespace+'.ads_sample.total')
    assert.equal(result.status,'sufficient',JSON.stringify(result))
    assert.equal(result.trace.model_calls,0)
    assert.deepEqual(result.sql_lineage.target,{table:namespace+'.ads_sample',column:'total'})
    assert.deepEqual(result.sql_lineage.sources.map(({table,column})=>[table,column]),[[namespace+'.dws_sample','event_count']])
    const targetEvidence=result.citations.find(row=>row.source_file.archive_id===adsFile && row.quote.includes('COALESCE'))
    const sourceEvidence=result.citations.find(row=>row.source_file.archive_id===dwsFile && row.quote.includes('event_count BIGINT'))
    assert.equal(targetEvidence.line_start,6)
    assert.equal(targetEvidence.source_file.index,index)
    assert.equal(targetEvidence.source_file.sha256,createHash('sha256').update(ads(namespace)).digest('hex'))
    assert.equal(sourceEvidence.line_start,3)
    assert.equal(sourceEvidence.source_file.index,index)
    assert.equal(sourceEvidence.source_file.sha256,createHash('sha256').update(dws(namespace)).digest('hex'))
    assert.equal(result.citations.some(row=>row.quote.includes('fabricated')),false)
  }
})

test('仅当前目录和显式的同空间共享原件可用于项目 SQL 血缘',async t=>{
  const {archive,ask}=setup(t)
  archive(3,scope,[['target.sql',ads('casual')]])
  archive(4,{...scope,context_id:'C002'},[['sibling.sql',dws('casual')]])
  archive(5,{...scope,project_id:'P002'},[['other-project.sql',dws('casual')]])
  archive(6,{...scope,workspace_id:'another'},[['other-workspace.sql',dws('casual')]])
  archive(7,workspace,[['shared.sql',dws('casual')]])
  const result=await ask(target,{layered:'false'})
  assert.equal(result.status,'partial',JSON.stringify(result))
  assert.match(result.gap,/casual\.dws_sample\.event_count/)
  assert.equal(result.candidates?.length ?? 0,0)
  assert.deepEqual(new Set(result.citations.map(row=>row.source_file.name)),new Set(['target.sql']))
  assert.equal((await ask()).status,'sufficient')
})

test('多份精确匹配的 ADS 计算脚本只列候选并返回缺口',async t=>{
  const {archive,ask}=setup(t)
  archive(8,scope,[['calculation.sql',ads('casual')],['alternative.sql',ads('casual').replace('SUM','MAX')]])
  archive(9,workspace,[['schema.sql',dws('casual')]])
  const result=await ask()
  assert.equal(result.status,'insufficient',JSON.stringify(result))
  assert.match(result.gap,/无法唯一确定/)
  assert.deepEqual(new Set(result.candidates.map(row=>row.source_file.name)),new Set(['calculation.sql','alternative.sql']))
  assert.deepEqual(result.citations,[])
})

test('变更后的归档字节不能成为 SQL 血缘证据',async t=>{
  const {archive,ask,sourceArchive}=setup(t)
  archive(10,scope,[['target.sql',ads('casual')]])
  const archive_id=archive(11,workspace,[['schema.sql',dws('casual')]])
  const {path:file}=sourceArchive.file(archive_id,'0')
  fs.writeFileSync(file,dws('casual').replace('BIGINT','FLOAT8'))
  const result=await ask()
  assert.equal(result.status,'incomplete',JSON.stringify(result))
  assert.equal(result.reason,'source_changed')
  assert.deepEqual(result.citations,[])
})

test('无 INSERT 列表时用归档 DDL 的物理列序号定位投影，再回读 DWS 写入表达式',async t=>{
  const {archive,ask}=setup(t)
  archive(12,scope,[['target.sql',`INSERT INTO casual.ads_sample
SELECT SUM(d.event_count) AS misleading_name, 'sample' AS total
FROM casual.dws_sample d;`],['target_ddl.sql','CREATE TABLE casual.ads_sample (total BIGINT, slice TEXT);']])
  archive(13,workspace,[['upstream.sql',`WITH base AS (SELECT n FROM raw.sample)
INSERT INTO casual.dws_sample (event_count)
SELECT COALESCE(n, 0) FROM base;`]])
  const evidence=await ask()
  assert.equal(evidence.status,'sufficient',JSON.stringify(evidence))
  assert.equal(evidence.sql_lineage.expression,'SUM(d.event_count)')
  assert.equal(evidence.sql_lineage.sources[0].expression,'COALESCE(n, 0)')
  assert.deepEqual(new Set(evidence.citations.map(row=>row.source_file.name)),new Set(['target.sql','target_ddl.sql','upstream.sql']))
})

test('星号展开不参与 INSERT 列序号映射',async t=>{
  const {archive,ask}=setup(t)
  archive(14,scope,[['target.sql',`INSERT INTO casual.ads_sample (slice, total)
SELECT d.*, d.event_count FROM casual.dws_sample d;`],['source.sql',dws('casual')]])
  const evidence=await ask()
  assert.equal(evidence.status,'insufficient',JSON.stringify(evidence))
  assert.deepEqual(evidence.citations,[])
  assert.equal(evidence.candidates[0].source_file.name,'target.sql')
})

test('历史时点的 SQL 血缘不能引用当前归档替代快照',async t=>{
  const {archive,ask}=setup(t)
  archive(15,scope,[['target.sql',ads('casual')],['source.sql',dws('casual')]])
  const evidence=await ask(target,{as_of:'2026-11-01'})
  assert.equal(evidence.status,'insufficient',JSON.stringify(evidence))
  assert.match(evidence.gap,/历史/)
  assert.deepEqual(evidence.citations,[])
  assert.equal(evidence.trace.model_calls,0)
})

test('仅有 DDL 证据时，显式要求 DWS 计算原件返回对应缺口',async t=>{
  const {archive,ask}=setup(t)
  archive(16,scope,[['target.sql',ads('casual')],['source.sql',dws('casual')]])
  const evidence=await ask(target,{query:'核对 '+target+' 的 ADS 写入，并查明 DWS 字段的计算原件'})
  assert.equal(evidence.status,'partial',JSON.stringify(evidence))
  assert.match(evidence.gap,/casual\.dws_sample\.event_count.*计算/)
  assert.deepEqual(evidence.sql_lineage.sources,[{table:'casual.dws_sample',column:'event_count',evidence:'declaration'}])
})

test('CAST 和 PostgreSQL 多字类型不被当作 DWS 字段',async t=>{
  const {archive,ask}=setup(t)
  archive(17,scope,[['target.sql',`INSERT INTO casual.ads_sample (total)
SELECT CAST(d.event_count AS double precision) + d.event_count::double precision
FROM casual.dws_sample d;`],['source.sql','CREATE TABLE casual.dws_sample (event_count BIGINT, precision BIGINT);']])
  const evidence=await ask()
  assert.equal(evidence.status,'sufficient',JSON.stringify(evidence))
  assert.deepEqual(evidence.sql_lineage.sources,[{table:'casual.dws_sample',column:'event_count',evidence:'declaration'}])
})

test('不带目标列的 INSERT 遇到不同 DDL 列布局时返回候选，即使另一份没有该字段',async t=>{
  const {archive,ask}=setup(t)
  archive(18,scope,[['target.sql','INSERT INTO casual.ads_sample SELECT d.event_count, 1 FROM casual.dws_sample d;'],
    ['first.sql','CREATE TABLE casual.ads_sample (total BIGINT, slice BIGINT);'],
    ['second.sql','CREATE TABLE casual.ads_sample (slice BIGINT, revised_total BIGINT);'],['source.sql',dws('casual')]])
  const evidence=await ask()
  assert.equal(evidence.status,'insufficient',JSON.stringify(evidence))
  assert.deepEqual(evidence.citations,[])
  assert.deepEqual(evidence.candidates.map(row=>row.source_file.name),['target.sql','first.sql','second.sql'])
})

test('data-agent 显式核验可从零命中定位原件，同一条检索历史保留跨文件引文',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-sql-project-'))
  const directory=path.join(root,'spaces')
  MemoryDatabase.prepare(directory).close()
  const service=new ProjectMemory(directory)
  t.after(()=>{
    service.database.close()
    fs.rmSync(root,{recursive:true,force:true})
  })
  const {workspace_id}=service.management.createWorkspace({name:'归档合成空间'})
  const {project_id}=service.management.createProject({workspace_id,name:'归档合成项目',project_type:'product'})
  const context_id='C001'
  const agent=path.join(root,'platform')
  const work_directory=path.join(root,'work')
  const project_path=path.join(work_directory,'.data-agent')
  fs.mkdirSync(agent)
  fs.mkdirSync(project_path,{recursive:true})
  fs.writeFileSync(path.join(project_path,'memory-binding.json'),JSON.stringify({schema_version:1,project_id,context_id,
    nebula:{workspace_id,port:8898}}))
  fs.writeFileSync(path.join(agent,'project-index.json'),JSON.stringify({schema_version:1,projects:[{work_directory,project_path}]}))
  service.registerDataAgent({data_agent_root:agent,work_directory})
  const query='核对 '+target+' 的 SQL 字段血缘'
  const args={workspace_id,project_id,context_id,query,layered:'true'}
  for (const [id,name,body] of [['S000101','target.sql',ads('casual')],['S000102','source.sql',dws('casual')]]) {
    const source=path.join(root,name)
    fs.writeFileSync(source,body)
    service.sourceArchive.save({id,version:'v001',title:name,scope:{workspace_id},files:[{source,name}]})
  }
  configureDirectory(service,{enabled:true,scopes:[{workspace_id,project_id}]})
  let calls=0
  service.inspectionModel={recallEvidence:async()=>{ calls++; assert.fail('不需向模型发送 SQL 原件') }}
  const ordinary=await pilotRecall(service,args,'data-agent','data-agent')
  assert.deepEqual(ordinary.hits,[])
  assert.equal(ordinary.evidence,undefined)
  const verified=await pilotRecall(service,{...args,evidence_mode:'verify'},'data-agent','data-agent')
  assert.deepEqual(verified.hits,[])
  assert.equal(verified.evidence.status,'sufficient',JSON.stringify(verified))
  assert.equal(verified.verification.method,'sql_rule',JSON.stringify(verified.verification))
  assert.equal(verified.verification.source_ids.length,2)
  const {readProof}=await import('../lib/wiki/verification-ledger.mjs')
  const receipt={...args,receipt_id:verified.verification.receipt_id}
  assert.equal(readProof(service,receipt).status,'verified')
  assert.throws(()=>readProof(service,receipt,'owner',()=>false),/不可用/)
  assert.equal(calls,0)
  const records=service.searchHistory.rows()
  assert.equal(records.length,1)
  assert.deepEqual(records[0].evidence,verified.evidence)
  assert.equal(new Set(records[0].evidence.citations.map(row=>row.id)).size,2)
})
