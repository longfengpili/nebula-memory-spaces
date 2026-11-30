import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { MemoryDatabase, memoryDatabaseFile } from '../lib/memory-database.mjs'
import tokens from '../memory/tokenize.cjs'

const options = Object.fromEntries(process.argv.slice(2).map(argument => {
  const match = /^--(rows|samples|tmp-dir)=(.+)$/.exec(argument)
  if (!match) throw new Error('用法：node scripts/benchmark-memory-sqlite.mjs [--rows=1000,10000,100000,500000] [--samples=20] [--tmp-dir=<目录>]')
  return match.slice(1)
}))
const scales = [...new Set((options.rows ?? '1000,10000,100000,500000').split(',').map(Number))].sort((a,b)=>a-b)
const samples = Number(options.samples ?? 20)
if (!scales.every(n=>Number.isSafeInteger(n) && n >= 1000) || !Number.isSafeInteger(samples) || samples < 5) {
  throw new Error('每档规模至少为 1,000 条，测量次数至少为 5')
}

const phrases = [
  '关卡漏斗与流失', '实验样本量估算', '广告收入监控', '留存同期群对账',
  '金币资源产消', '埋点事件验证', '项目交付验收', '数据源版本检查',
  '数据同步时机', '活动转化归因', '奖励发放规则', '服务器时间口径',
  '课程路径完成度', '用户生命周期分层', '订单归并去重', '渠道质量采样',
  '异常指标分位数', '报表更新时间', '字段与格式校验', '适用范围与排除条件',
]
const clauses = [
  '按确认的时间窗口纳入符合条件的用户', '按各层级维度核对分子和分母',
  '完整保留原件与依据以便回查', '列出边界异常和明确的排除条件',
  '保留业务版本并逐项核对事件顺序', '按目标项目记录结论及影响范围',
  '确认来源和更新日期后发布', '记录最小示例和重现路径',
  '比较计数指标与去重用户指标的差异', '单独注明样本单位与统计周期',
]
const tokenString = value => tokens.tokenize(value).join(' ')
const distribution = [
  [.40, 100, 1200], [.80, 1200, 3200], [.95, 3200, 8173],
  [.996, 8173, 15000], [1, 24371, 24371],
]
function sampleSize(rank) {
  const position = (rank + 1) / 266
  let start = 0
  for (const [end, min, max] of distribution) {
    if (position <= end) return Math.round(min+(max-min)*(position-start)/(end-start))
    start = end
  }
  throw new Error('正文长度分布无效')
}
function template(rank) {
  const topic = rank % phrases.length
  const title = phrases[topic] + ' · ' + (rank+1)
  const size = sampleSize(rank)
  const parts = []
  let bytes = 0
  while (bytes < size) {
    const offset = parts.length
    const sentence = phrases[(topic + offset*7) % phrases.length] + '。'
      + clauses[(offset + rank*3) % clauses.length] + '。追踪字段 coin_num、cohort_id。'
    parts.push(sentence)
    bytes += Buffer.byteLength(sentence)
  }
  const body = Buffer.from(parts.join('')).subarray(0,size).toString('utf8').replace(/\uFFFD$/u,'')
  return { title, body, titleTokens:tokenString(title), bodyTokens:tokenString(body), bytes:Buffer.byteLength(body) }
}
const templates = Array.from({length:266}, (_,i)=>template(i))
const bodyBytes = templates.map(t=>t.bytes).sort((a,b)=>a-b)
const nth = (values,p) => values[Math.ceil(values.length*p)-1]
const round = n => Math.round(n*1000)/1000
const latestLimit = 10
function times(run) {
  for (let i=0; i<3; i++) assert.ok(run(i).length > 0)
  const durations = []
  for (let i=0; i<samples; i++) {
    const start = performance.now()
    run(i)
    durations.push(performance.now() - start)
  }
  durations.sort((a,b)=>a-b)
  return { p50_ms:round(nth(durations,.50)), p95_ms:round(nth(durations,.95)) }
}

const directory = fs.mkdtempSync(path.join(options['tmp-dir'] ?? os.tmpdir(), 'nebula-sqlite-bench-'))
const file = memoryDatabaseFile(directory)
let storage
try {
  storage = MemoryDatabase.open(directory)
  const db = storage.db
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
  db.exec('CREATE VIRTUAL TABLE benchmark_fts USING fts5(title, body, content="", contentless_delete=1)')
  const sqlite = db.prepare('SELECT sqlite_version() AS version').get().version
  console.log(JSON.stringify({ sqlite, node:process.version, samples, scales, temperature:'warm',
    fts:'prototype: SQLite FTS5 with existing Chinese tokenizer, row ID candidates only',
    body_distribution_bytes:{ templates:templates.length, median:nth(bodyBytes,.5), p95:nth(bodyBytes,.95),
      largest:bodyBytes.at(-1), mean:Math.round(bodyBytes.reduce((a,b)=>a+b,0)/templates.length) } }))
  const spaces = Array.from({length:10},(_,i)=>'workspace-'+i)
  const projects = Array.from({length:10},(_,i)=>'project-'+i)
  for (const workspace of spaces) storage.registerWorkspace(workspace)
  const add = db.prepare(`
    INSERT INTO memory_entries (entry_id,record_id,owner_level,entry_type,workspace_id,project_id,context_id,title,body,status,updated_at,attributes)
    VALUES (?, ?, 'project', 'memory', ?, ?, NULL, ?, ?, 'published', ?, '{}')
  `)
  const addFts = db.prepare('INSERT INTO benchmark_fts(rowid,title,body) VALUES (?,?,?)')
  const date = Date.UTC(2026,0,1)
  const dates = Array.from({length:4096},(_,i)=>new Date(date + i*3600000).toISOString())
  const queryGlobal = db.prepare('SELECT rowid FROM benchmark_fts WHERE benchmark_fts MATCH ? ORDER BY rank LIMIT ?')
  const queryProject = db.prepare("SELECT f.rowid FROM benchmark_fts AS f JOIN memory_entries AS m ON m.rowid=f.rowid WHERE benchmark_fts MATCH ? AND m.workspace_id=? AND m.project_id=? AND m.status='published' ORDER BY rank LIMIT ?")
  const queries = phrases.slice(0,8).map(phrase=>tokenString(phrase).split(' ').slice(0,3).join(' AND '))
  let previous = 0
  for (const scale of scales) {
    const started = performance.now()
    for (let left = previous; left < scale; left += 1000) {
      storage.transaction(()=>{
        for (let n=left; n<Math.min(left+1000,scale); n++) {
          const s = templates[n%templates.length]
          const place = n % 100
          const id = 'memory-'+n
          const inserted = add.run(id, id, spaces[Math.floor(place/10)], projects[place%10], s.title, s.body, dates[n%dates.length])
          addFts.run(inserted.lastInsertRowid,s.titleTokens,s.bodyTokens)
        }
      })
    }
    db.exec("INSERT INTO benchmark_fts(benchmark_fts) VALUES ('optimize'); PRAGMA wal_checkpoint(TRUNCATE)")
    const build_seconds = round((performance.now()-started)/1000)
    assert.equal(db.prepare('SELECT count(*) AS n FROM memory_entries').get().n,scale)
    const latestGlobal = times(()=>storage.latest({limit:latestLimit}))
    const latestProject = times(i=>storage.latest({workspace_id:spaces[i%10],project_id:projects[i%10],limit:latestLimit}))
    const ftsGlobal = times(i=>queryGlobal.all(queries[i%queries.length],latestLimit))
    const ftsProject = times(i=>queryProject.all(queries[i%queries.length],spaces[0],projects[0],latestLimit))
    const dbBytes = fs.statSync(file).size
    let indexBytes = null
    try {
      indexBytes = db.prepare("SELECT sum(pgsize) AS size FROM dbstat WHERE name LIKE 'benchmark_fts%'").get().size
    } catch { /* dbstat 是可选扩展。 */ }
    console.log(JSON.stringify({ rows:scale, build_seconds, db_mib:round(dbBytes/1048576),
      fts_mib:indexBytes == null ? null : round(indexBytes/1048576),
      latest_global:latestGlobal, latest_project:latestProject, fts_global:ftsGlobal, fts_project:ftsProject }))
    previous = scale
  }
} finally {
  storage?.close()
  for (const candidate of [file,file+'-wal',file+'-shm',file+'-journal']) {
    try { fs.unlinkSync(candidate) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  fs.rmdirSync(directory)
}
