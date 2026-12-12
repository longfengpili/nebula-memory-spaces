import path from 'node:path'
import sqlite from './node-sqlite.mjs'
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
