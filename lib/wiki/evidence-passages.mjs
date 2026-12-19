import fs from 'node:fs'
import {createHash} from 'node:crypto'

const passageLimit=32000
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

export function archiveSqlEvidence(service,document,field,scope) {
  if (!field || !document?.files || !document.archive_id || document.evidence_status || !scope) return
  const origin=service.sourceArchive.manifest(document.archive_id).scope
  if (!origin || origin.workspace_id!==scope.workspace_id || origin.project_id && origin.project_id!==scope.project_id ||
      origin.context_id && origin.context_id!==scope.context_id) return
  const table=field.table.split('.')[1]
  const fileName=new RegExp('(?:^|[^a-z0-9_])'+literal(table)+'(?=[^a-z0-9_]|$)','i')
  const files=document.files.filter(file=>/\.sql$/i.test(file.name) && file.size<=512*1024 &&
    fileName.test(file.name.split(/[\\/]/).at(-1)))
  if (files.length!==1) return
  const file=service.sourceArchive.file(document.archive_id,String(files[0].index))
  const bytes=fs.readFileSync(file.path)
  if (createHash('sha256').update(bytes).digest('hex')!==file.sha256) throw Error('source_changed')
  const sql=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if (!sql.split(/\r?\n/).some(line=>statement.exec(line)?.[2].toLowerCase()===field.table)) return
  return {text:sql,source_file:{archive_id:document.archive_id,index:file.index,name:file.name,sha256:file.sha256}}
}

export function evidencePassages(source,query,documentNumber) {
  const field=qualifiedSqlField(query)
  const words=[...new Set(query.toLowerCase().match(/[a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu) ?? [])]
    .flatMap(word=>word.length>4 && /^\p{Script=Han}+$/u.test(word) ? [word,...Array.from(word).slice(1).map((c,i)=>word[i]+c)] : [word])
  const rows=[]
  let heading=-1, numbered=0, sqlStart=-1, sqlKind, fenced=false
  const fieldPattern=field && new RegExp('\\b'+literal(field.column)+'\\b','i')
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue
    const index=rows.length
    const lower=line.toLowerCase()
    let score=words.reduce((sum,word)=>sum+Number(lower.includes(word)),0)
    if (/^\s*\x60{3,}/.test(line)) { fenced=!fenced; sqlStart=-1 }
    if (!fenced && /^#{1,6}\s/.test(line)) { heading=index; score*=3 }
    if (/^\s*\|/.test(line)) score*=2
    const target=field && statement.exec(line)
    if (target) {
      sqlStart=target[2].toLowerCase()===field.table ? index : -1
      sqlKind=target[1].toLowerCase().startsWith('create') ? 'declaration' : 'calculation'
    }
    const sql=sqlStart>=0 && (sqlStart===index || fieldPattern.test(line)) ? sqlKind : undefined
    rows.push({ref:documentNumber+'.'+ ++numbered,line,heading,sqlStart,score:score+(sql?100:0),...(sql ? {sql} : {})})
    if (/;\s*$/.test(line)) sqlStart=-1
  }
  const publicRow=({ref,line,sql})=>({ref,line,...(sql ? {sql} : {})})
  if (source.length<=passageLimit) return rows.map(publicRow)
  const scored=rows.map((row,index)=>({index,score:row.score})).filter(row=>row.score>0)
    .sort((a,b)=>b.score-a.score || a.index-b.index)
  if (!scored.length) throw Error('source_too_long')
  const selected=new Set()
  let size=0
  function add(index) {
    const row=rows[index]
    if (!row || selected.has(index) || size+row.line.length+1>passageLimit) return
    selected.add(index)
    size+=row.line.length+1
  }
  for (const {index} of scored) {
    add(index)
    add(rows[index].sqlStart)
    add(rows[index].heading)
    for (let offset=-2;offset<=2;offset++) add(index+offset)
  }
  if (!selected.size) throw Error('source_too_long')
  return [...selected].sort((a,b)=>a-b).map(index=>publicRow(rows[index]))
}
