import path from 'node:path'
import { PROJECT, CONTEXT } from './project-binding.mjs'
import { realDirectory, samePath } from './project-files.mjs'

export function resolveProjectContext(store, { workspace_id, project_id, context_id, work_directory }) {
  const space = store.workspace(workspace_id)
  let bindings = store.bindings(workspace_id)
  if (work_directory) {
    const work = realDirectory(work_directory)
    const device = space.storage === 'native' ? store.deviceId() : undefined
    bindings = bindings.filter(item => samePath(item.work_directory, work) &&
      (space.storage !== 'native' || item.device_id && item.device_id === device))
  } else if (!PROJECT.test(project_id ?? '') || !CONTEXT.test(context_id ?? '')) {
    throw new Error('须提供已绑定的业务目录，或同时指定项目和上下文')
  }
  const matching = bindings.filter(item =>
    (!project_id || item.project_id === project_id) && (!context_id || item.context_id === context_id))
  if (matching.length !== 1) throw new Error('工作空间内缺少唯一的项目绑定')
  const picked = matching[0]
  const actual = store.verifyBinding(space, picked)
  const platform = store.bindingPlatform(space, picked)
  const scope = { workspace_id, ...actual }
  const native = space.storage === 'native'
  return { scope, platform, native, work_directory:picked.work_directory, directory_name:path.basename(picked.work_directory) }
}
