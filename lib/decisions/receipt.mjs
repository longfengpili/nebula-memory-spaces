import {deliverySourceId} from '../storage/source-archive.mjs'
import {directoryEntries,directoryKey,directorySourceEntry} from '../wiki/project-directory.mjs'
import {memoryReference,memoryRevisionInfo} from '../reviews/memory-revision-history.mjs'

// Call only after access to the requested record has been checked. No contents, paths, or inferred physical deletion.
export function inspectChange(db,kind,id,expected){
  if(!['memory','profile'].includes(kind)||!id)throw Error('请选择记忆或文本画像编号')
  const profile=kind==='profile'
  const row=profile
    ? db.prepare("SELECT * FROM profiles WHERE origin='text' AND entry_id=?").get(id)
    : db.prepare("SELECT rowid AS rid,* FROM memory_entries WHERE entry_type='memory' AND entry_id=?").get(id)
  if(!row)return {kind,status:'absent',version_matches:false,physical_deletion:'unknown'}
  const attributes=JSON.parse(row.attributes)
  if(profile){
    const revision=attributes.profile_revision
    const enabled=row.owner_level==='personal'?JSON.parse(row.selection??'null')?.enabled:attributes.enabled
    return {kind,status:row.status,enabled:enabled===true,revision,
      prior_versions:db.prepare('SELECT count(*) n FROM personal_profile_revisions WHERE profile_id=?').get(id).n,
      version_matches:Boolean(expected&&revision&&revision===expected)}
  }
  const item=attributes.record??{}
  const ref=memoryReference(row)
  const revision=memoryRevisionInfo({db},ref)?.revision_number
  const path=(row.workspace_id?'native/':'personal/')+row.record_id
  const wiki=db.prepare("SELECT value FROM app_settings WHERE kind='settings' AND key=?").get(directoryKey({
    workspace_id:row.workspace_id,project_id:row.project_id}))
  const entry=wiki&&directoryEntries(JSON.parse(wiki.value)).find(e=>e.id===path)
  const version=directorySourceEntry({title:row.title,definition:row.body,scope:item.scope,versions:item.versions??[]},{}).version
  const archive=item.task_id&&item.reference_original!==false&&row.project_id?
    deliverySourceId(row,item.task_id,item.delivery_kind):null
  const active=row.status==='published'&&!item.superseded_by
  return {kind,status:row.status,current:active,revision,version_matches:Boolean(expected&&revision&&String(revision)===String(expected)),
    replaced_by:item.superseded_by??null,
    indexed:!!db.prepare('SELECT 1 FROM memory_terms WHERE rowid=?').get(row.rid),
    descriptor:!!db.prepare('SELECT 1 FROM memory_descriptors WHERE active=1 AND id IN (?,?)').get(ref,
      'business:'+JSON.stringify([row.workspace_id,row.record_id])),
    wiki:!entry?'absent':!active?'obsolete':entry.version===version?'matched':'check_version',
    archived_files:archive?db.prepare("SELECT count(*) n FROM source_files WHERE archive_id=? AND version='v001'").get(archive).n:null}
}
