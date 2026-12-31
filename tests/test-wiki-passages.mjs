import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {archiveSqlEvidence, evidencePassages, qualifiedSqlField} from '../lib/wiki/evidence-passages.mjs'

test('长 Markdown 优先选中匹配标题和表格整行，段号仍可回读原文',()=>{
  const filler='这是一段不相关的说明'.repeat(20)
  const source=['# 归因材料',...Array(180).fill(filler),'## 有效留存分母','| 指标 | 分母 |','| --- | --- |','| 留存分母 | 成熟新增用户 |'].join('\n')
  const result=evidencePassages(source,'留存分母',1)
  assert.ok(result.some(item=>item.ref==='1.185' && item.line==='| 留存分母 | 成熟新增用户 |'))
  assert.ok(result.some(item=>item.ref==='1.182'))
  assert.ok(result.reduce((size,item)=>size+item.line.length,0)<source.length)
})

test('同表名跨 schema 下只提示精确目标表中的声明和计算线索',()=>{
  const source=['CREATE TABLE casual.user_daily (','active_users bigint',');',
    'INSERT INTO money.user_daily','SELECT sum(revenue) AS active_users FROM money.events;',
    'INSERT INTO casual.user_daily','SELECT count(DISTINCT player_id) AS active_users FROM casual.events;'].join('\n')
  const result=evidencePassages(source,'casual.user_daily.active_users 如何计算',2)
  assert.deepEqual(qualifiedSqlField('casual.user_daily.active_users'),{table:'casual.user_daily',column:'active_users'})
  assert.equal(qualifiedSqlField('casual.user_daily.active_users 和 money.user_daily.active_users'),undefined)
  assert.deepEqual(result.filter(row=>row.sql).map(row=>[row.ref,row.sql]),[
    ['2.1','declaration'],['2.2','declaration'],['2.6','calculation'],['2.7','calculation']])
  assert.match(result.find(row=>row.ref==='2.7').line,/count\(DISTINCT player_id\)/)
})

test('核验归档文件和目标 schema，只返回唯一可定位的 SQL 原件',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'nebula-sql-evidence-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const pathToFile=path.join(folder,'original.sql');
  const bytes=Buffer.from('INSERT INTO casual.user_daily SELECT count(DISTINCT player_id) AS active_users FROM casual.events;');
  fs.writeFileSync(pathToFile,bytes);
  const file={name:'create-user_daily.sql',index:0,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),path:pathToFile};
  const scope={workspace_id:'studio',project_id:'project',context_id:'C001'};
  const service={sourceArchive:{file:()=>file,manifest:()=>({scope})}};
  const document={archive_id:'archive-v1',files:[file]};
  assert.equal(archiveSqlEvidence(service,document,qualifiedSqlField('casual.user_daily.active_users'),scope).source_file.sha256,file.sha256);
  assert.equal(archiveSqlEvidence(service,document,qualifiedSqlField('money.user_daily.active_users'),scope),undefined);
  assert.equal(archiveSqlEvidence(service,{...document,files:[file,{...file,index:1}]},qualifiedSqlField('casual.user_daily.active_users'),scope),undefined);
  assert.equal(archiveSqlEvidence(service,document,qualifiedSqlField('casual.user_daily.active_users'),{...scope,context_id:undefined}),undefined);
  assert.equal(archiveSqlEvidence(service,{...document,evidence_status:'origin_requires_authorization'},qualifiedSqlField('casual.user_daily.active_users'),scope),undefined);
  fs.writeFileSync(pathToFile,bytes.toString().replace('count','max  '));
  assert.throws(()=>archiveSqlEvidence(service,document,qualifiedSqlField('casual.user_daily.active_users'),scope),/source_changed/);
})

test('长表命中末行时带回原表头，超长唯一命中不能用邻行顶替',()=>{
  const header='| 字段 | 日志级别 |'
  const source=[header,'| --- | --- |',...Array(4000).fill('| login | 3 |'),'| task_event | 4 |'].join('\n')
  const result=evidencePassages(source,'task_event',1)
  assert.deepEqual(result[0],{ref:'1.1',line:header})
  assert.equal(result.at(-1).line,'| task_event | 4 |')
  assert.throws(()=>evidencePassages('旧说明\n'+'a'.repeat(32001)+'task_event\n后记','task_event',1),/source_too_long/)
})

test('补查在长文中优先保留缺项和原段号，短文不裁剪',()=>{
  const target='以最早开始和最晚结束时间计算累计耗时。'
  const body=[...Array(500).fill('流程概览'.repeat(22)),target].join('\n')
  assert.ok(evidencePassages(body,'流程概览',2,['流程耗时']).some(r=>r.ref==='2.501'&&r.line===target))
  assert.equal(evidencePassages('说明\n'+target,'概览',2,['耗时']).length,2)
})

test('long procedures keep the first prerequisite and nearby exception before filler',()=>{
  const lines=['1. 固定同一天','2. '+'略'.repeat(31),'3. '+'略'.repeat(31),'4. DAU 对账','例外：未成熟排除']
  const names=src=>evidencePassages(src,'DAU 对账',2,[],42).map(x=>x.ref)
  assert.deepEqual(names(lines.join('\n')),['2.1','2.4','2.5'])
  assert.deepEqual(names(['1. 旧步骤','# 新章节',...lines.slice(1)].join('\n')),['2.2','2.5','2.6'])
  assert.throws(()=>evidencePassages('a','a',1,[],32001),/invalid_passage_limit/)
})

test('a compound metric query keeps the measured rows with their columns',()=>{
  const lines=['# 实验用户留存','背景'.repeat(30),'| 时间 | 两组 |','|---|---|','| D1 留存 | 3%、4% |','| D7 留存 | 1%、2% |']
  const refs=evidencePassages(lines.join('\n'),'实验 用户留存',1,[],70).map(r=>r.ref)
  assert.ok(['1.3','1.5','1.6'].every(ref=>refs.includes(ref)))
})
