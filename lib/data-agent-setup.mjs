import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const nebulaRoot = fileURLToPath(new URL('../', import.meta.url))
const directoryId = /^[a-f0-9]{64}$/

export class DataAgentSetup {
  constructor({ root = process.env.NEBULA_DATA_AGENT_ROOT, index = process.env.NEBULA_DATA_AGENT_INDEX,
    attachedRoot = () => undefined } = {}) {
    this.root = root
    this.index = index
    this.attachedRoot = attachedRoot
  }

  providerRoot() {
    return this.root || this.attachedRoot()
  }

  async run(action, args = [], { file = 'nebula_setup.py', index = this.index, fallbackRoot } = {}) {
    const root = this.providerRoot() || fallbackRoot
    if (!root || !path.isAbsolute(root)) throw new Error('尚未配置本机 data-agent 入口')
    const platform = fs.realpathSync(root)
    const script = path.join(platform, 'tools', file)
    if (!fs.lstatSync(script, { throwIfNoEntry: false })?.isFile()) throw new Error('当前 data-agent 安装缺少页面接入入口')
    const flags = index ? ['--index', index] : []
    let result
    try {
      result = await execute('python', ['-X', 'utf8', script, ...flags, action, ...args], {
        cwd: platform, encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 2 * 1024 * 1024
      })
    } catch (error) {
      const reason = error.stderr?.trim()
      throw new Error(reason && reason.length <= 500 ? reason : 'data-agent 项目接入失败，请核对本机配置后重试')
    }
    return JSON.parse(result.stdout)
  }

  async directories() {
    if (!this.providerRoot()) return { available: false, items: [] }
    const { items } = await this.run('directories')
    if (!Array.isArray(items)) throw new Error('data-agent 未返回有效的项目目录列表')
    return { available: true, items }
  }

  async verifyDelivery({ task_id, kind }, binding, platform) {
    if (typeof task_id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(task_id) ||
        !['calculation', 'formal'].includes(kind)) throw new Error('自动入库须提供 data-agent 的任务标识和类型')
    const result = await this.run('verify-delivery', [
      '--work-directory', binding.work_directory, '--task-id', task_id, '--kind', kind
    ], {
      file: 'knowledge_memory_capture.py', index: path.join(platform, 'project-index.json'), fallbackRoot: platform
    })
    if (!Array.isArray(result.items)) throw new Error('data-agent 未返回有效的交付证据')
    return result.items
  }

  async bind({ directory_id, workspace_id, project_id }, port) {
    if (typeof directory_id !== 'string' || !directoryId.test(directory_id)) throw new Error('请选择 data-agent 登记的业务目录')
    const result = await this.run('bind', [
      '--directory-id', directory_id, '--workspace', workspace_id, '--project-id', project_id,
      '--nebula-root', nebulaRoot, '--port', String(port)
    ])
    if (result.scope?.workspace_id !== workspace_id || result.scope?.project_id !== project_id ||
        !/^C[0-9]+$/.test(result.scope?.context_id ?? '')) throw new Error('data-agent 返回的项目绑定不匹配')
    return result
  }
}
