// 本人连接只授予当前已登记的原生业务范围。巡检和网页管理各自认证。
const permissions = Object.freeze(['read_memory', 'write_memory', 'read_profile', 'write_profile', 'read_source', 'read_receipt'])

export function ownerPrincipal(service, {id, client, client_type}) {
  const grants = [{layer:'personal', permissions}]
  for (const {workspace_id, storage} of service.workspaces()) {
    if (storage !== 'native') continue
    grants.push({layer:'workspace', workspace_id, permissions})
    for (const project_id of Object.keys(service.native.metadata(workspace_id).projects ?? {})) {
      grants.push({layer:'project', workspace_id, project_id, permissions})
    }
  }
  return {id, actor_id:'instance-owner', actor_name:'实例本人', owner_binding_id:'instance-owner',
    client, client_type, isAdmin:false, reviewReader:client_type==='api'||client_type==='mcp', grants}
}
