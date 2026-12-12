import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export class DataAgentSetup {
  async run(action, args, { command, index, boundRoot:root }) {
    if (!root || !path.isAbsolute(root)) throw new Error('尚未配置本机 data-agent 入口')
    const platform = fs.realpathSync(root)
    const entry = path.join(platform, 'data_agent', '__main__.py')
    if (!fs.lstatSync(entry, { throwIfNoEntry: false })?.isFile()) throw new Error('当前 data-agent 安装缺少页面接入入口')
    const flags = index ? ['--index', index] : []
    let result
    try {
      result = await execute('python', ['-E', '-B', '-X', 'utf8', '-m', 'data_agent', 'memory', command, ...flags, action, ...args], {
        cwd: platform, encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 2 * 1024 * 1024
      })
    } catch (error) {
      const reason = error.stderr?.trim()
      throw new Error(reason && reason.length <= 500 ? reason : 'data-agent 项目接入失败，请核对本机配置后重试')
    }
    return JSON.parse(result.stdout)
  }

  async verifyDelivery({ task_id, kind }, binding, platform) {
    if (typeof task_id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(task_id) ||
        !['calculation', 'formal'].includes(kind)) throw new Error('自动入库须提供 data-agent 的任务标识和类型')
    const result = await this.run('verify-delivery', [
      '--work-directory', binding.work_directory, '--task-id', task_id, '--kind', kind
    ], {
      command: 'capture', index: binding.data_agent_index ?? path.join(platform, 'project-index.json'), boundRoot: platform
    })
    if (!Array.isArray(result.items)) throw new Error('data-agent 未返回有效的交付证据')
    return result
  }

}
