const word=/^[a-z_][a-z0-9_$]*$/i
const relationEnd=new Set(['where','group','having','window','order','limit','offset','fetch','for','returning'])
const relationSyntax=new Set(['as','join','left','right','full','inner','outer','cross','natural','on','using',...relationEnd])
const expressionSyntax=new Set(('all and any array as asc at between both by case cast collate current_date current_timestamp ' +
  'date day desc distinct else end escape false filter following from in interval is last leading like ilike ' +
  'not null nulls or order over partition preceding range row rows then time timestamp timezone trailing true ' +
  'unbounded when where within zone').split(' '))
const queryIdentifier='(?:[a-z_][a-z0-9_$]*|"[a-z_][a-z0-9_$]*")'

export function sqlLineageTarget(query) {
  if (!/血缘|上游|lineage|(?:来源|来自|取自|计算|映射).*(?:sql|dws)|(?:sql|dws).*(?:来源|来自|取自|计算|映射)/i.test(query)) return
  const pattern=new RegExp('(?<![a-z0-9_$.])('+queryIdentifier+')\\s*\\.\\s*('+queryIdentifier+')\\s*\\.\\s*('+queryIdentifier+')(?![a-z0-9_$.])','gi')
  const identity=value=>value.startsWith('"') ? value.slice(1,-1) : value.toLowerCase()
  const refs=new Map([...query.matchAll(pattern)].map(([,schema,table,column])=>{
    const ref={table:identity(schema)+'.'+identity(table),column:identity(column)}
    return [ref.table+'.'+ref.column,ref]
  }))
  if (refs.size===1) return refs.values().next().value
  const targets=[...refs.values()].filter(ref=>ref.table.split('.').some(part=>/(^|_)ads(_|$)/.test(part)))
  if (targets.length===1 && [...refs.values()].every(ref=>ref===targets[0] || isDws(ref.table))) return targets[0]
  if (refs.size) return {ambiguous:true}
}

function isDws(table) {
  return table.split('.').some(part=>/(^|_)dws(_|$)/.test(part))
}

function statements(sql) {
  const parentheses=[]
  // A literal or a comment can contain text that looks like an INSERT, identifier, or statement boundary.
  const lex=/\s+|--[^\r\n]*|\/\*|\$[a-z_][a-z0-9_]*\$|\$\$|\$\{[^}]*\}|[eE]'(?:''|\\[\s\S]|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|[a-z_][a-z0-9_$]*|[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?|::|./giy
  const groups=[]
  let group=[]
  for (let offset=0;offset<sql.length;) {
    lex.lastIndex=offset
    const raw=lex.exec(sql)?.[0]
    if (!raw) return []
    const start=offset
    offset=lex.lastIndex
    if (/^\s|^--/.test(raw)) continue
    if (raw==='/*') {
      const blocks=/\/\*|\*\//g
      blocks.lastIndex=offset
      let level=1
      while (level) {
        const match=blocks.exec(sql)
        if (!match) return []
        level+=match[0]==='/*' ? 1 : -1
      }
      offset=blocks.lastIndex
      continue
    }
    if (/^\$[^\s{]*\$$/.test(raw)) {
      const close=sql.indexOf(raw,offset)
      if (close<0) return []
      offset=close+raw.length
    }
    if (raw===';' && !parentheses.length) {
      groups.push(group)
      group=[]
      continue
    }
    if (raw===')') parentheses.pop()
    const token={value:raw.toLowerCase(),start,end:offset,depth:parentheses.length}
    if (word.test(raw)) token.name=token.value
    if (raw.startsWith('"') && raw.length>1) token.name=raw.slice(1,-1).replaceAll('""','"')
    if (raw==='(') parentheses.push(token)
    group.push(token)
  }
  if (group.length) groups.push(group)
  return groups
}

const span=tokens=>({start:tokens[0].start,end:tokens.at(-1).end})
const atTop=(tokens,keyword,from=0)=>tokens.findIndex((item,index)=>index>=from && !item.depth && item.value===keyword)
const rebased=tokens=>tokens.map(token=>({...token,depth:token.depth-1}))

function nameAt(tokens,start) {
  const names=[]
  let end=start
  while (tokens[end]?.name) {
    names.push(tokens[end++].name)
    if (tokens[end]?.value!=='.' || !tokens[end+1]?.name) break
    end++
  }
  return {names,end}
}

function bodyAt(tokens,open) {
  if (tokens[open]?.value!=='(') return
  const close=tokens.findIndex((token,index)=>index>open && token.value===')' && token.depth===tokens[open].depth)
  if (close>=0) return {tokens:rebased(tokens.slice(open+1,close)),end:close+1}
}

function commaList(tokens) {
  const parts=[[]]
  for (const item of tokens) {
    if (item.value===',' && !item.depth) parts.push([])
    else parts.at(-1).push(item)
  }
  return parts
}

function columnNames(tokens) {
  const groups=commaList(tokens)
  if (groups.every(part=>part.length===1 && part[0].name) && new Set(groups.map(part=>part[0].name)).size===groups.length) {
    return groups.map(part=>part[0].name)
  }
}

function cteList(tokens,start) {
  const entries=new Map()
  if (tokens[start]?.value!=='with' || tokens[start+1]?.value==='recursive') return {entries,end:start}
  let index=start+1
  while (tokens[index]?.name) {
    const nameIndex=index
    const name=tokens[index++].name
    const aliasList=bodyAt(tokens,index)
    if (aliasList) index=aliasList.end
    if (tokens[index++]?.value!=='as') break
    if (tokens[index]?.value==='not') index++
    if (tokens[index]?.value==='materialized') index++
    const body=bodyAt(tokens,index)
    if (!body || entries.has(name)) break
    const columns=aliasList && columnNames(aliasList.tokens)
    if (aliasList && !columns) break
    entries.set(name,{tokens:body.tokens,columns,span:span(tokens.slice(nameIndex,index))})
    index=body.end
    if (tokens[index]?.value!==',') return {entries,end:index}
    index++
  }
  return {entries:new Map(),end:start}
}

function projection(tokens) {
  const original=span(tokens)
  const last=tokens.at(-1)
  const named=tokens.at(-2)?.value==='as' && last.name
  const implicit=!named && tokens.at(-2)?.value===')' && last.name && !expressionSyntax.has(last.value)
  const expression=named ? tokens.slice(0,-2) : implicit ? tokens.slice(0,-1) : tokens
  const simple=nameAt(expression,0)
  return {tokens:expression,span:original,name:named || implicit ? last.name : simple.end===expression.length ? simple.names.at(-1) : undefined}
}

function selectQuery(tokens,inherited=new Map()) {
  const withQuery=cteList(tokens,0)
  const select=withQuery.end
  if (tokens[select]?.value!=='select' || ['union','intersect','except'].some(keyword=>atTop(tokens,keyword,select+1)>=0)) return
  if (tokens.some((token,index)=>!token.depth && token.value==='on' && tokens[index+1]?.value==='conflict')) return
  const ctes=new Map([...inherited,...withQuery.entries])
  const from=atTop(tokens,'from',select+1)
  const head=['all','distinct'].includes(tokens[select+1]?.value) ? select+2 : select+1
  if (tokens[head]?.value==='on') return
  const returning=atTop(tokens,'returning',head)
  const projections=commaList(tokens.slice(head,from<0 ? returning<0 ? tokens.length : returning : from))
  if (projections.some(part=>!part.length)) return
  const relations=[]
  for (let index=from; index>=0 && index<tokens.length; index++) {
    const token=tokens[index]
    if (token.depth) continue
    if (relationEnd.has(token.value)) break
    if (!['from','join',','].includes(token.value)) continue
    const {names,end}=nameAt(tokens,index+1)
    if (!names.length || tokens[end]?.value==='(' || names.length>2) return
    let last=end
    if (tokens[last]?.value==='as') last++
    const alias=tokens[last]?.name && !relationSyntax.has(tokens[last].value) ? tokens[last++].name : undefined
    if (tokens[last]?.value==='(') return
    relations.push({names,alias,span:span(tokens.slice(index,last))})
    index=last-1
  }
  return {projections:projections.map(projection),relations,ctes}
}

export function sqlDeclarations(sql) {
  const records=[]
  for (const tokens of statements(sql)) {
    if (!tokens.length) continue
    if (tokens[0].value==='create' && tokens[1]?.value==='table') {
      const start=tokens[2]?.value==='if' && tokens[3]?.value==='not' && tokens[4]?.value==='exists' ? 5 : 2
      const {names,end}=nameAt(tokens,start)
      const body=bodyAt(tokens,end)
      if (names.length!==2 || !body) continue
      const fields=commaList(body.tokens).filter(part=>part[0]?.name && part[1]?.name &&
        !['constraint','primary','unique','check','foreign','exclude','like'].includes(part[0].value))
      const columns=fields.map(part=>part[0].name)
      if (!columns.length || new Set(columns).size!==columns.length) continue
      records.push({kind:'declaration',table:names.join('.'),span:span(tokens.slice(0,end)),columns,
        fields:new Map(fields.map(part=>[part[0].name,span(part)]))})
      continue
    }
    const cte=cteList(tokens,0)
    const start=cte.end
    if (tokens[start]?.value!=='insert' || !['into','overwrite'].includes(tokens[start+1]?.value)) continue
    const nameStart=tokens[start+2]?.value==='table' ? start+3 : start+2
    const {names,end}=nameAt(tokens,nameStart)
    if (names.length!==2) continue
    const columns=bodyAt(tokens,end)
    const named=columns && columnNames(columns.tokens)
    const query=(!columns || named) && selectQuery(tokens.slice(columns?.end ?? end),cte.entries)
    records.push({kind:'calculation',table:names.join('.'),span:span(tokens.slice(start,columns?.end ?? end)),columns:named,query})
  }
  return records
}

export function sqlProjection(record,column,declarations) {
  if (!record.query) return
  if (record.query.projections.some(value=>value.tokens.some((token,index)=>token.value==='*' && !token.depth &&
      (index===0 || value.tokens[index-1].value==='.')))) return
  if (record.columns) {
    const index=record.columns.indexOf(column)
    if (index>=0 && record.columns.length===record.query.projections.length) return {value:record.query.projections[index]}
    return
  }
  if (declarations.length!==1 || declarations[0].columns.length!==record.query.projections.length) return
  const index=declarations[0].columns.indexOf(column)
  if (index>=0) return {value:record.query.projections[index],declaration:declarations[0]}
}

function dependencies(query,value,proof,ancestors=[]) {
  if (ancestors.length>=8) return {refs:[],unresolved:true}
  const refs=[]
  let unresolved=false
  const tokens=value.tokens
  for (let index=0;index<tokens.length;index++) {
    const token=tokens[index]
    if (token.value==='select' || token.value==='*' && (index===0 || tokens[index-1]?.value==='.')) unresolved=true
    if (token.value==='as') {
      // Projection aliases have already been removed. An AS within CAST introduces a type, not a field.
      while (tokens[index+1]?.depth>=token.depth) index++
      continue
    }
    if (token.value==='::') {
      const {names,end}=nameAt(tokens,index+1)
      const first=names.length===1 ? tokens[index+1].value : undefined
      index=end-1
      const suffix=tokens[end]?.value
      if (first==='double' && suffix==='precision' || ['character','bit'].includes(first) && suffix==='varying') index++
      const size=bodyAt(tokens,index+1)
      if (size) index=size.end-1
      if (['time','timestamp'].includes(first) && ['with','without'].includes(tokens[index+1]?.value) &&
          tokens[index+2]?.value==='time' && tokens[index+3]?.value==='zone') index+=3
      continue
    }
    if (!token.name || expressionSyntax.has(token.value)) continue
    const {names,end}=nameAt(tokens,index)
    const after=tokens[end]?.value
    index=end-1
    if (after==='(') continue
    const column=names.at(-1)
    const qualifier=names.slice(0,-1).join('.')
    const matches=qualifier ? query.relations.filter(relation=>relation.alias ? qualifier===relation.alias :
      qualifier===relation.names.at(-1) || qualifier===relation.names.join('.')) : query.relations
    if (matches.length!==1) { unresolved=true; continue }
    const relation=matches[0]
    proof.push(relation.span)
    if (relation.names.length===2) {
      refs.push({table:relation.names.join('.'),column})
      continue
    }
    const cte=query.ctes.get(relation.names[0])
    if (!cte || ancestors.includes(cte)) { unresolved=true; continue }
    const child=selectQuery(cte.tokens,query.ctes)
    const candidates=child?.projections.filter((item,i)=>(cte.columns ? cte.columns[i] : item.name)===column) ?? []
    if (candidates.length!==1 || cte.columns && child.projections.length!==cte.columns.length) { unresolved=true; continue }
    proof.push(cte.span,candidates[0].span)
    const upstream=dependencies(child,candidates[0],proof,[...ancestors,cte])
    refs.push(...upstream.refs)
    unresolved ||= upstream.unresolved
  }
  return {refs,unresolved}
}

export function sqlUpstream(query,value) {
  const proof=[]
  const {refs,unresolved}=dependencies(query,value,proof)
  const sources=[...new Map(refs.filter(ref=>isDws(ref.table)).map(ref=>[ref.table+'.'+ref.column,ref])).values()]
  return {sources,proof,unresolved:unresolved || refs.some(ref=>!isDws(ref.table))}
}

const fieldName=({table,column})=>table+'.'+column
const original=(file,value)=>file.text.slice(value.start,value.end).trim()
const sourceMetadata=({title,range,source_file})=>({id:source_file.archive_id,path:source_file.archive_id,title,range,source_file,route:'sql_archive'})

function location(file,{start,end}) {
  const line_start=1+(file.text.slice(0,start).match(/\n/g)?.length ?? 0)
  const line_end=line_start+(file.text.slice(start,end).match(/\n/g)?.length ?? 0)
  return {line_start,line_end,column_start:start-file.text.lastIndexOf('\n',start-1),
    column_end:end-file.text.lastIndexOf('\n',end-1)-1}
}

export function archiveLineage({files,complete=true},target,{requireSourceCalculation=false}={}) {
  const citations=[], candidates=[], gaps=[]
  const finish=(answer='',sql_lineage)=>({status:gaps.length ? citations.length ? 'partial' : 'insufficient' : 'sufficient',
    answer,gap:gaps.join('。'),citations,...(candidates.length ? {candidates} : {}),...(sql_lineage ? {sql_lineage} : {})})
  if (target.ambiguous) {
    gaps.push('请指定一个完整的 ADS schema.表.字段，同名表需要分别核验')
    return finish()
  }
  if (!complete) {
    gaps.push('当前范围内部分 SQL 原件超过读取上限或无法解码，无法确认脚本唯一性')
    return finish()
  }
  const records=files.flatMap(file=>sqlDeclarations(file.text).map(row=>({...row,file})))
  const writersFor=ref=>records.filter(row=>row.table===ref.table && row.kind==='calculation' &&
    (!row.columns || row.columns.includes(ref.column)))
  const layoutsFor=ref=>records.filter(row=>row.table===ref.table && row.kind==='declaration')
  function cite(record,span,role) {
    const {file}=record
    const lines=location(file,span)
    const ref='L'+lines.line_start+(lines.line_end===lines.line_start ? '' : '–'+lines.line_end)
    if (citations.some(row=>row.ref===ref && row.column_start===lines.column_start && row.column_end===lines.column_end &&
      row.path===file.source_file.archive_id && row.source_file.index===file.source_file.index)) return
    citations.push({...sourceMetadata(file),...lines,ref,role,quote:original(file,span)})
  }
  function offer(rows,ref,role) {
    for (const row of rows) {
      candidates.push({...sourceMetadata(row.file),...location(row.file,row.span),role,field:fieldName(ref)})
    }
  }
  function declared(declaration,ref,role) {
    cite(declaration,declaration.span,role)
    cite(declaration,declaration.fields.get(ref.column),role)
  }
  function calculation(writer,selection,ref,role) {
    cite(writer,writer.span,role)
    cite(writer,selection.value.span,role)
    if (selection.declaration) declared(selection.declaration,ref,role)
  }
  const writers=writersFor(target)
  const layouts=layoutsFor(target)
  const declarations=layouts.filter(row=>row.fields.has(target.column))
  const targetName=fieldName(target)
  if (writers.length!==1) {
    if (writers.length>1) {
      gaps.push('无法唯一确定 '+targetName+' 的写入脚本')
      offer(writers,target,'target')
    } else {
      gaps.push('未找到 '+targetName+' 的归档 INSERT 计算原件')
      if (declarations.length===1) {
        declared(declarations[0],target,'target')
        return finish(targetName+' 有字段声明。')
      }
      offer(declarations,target,'target')
    }
    return finish()
  }
  const [writer]=writers
  const selected=sqlProjection(writer,target.column,layouts)
  if (!selected) {
    gaps.push('无法从目标列顺序和 SELECT 投影唯一定位 '+targetName+' 的计算表达式')
    offer(writers,target,'target')
    if (!writer.columns) offer(layouts,target,'target')
    return finish()
  }
  calculation(writer,selected,target,'target')
  const expression=original(writer.file,span(selected.value.tokens))
  const upstream=sqlUpstream(writer.query,selected.value)
  for (const part of upstream.proof) cite(writer,part,'target')
  if (upstream.unresolved || !upstream.sources.length) gaps.push('无法唯一定位 '+targetName+' 的全部 DWS 来源字段')
  const sources=upstream.sources.map(ref=>{
    const layouts=layoutsFor(ref)
    const declarations=layouts.filter(row=>row.fields.has(ref.column))
    const writers=writersFor(ref)
    const [sourceWriter]=writers
    const label=fieldName(ref)
    if (writers.length===1) {
      const selection=sqlProjection(sourceWriter,ref.column,layouts)
      if (selection) {
        calculation(sourceWriter,selection,ref,'source')
        return {...ref,expression:original(sourceWriter.file,span(selection.value.tokens)),evidence:'calculation'}
      }
      gaps.push('无法定位 '+label+' 的 DWS 计算表达式')
      offer(writers,ref,'source')
      if (!sourceWriter.columns && layouts.length>1) offer(layouts,ref,'source')
    } else if (writers.length>1) {
      gaps.push('无法唯一确定 '+label+' 的 DWS 写入脚本')
      offer(writers,ref,'source')
    } else if (requireSourceCalculation) {
      gaps.push('未找到 '+label+' 的 DWS 计算原件')
    }
    if (declarations.length===1) {
      declared(declarations[0],ref,'source')
      return {...ref,evidence:'declaration'}
    }
    gaps.push(declarations.length>1 ? '无法唯一确定 '+label+' 的 DWS 字段声明' : '未找到 '+label+' 的 DWS 字段原件')
    offer(declarations,ref,'source')
    return {...ref,evidence:'missing'}
  })
  const details=sources.map(ref=>fieldName(ref)+(ref.evidence==='calculation' ? ' 的写入表达式为 '+ref.expression :
    ref.evidence==='declaration' ? ' 有字段声明' : ' 缺少可核验的原件'))
  const answer=targetName+' 的 ADS 写入表达式为 '+expression+'。'+(details.length ? 'ADS 引用 '+details.join('，')+'。' : '')
  return finish(answer,{target,expression,sources})
}
