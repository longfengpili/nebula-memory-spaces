import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { allowsTeamAccess } from './team-access.mjs'
import { fail, teamRead } from './team-catalog.mjs'

// Only the effective workspace profile may nominate a report template.
function effectiveReference(service,principal,scope) {
  const profiles=teamRead(service,principal,'profiles',{},scope).workspace
  const refs=new Set()
  for(const item of profiles) {
    if(item.concept_key!=='jufocus-general-analysis-report-html-template' &&
       !/HTML.*模板|模板.*HTML/i.test(item.title)) continue
    let found=false
    for(const [,label,href] of item.definition.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)) {
      if(!label.includes('模板')) continue
      const params=new URL(href,'http://localhost').searchParams
      if(params.getAll('workspace').length!==1 || params.get('workspace')!==scope.workspace_id)
        fail(409,'模板链接的空间不符')
      for(const ref of params.getAll('memory')) {
        if(!/^source-archive:[\w-]+:v\d+$/.test(ref)) fail(409,'模板引用无效')
        refs.add(ref)
        found=true
      }
    }
    if(!found) fail(409,'空间模板缺少有效引用')
  }
  if(refs.size!==1) fail(409,'当前项目未确定唯一空间模板')
  return [...refs][0]
}

export function readReportTemplate({service,principal,refreshPrincipal,scope,input}) {
  const {workspace_id,project_id,context_id}=scope
  const workspace={layer:'workspace',workspace_id}
  const authorize=()=>{
    const active=refreshPrincipal ? refreshPrincipal() : principal
    if(!active || active.id!==principal.id) fail(401,'凭据已失效')
    if(scope.layer!=='project' || !context_id || active.client_type!=='data-agent' ||
       !allowsTeamAccess(active,'read_profile',scope) ||
       !allowsTeamAccess(active,'read_profile',workspace) ||
       !allowsTeamAccess(active,'read_source',workspace)) fail(403,'缺少模板读取权限')
    const binding=service.native.metadata(workspace_id).team_contexts?.[context_id]
    if(binding?.project_id!==project_id || binding.grant_id!==(active.owner_binding_id??active.id))
      fail(403,'当前授权与项目绑定不一致')
    if(input.id!==effectiveReference(service,active,scope)) fail(404,'模板不在当前项目有效画像中')
  }
  if(!['manifest','original'].includes(input.part)) fail(400,'模板请求无效')
  authorize()
  const manifest=service.sourceArchive.manifest(input.id)
  const owner=manifest.scope
  const files=manifest.files.filter(f=>/\.html?$/i.test(f.name))
  if(owner?.workspace_id!==workspace_id || owner.project_id || owner.context_id || files.length!==1)
    fail(404,'找不到当前空间的唯一 HTML 模板')
  const {index,name,size,sha256}=files[0]
  if(size<=0 || size>8*1024*1024) fail(413,'模板大小超限')
  const item={index,name:name.split(/[/\\]/).at(-1),size,sha256}
  if(input.part==='original') {
    const file=service.sourceArchive.file(input.id,String(index))
    const bytes=fs.readFileSync(file.path)
    if(bytes.length!==size || createHash('sha256').update(bytes).digest('hex')!==sha256)
      fail(409,'模板原件校验失败')
    item.base64=bytes.toString('base64')
  }
  authorize()
  return {scope,archive_id:input.id,files:[item]}
}
