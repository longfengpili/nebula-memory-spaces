import fs from 'node:fs'
import {pathToFileURL} from 'node:url'

const readLimit=3
const states=new Set(['sufficient','partial','insufficient','incomplete'])
const scopeKeys=['workspace_id','project_id','context_id']
const nonempty=value=>typeof value==='string' && Boolean(value.trim())
const terms=value=>Array.isArray(value) && value.every(nonempty)

function prepareCases(cases) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('需要至少一道预先标注的题')
  const byId=new Map()
  for (const spec of cases) {
    if (!nonempty(spec?.id) || !nonempty(spec.question) || byId.has(spec.id)) throw new Error('题目编号或问题无效')
    if (spec.kind==='positive') {
      if (!nonempty(spec.source_id) || !Array.isArray(spec.expected_quotes) || !spec.expected_quotes.length ||
          spec.expected_quotes.some(quote=>!Number.isInteger(quote?.paragraph) || quote.paragraph<1 || !nonempty(quote.quote))) {
        throw new Error(spec.id+' 缺少预先标注的来源和段落')
      }
    } else if (spec.kind!=='negative' || !terms(spec.expected_terms) || !spec.expected_terms.length ||
        !terms(spec.forbidden_terms ?? [])) throw new Error(spec.id+' 缺少依据不足的预期表述')
    byId.set(spec.id,spec)
  }
  return byId
}

function score(spec,row,scope) {
  const result={id:spec.id,kind:spec.kind,issues:[]}
  const issues=result.issues
  if (!row) {
    issues.push('缺少执行记录')
    return result
  }
  if (row.query!==spec.question) throw new Error(spec.id+' 的执行问题不一致')
  if (scope && scopeKeys.some(key=>(scope[key] ?? null)!==(row.scope?.[key] ?? null))) {
    throw new Error(spec.id+' 的检索范围不一致')
  }

  const evidence=row.evidence
  const trace=evidence?.trace
  const paths=Array.isArray(trace?.reads) ? trace.reads.map(item=>item.path) : null
  if (!paths?.every(nonempty)) issues.push('缺少可核对的原文读取记录')
  else {
    result.reads=paths.length
    if (paths.length>readLimit) issues.push('原文读取超过 3 篇')
    if (new Set(paths).size!==paths.length) issues.push('同题重复读取原文')
    if (row.accesses && JSON.stringify(paths)!==JSON.stringify(row.accesses.map(item=>item.path))) {
      issues.push('实际原文读取与追踪记录不一致')
    }
  }
  if (!states.has(evidence?.status) || evidence.status==='incomplete') issues.push('未完成证据检索')
  const modelCalls=trace?.model_calls ?? (Array.isArray(row.calls) ? row.calls.length : undefined)
  const elapsed=trace?.elapsed_ms ?? (Number.isFinite(row.seconds) ? Math.round(row.seconds*1000) : undefined)
  if (Number.isInteger(modelCalls) && modelCalls>=0) result.model_calls=modelCalls
  if (Number.isFinite(elapsed) && elapsed>=0) result.elapsed_ms=elapsed

  if (spec.kind==='positive') {
    const first=(paths?.indexOf(spec.source_id) ?? -1)+1
    result.expected_source_at=first || null
    const within=Boolean(first && first<=readLimit && paths.length<=readLimit)
    result.within_budget=within
    result.fully_cited=Boolean(first && spec.expected_quotes.every(expected=>evidence?.citations?.some(cite=>
      cite.path===spec.source_id && cite.ref===first+'.'+expected.paragraph && cite.quote===expected.quote)))
    if (!within) issues.push('未在预算内找到预先标注的原文')
    if (!result.fully_cited) issues.push('最终引文没有覆盖预先标注的证据段落')
    if (evidence?.status!=='sufficient' || trace?.decisions?.at(-1)?.verification!=='supported') {
      issues.push('回答未通过充分性与引文复核')
    }
  } else {
    const message=[evidence?.answer,evidence?.gap].filter(nonempty).join('\n')
    if (!['partial','insufficient'].includes(evidence?.status) ||
        !spec.expected_terms.some(term=>message.includes(term)) ||
        (spec.forbidden_terms ?? []).some(term=>message.includes(term))) issues.push('缺依据题未按预期说明证据缺口')
  }
  return result
}

export function evaluateWikiRegression(fixture,rows) {
  const cases=prepareCases(fixture?.cases)
  if (!Array.isArray(rows)) throw new Error('需要一组实际检索证据记录')
  const recorded=new Map()
  for (const row of rows) {
    if (!cases.has(row?.id) || recorded.has(row.id)) throw new Error('有未知或重复的运行题号')
    recorded.set(row.id,row)
  }
  const details=[...cases.values()].map(spec=>score(spec,recorded.get(spec.id),spec.scope ?? fixture.scope))
  const positive=details.filter(row=>row.kind==='positive')
  const negative=details.filter(row=>row.kind==='negative')
  const passed=row=>!row.issues.length
  const measured=field=>details.flatMap(row=>row[field]===undefined ? [] : [row[field]])
  const elapsed=measured('elapsed_ms')
  const calls=measured('model_calls')
  const sum=values=>values.reduce((total,value)=>total+value,0)
  return {
    passed:details.every(passed),
    positive:{questions:positive.length,first:positive.filter(row=>row.expected_source_at===1).length,
      within_budget:positive.filter(row=>row.within_budget).length,fully_cited:positive.filter(row=>row.fully_cited).length,
      passed:positive.filter(passed).length},
    negative:{questions:negative.length,passed:negative.filter(passed).length},
    cost:{reads:sum(measured('reads')),model_calls:calls.length ? sum(calls) : null,model_call_samples:calls.length,
      mean_elapsed_ms:elapsed.length ? Math.round(sum(elapsed)/elapsed.length) : null,elapsed_samples:elapsed.length},
    cases:details
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [cases,records]=process.argv.slice(2)
    if (!cases || !records) throw new Error('用法：node evals/wiki-regression.mjs <预标问题.json> <执行记录.jsonl>')
    const text=file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')
    const rows=text(records).split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line))
    const report=evaluateWikiRegression(JSON.parse(text(cases)),rows)
    console.log(JSON.stringify(report,null,2))
    if (!report.passed) process.exitCode=1
  } catch (error) {
    console.error(error.message)
    process.exitCode=1
  }
}
