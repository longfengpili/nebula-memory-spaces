import fs from 'node:fs'
import {createHash} from 'node:crypto'

const passageLimit=32000
const sqlFileLimit=512*1024
const identifier='[a-z_][a-z0-9_]*'
const literal=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
const statement=new RegExp('^\\s*(create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?|insert\\s+(?:into|overwrite(?:\\s+table)?)\\s+)('+identifier+'\\.'+identifier+')\\b','i')

export function qualifiedSqlField(query) {
  const pattern=new RegExp('\\b('+identifier+'\\.'+identifier+')\\.('+identifier+')\\b','gi')
  const refs=new Map([...query.matchAll(pattern)].map(([,table,column])=>[
    table.toLowerCase()+'.'+column.toLowerCase(),{table:table.toLowerCase(),column:column.toLowerCase()}
  ]))
  return refs.size===1 ? refs.values().next().value : undefined
}

function verifiedSqlFile(service,archive_id,entry) {
  let file,bytes
  try {
    file=service.sourceArchive.file(archive_id,String(entry.index))
    if (file.sha256!==entry.sha256 || file.size!==entry.size || file.name!==entry.name) throw Error('source_changed')
    bytes=fs.readFileSync(file.path)
    if (bytes.length!==file.size || createHash('sha256').update(bytes).digest('hex')!==file.sha256) throw Error('source_changed')
  } catch { throw Error('source_changed') }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  return {text,source_file:{archive_id,index:file.index,name:file.name,sha256:file.sha256}}
}

export function archiveSqlEvidence(service,document,field,scope) {
  if (!field || !document?.files || !document.archive_id || document.evidence_status || !scope) return
  const origin=service.sourceArchive.manifest(document.archive_id).scope
  if (!origin || origin.workspace_id!==scope.workspace_id || origin.project_id && origin.project_id!==scope.project_id ||
      origin.context_id && origin.context_id!==scope.context_id) return
  const table=field.table.split('.')[1]
  const fileName=new RegExp('(?:^|[^a-z0-9_])'+literal(table)+'(?=[^a-z0-9_]|$)','i')
  const files=document.files.filter(file=>/\.sql$/i.test(file.name) && file.size<=sqlFileLimit &&
    fileName.test(file.name.split(/[\\/]/).at(-1)))
  if (files.length!==1) return
  const file=verifiedSqlFile(service,document.archive_id,files[0])
  if (!file.text.split(/\r?\n/).some(line=>statement.exec(line)?.[2].toLowerCase()===field.table)) return
  return file
}

export function archivedSqlFiles(service,scope,{layered=false,authorize}={}) {
  if (!service.sourceArchive || !service.sourceVisibility || !scope.project_id) return {files:[]}
  const visible=service.sourceVisibility()
  const selected=[]
  let complete=true, size=0
  for (const row of service.sourceArchive.entries()) {
    if (row.level!=='source' || row.workspace_id!==scope.workspace_id ||
        (row.project_id ? row.project_id!==scope.project_id : !layered) || !visible(row)) continue
    const manifest=service.sourceArchive.manifest(row.id)
    const origin=manifest.scope
    if (!origin || origin.workspace_id!==scope.workspace_id ||
        (origin.project_id ? origin.project_id!==scope.project_id : !layered || origin.context_id) ||
        origin.context_id && origin.context_id!==scope.context_id || authorize && !authorize(row.id,origin)) continue
    for (const entry of manifest.files) {
      if (!/\.sql$/i.test(entry.name)) continue
      if (entry.size>sqlFileLimit || selected.length>=256 || size+entry.size>16*1024*1024) { complete=false; continue }
      size+=entry.size
      selected.push({row,entry,origin})
    }
  }
  const files=[]
  for (const {row,entry,origin} of selected) {
    if (authorize && !authorize(row.id,origin)) throw Error('source_changed')
    try {
      files.push({...verifiedSqlFile(service,row.id,entry),title:row.title,range:row.project_id ? 'project' : 'workspace'})
    } catch (error) {
      if (error.message==='source_changed') throw error
      complete=false
    }
  }
  return {files,complete}
}

// 仅为补查排序，不改写查询或证据。偏好包含完整词组、对应计算条件的段落。
export function gapPriority(terms=[]){
  const words=new Set()
  for(const token of terms.slice(0,4)){
    const term=token.toLowerCase()
    words.add(term)
    if(/^[\u4e00-\u9fff]{2,}(耗时|时长)$/.test(term))words.add(term.slice(-2))
  }
  return line=>{
    const text=line.toLowerCase()
    let score=0
    for(const word of words){
      if(/^[a-z0-9_]/.test(word) ? text.split(/[^\w.]+/).includes(word) : text.includes(word))
        score+=Math.min(word.length,8)*3
    }
    return score && score+(/最早|最晚|百分位|分母|阈值|累计|相邻|排除|剔除|[÷≥≤]|\bp\d{2}\b/i.test(line)?5:0)
  }
}

export function evidencePassages(source,query,documentNumber,terms=[],limit=passageLimit) {
  if(!Number.isInteger(limit)||limit<1||limit>passageLimit)throw Error('invalid_passage_limit')
  const priority=gapPriority(terms)
  const field=qualifiedSqlField(query)
  const words=[...new Set(query.toLowerCase().match(/[a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu) ?? [])]
    .flatMap(word=>word.length>4 && /^\p{Script=Han}+$/u.test(word) ? [word,...Array.from(word).slice(1).map((c,i)=>word[i]+c)] : [word])
  const procedure=!field && /核验|对账|校验|操作步骤|操作流程/.test(query)
  const rows=[]
  let firstStep=-1
  let table=-1, heading=-1, numbered=0, sqlStart=-1, sqlKind, fenced=false
  const fieldPattern=field && new RegExp('\\b'+literal(field.column)+'\\b','i')
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) { table=-1; continue }
    const index=rows.length
    const lower=line.toLowerCase()
    let score=words.reduce((sum,word)=>sum+Number(lower.includes(word)),0)
    if (!field && terms.length) score+=priority(line)
    if (/^\s*\x60{3,}/.test(line)) { fenced=!fenced; sqlStart=-1 }
    if (!fenced && /^#{1,6}\s/.test(line)) { heading=index; score*=3 }
    if (!fenced && /^\s*\|/.test(line)) {
      score*=2
      if(table<0 && /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line) &&
         index && /^\s*\|/.test(rows[index-1].line)) table=index-1
    } else table=-1
    if(!fenced && /^#{1,6}\s/.test(line))firstStep=-1
    const step=procedure && !fenced && /^\s*(\d+)[.、）)]\s*/.exec(line)
    if(step && step[1]==='1')firstStep=index
    const target=field && statement.exec(line)
    if (target) {
      sqlStart=target[2].toLowerCase()===field.table ? index : -1
      sqlKind=target[1].toLowerCase().startsWith('create') ? 'declaration' : 'calculation'
    }
    const sql=sqlStart>=0 && (sqlStart===index || fieldPattern.test(line)) ? sqlKind : undefined
    rows.push({ref:documentNumber+'.'+ ++numbered,line,heading,table,sqlStart,first:step?firstStep:-1,score:score+(sql?100:0),...(sql ? {sql} : {})})
    if (/;\s*$/.test(line)) sqlStart=-1
  }
  const publicRow=({ref,line,sql})=>({ref,line,...(sql ? {sql} : {})})
  if (source.length<=limit) return rows.map(publicRow)
  const scored=rows.map((row,index)=>({index,score:row.score})).filter(row=>row.score>0)
    .sort((a,b)=>b.score-a.score || a.index-b.index)
  if (!scored.length) throw Error('source_too_long')
  const selected=new Set()
  let size=0
  function add(index) {
    const row=rows[index]
    if (!row || selected.has(index) || size+row.line.length+1>limit) return
    // 表格中的值必须带原列名，避免把数字误判为相邻字段。
    if(row.table>=0 && !selected.has(row.table)){
      if(size+rows[row.table].line.length+row.line.length+2>limit)return
      add(row.table)
    }
    selected.add(index)
    size+=row.line.length+1
  }
  // 操作题优先取完整步骤组，指标题先取匹配行及列名，再用剩余空间补邻段。
  if(!field && !terms.length){
    if(procedure){
      const best=scored.find(({index})=>rows[index].first>=0)
      if(best){
        const first=rows[best.index].first
        for(let i=first;i<rows.length && rows[i].first===first;i++){
          add(i)
          if(!selected.has(i)||size>=limit*0.85)break
        }
      }
    }else{
      const metrics=['留存','分母','转化','人均','占比'].filter(word=>query.includes(word))
      if(metrics.length)for(const [index,row] of rows.entries()){
        if(size>=limit/2)break
        if(row.table>=0 && metrics.some(word=>row.line.includes(word)))add(index)
      }
    }
  }
  for (const {index} of scored) {
    add(index)
    if(!selected.has(index)) continue
    add(rows[index].sqlStart)
    add(rows[index].first)
    add(rows[index].heading)
    // 先带回紧邻的适用限制，避免普通上下文挤掉例外。
    if(!field)for(const i of [index+1,index-1]){
      if(rows[i]?.heading===rows[index].heading && /^\s*(?:注意|前提|例外|仅限|不适用|排除|限制)[：:，\s]/.test(rows[i].line))add(i)
    }
    for (let offset=-2;offset<=2;offset++) add(index+offset)
  }
  if (!selected.size) throw Error('source_too_long')
  return [...selected].sort((a,b)=>a-b).map(index=>publicRow(rows[index]))
}
