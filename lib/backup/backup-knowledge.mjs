import { createHash } from 'node:crypto'
import path from 'node:path'
import sqlite from '../node-sqlite.mjs'
import { backupDatabase } from './backup-snapshot.mjs'

function sortedJson(value) {
  if (Array.isArray(value)) return value.map(sortedJson)
  if (value && typeof value==='object') {
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,sortedJson(value[key])]))
  }
  return value
}

function fields(value, keys) {
  return Object.fromEntries(keys.filter(key=>value && value[key]!==undefined).map(key=>[key,value[key]]))
}

export function knowledgeProjection(root) {
  const db = new sqlite.DatabaseSync(path.join(root,backupDatabase),{readOnly:true})
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN')
    const rows = []
    const all = sql=>db.prepare(sql).all()
    // catalog_entries includes authored profiles in schema v3. Older databases keep them in memory_entries.
    const exists = name=>Boolean(db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(name))
    const catalog = exists('catalog_entries') ? 'catalog_entries' : 'memory_entries'
    for (const {attributes,...entry} of all('SELECT entry_id,owner_level,entry_type,workspace_id,project_id,context_id,title,body,status,attributes FROM '+catalog+" WHERE status IN ('published','superseded','archived','retired')")) {
      const meta = JSON.parse(attributes)
      rows.push({kind:'knowledge',id:entry.entry_id,...entry,
        record:fields(meta.record,['concept_key','scope','target_scope','targets','versions','validity','sources','source_ids','archive_id','superseded_by']),
        profile:fields(meta,['enabled','target_scope','targets'])})
    }
    if (exists('profiles')) {
      for (const {selection,...entry} of all("SELECT owner_level,workspace_id,project_id,context_id,selection_ref,selection FROM profiles WHERE origin='memory'")) {
        rows.push({kind:'profile-selection',...entry,selection:fields(JSON.parse(selection),['enabled','target_scope','targets','project_profile'])})
      }
    }
    for (const {value,...edge} of all('SELECT from_id,to_id,relation_type,value FROM memory_relations')) {
      rows.push({kind:'relation',...edge,detail:fields(JSON.parse(value),['reason','note','evidence','evidence_ref','scope','status'])})
    }
    for (const {provenance_json,scope_json,body,...record} of all('SELECT id,version,title,provenance_json,scope_json,body FROM source_archives')) {
      const provenance = JSON.parse(provenance_json ?? 'null')
      rows.push({kind:'archive',...record,scope:JSON.parse(scope_json ?? 'null'),
        provenance:fields(provenance,['kind','status','references']),
        ...(provenance?.kind==='published_wiki' && provenance.status==='published' ? {body} : {})})
    }
    for (const file of all('SELECT archive_id,version,file_index,name,size,lower(sha256) AS sha256 FROM source_files')) {
      rows.push({kind:'source',...file})
    }
    const indexed = rows.map(row=>{
      const {kind,id,entry_id,archive_id,version,file_index,from_id,to_id,relation_type,selection_ref,...value} = row
      const key = [entry_id ?? id ?? archive_id ?? from_id ?? selection_ref,version,file_index,to_id,relation_type]
      return JSON.stringify({kind,key,...sortedJson(value)})
    })
    return indexed.sort().join('\n')+'\n'
  } finally { db.close() }
}

const plainEntryId = /^[a-z0-9][a-z0-9_-]{0,119}(?![\s\S])/
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/
export const knowledgeManifests = ['profiles.jsonl','relations.jsonl','sources.jsonl']
export const knowledgeEntryPath = /^entries\/(?:[a-z0-9][a-z0-9_-]{0,119}|~(?:archive-)?[a-f0-9]{64})\.md(?![\s\S])/

function entryPath(id) {
  if (typeof id!=='string' || !id) throw new Error('知识条目缺少 ID')
  const name = plainEntryId.test(id) && !windowsDevice.test(id) ? id : '~'+createHash('sha256').update(id).digest('hex')
  return 'entries/'+name+'.md'
}

function markdownSentences(body) {
  const lines = body.replace(/\r\n?/g,'\n').split('\n')
  let fence
  let inlineCode
  let htmlEnd
  let htmlBlock = false
  return lines.map(line=>{
    const quote = /^(?: {0,3}>[ \t]?)*/.exec(line)[0]
    const content = line.slice(quote.length)
    const quoteDepth = quote.split('>').length-1
    if (fence) {
      const closing = /^( *)(\x60{3,}|~{3,})[ \t]*$/.exec(content)
      if (closing && quoteDepth===fence.quoteDepth &&
          closing[1].length>=fence.indent && closing[1].length<=fence.indent+3 &&
          closing[2][0]===fence.marker[0] && closing[2].length>=fence.marker.length) fence = undefined
      return line
    }
    if (htmlEnd) {
      if (line.toLowerCase().includes(htmlEnd)) htmlEnd = undefined
      return line
    }
    if (htmlBlock) {
      if (!line.trim()) htmlBlock = false
      return line
    }
    if (!line.trim()) inlineCode = undefined
    const opening = /^( {0,3})((?:[-+*]|\d{1,9}[.)]) {1,4})?(\x60{3,}|~{3,})/.exec(content)
    if (opening && !inlineCode) {
      fence = {quoteDepth,indent:opening[2] ? opening[1].length+opening[2].length : 0,marker:opening[3]}
      return line
    }
    const backticks = [...line.matchAll(/(?<!\\)\x60+/g)]
    if (inlineCode || backticks.length) {
      for (const [ticks] of backticks) {
        if (inlineCode===ticks.length) inlineCode = undefined
        else if (!inlineCode) inlineCode = ticks.length
      }
      return line
    }
    if (/^\s*<(?:[a-z]|\/|!|\?)/i.test(line)) {
      const rawTag = /^\s*<(script|style|pre|textarea)(?:\s|>)/i.exec(line)
      const end = rawTag ? '</'+rawTag[1].toLowerCase()+'>' :
        /^\s*<!--/.test(line) ? '-->' :
        /^\s*<\?/.test(line) ? '?>' :
        /^\s*<!\[CDATA\[/.test(line) ? ']]>' : null
      if (end && !line.toLowerCase().includes(end)) htmlEnd = end
      if (!end) htmlBlock = true
      return line
    }
    const prefix = /^( {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4})(?=\S)/.exec(line)?.[1] ?? ''
    const prose = line.slice(prefix.length)
    // Keep block syntax and inline constructs that can contain punctuation in their markup.
    if (/^[ \t]|^[#>]|[\[\]<>\\\x60|]/.test(prose)) return line
    return prefix+prose.replace(/([。！？][」』”’）】]*)[ \t]*(?=[\p{Script=Han}「『“（])/gu,'$1\n'+' '.repeat(prefix.length))
  }).join('\n')
}

function addMarkdownEntry(files,file,title,body,metadata) {
  if (files.has(file)) throw new Error('知识条目 ID 重复')
  if (typeof title!=='string' || typeof body!=='string') throw new Error('知识条目缺少标题或正文')
  const frontMatter = Object.entries(sortedJson({title,...metadata})).map(([name,value])=>name+': '+JSON.stringify(value))
  const heading = title.replace(/\s+/g,' ').trim()
  const content = markdownSentences(body)
  files.set(file,['---',...frontMatter,'---','','# '+heading,'',content].join('\n')+(content.endsWith('\n')?'':'\n'))
}

export function knowledgeMarkdownFiles(projection) {
  const files = new Map()
  const manifests = new Map(knowledgeManifests.map(name=>[name,[]]))
  for (const line of projection.split(/\r?\n/)) {
    if (!line) continue
    const {kind,key,title,body,...metadata} = JSON.parse(line)
    if (kind==='knowledge') {
      const id = key?.[0]
      addMarkdownEntry(files,entryPath(id),title,body,{entry_id:id,...metadata})
      continue
    }
    if (kind==='archive' && typeof body==='string') {
      const [id,version] = key
      const filename = createHash('sha256').update(JSON.stringify([id,version])).digest('hex')
      addMarkdownEntry(files,'entries/~archive-'+filename+'.md',title,body,{archive_id:id,version,...metadata})
      manifests.get('sources.jsonl').push(JSON.stringify({kind,key,title,...metadata}))
      continue
    }
    const manifest = {relation:'relations.jsonl','profile-selection':'profiles.jsonl',archive:'sources.jsonl',source:'sources.jsonl'}[kind]
    if (!manifests.has(manifest)) throw new Error('无法识别知识清单中的记录类型')
    manifests.get(manifest).push(line)
  }
  for (const [name,lines] of manifests) files.set(name,lines.length ? lines.sort().join('\n')+'\n' : '')
  return files
}
