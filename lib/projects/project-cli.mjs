import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ProjectMemory } from '../project-memory.mjs'

const usage = `用法：node bin/nebula.mjs project <命令> [选项]
  list
  create --workspace <id> --name <名称> [--native] [--data-agent-root <绝对路径>]
  rename --workspace <id> --name <名称>
  attach --workspace <id> --data-agent-root <绝对路径>
  register --data-agent-root <绝对路径> [--index <索引绝对路径>] [--workspace <id> --project-id <ID> --context-id <ID> --port <端口>] --work-directory <绝对路径>[--native] [--reattach-platform] [--claim-device]（由 data-agent 调用）
  bind --workspace <id> --work-directory <绝对路径>
  projects --workspace <id>
  annotate --workspace <id> --work-directory <绝对路径> --page <原文相对路径> [--profile|--no-profile] [--alias <别名>] [--version <版本>] [--valid-from <日期> --validity-ref <依据> [--valid-to <日期>]]
  profile --workspace <id> --work-directory <绝对路径>
  search --workspace <id> --work-directory <绝对路径> --query <问题> [--version <版本>] [--as-of <业务生效日>] [--known-at <含时区时间>] [--recent] [--mode hybrid|lexical] [--top-k 5] [--layered] [--include-personal] [--rebuild]
  查询也支持 --project-id <ID> --context-id <ID> 代替 --work-directory`

export function runProjectCli(args) {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      index: { type:'string' }, port: { type:'string' }, native: { type: 'boolean' }, 'reattach-platform': { type: 'boolean' }, 'claim-device': { type: 'boolean' }, workspace: { type: 'string' }, name: { type: 'string' }, 'data-agent-root': { type: 'string' },
      'work-directory': { type: 'string' }, 'project-id': { type: 'string' }, 'context-id': { type: 'string' },
      query: { type: 'string' }, version: { type: 'string', multiple: true }, 'top-k': { type: 'string' },
      recent: { type: 'boolean' }, mode: { type: 'string' }, 'as-of': { type: 'string' }, 'known-at': { type:'string' },
      'valid-from': { type: 'string' }, 'valid-to': { type: 'string' }, 'validity-ref': { type: 'string' },
      'clear-validity': { type: 'boolean' },
      page: { type: 'string' }, alias: { type: 'string', multiple: true },
      profile: { type: 'boolean' }, 'no-profile': { type: 'boolean' },
      'clear-aliases': { type: 'boolean' }, 'clear-versions': { type: 'boolean' },
      layered: { type: 'boolean' }, 'include-personal': { type: 'boolean' }, rebuild: { type: 'boolean' }, help: { type: 'boolean' }
    }
  })
  const [command] = positionals
  if (v.help || !command) {
    console.log(usage)
    return
  }
  const service = new ProjectMemory()
  const validityFlags = v['valid-from'] != null || v['valid-to'] != null || v['validity-ref'] != null
  const input = {
    storage: v.native ? 'native' : undefined, workspace_id: v.workspace, name: v.name, data_agent_root: v['data-agent-root'],
    reattach_platform: v['reattach-platform'], claim_device: v['claim-device'], work_directory: v['work-directory'], project_id: v['project-id'], context_id: v['context-id'],
    query: v.query, as_of:v['as-of'], known_at:v['known-at'], version: v.version?.[0], recent: v.recent, mode: v.mode, top_k: v['top-k'], rebuild: v.rebuild,
    layered: v.layered || v['include-personal'], include_personal: v['include-personal'], path: v.page, aliases: v['clear-aliases'] ? [] : v.alias,
    versions: v['clear-versions'] ? [] : v.version,
    project_profile: v['no-profile'] ? false : v.profile,
    validity: v['clear-validity'] ? null : validityFlags ? { from:v['valid-from'], to:v['valid-to'], evidence:v['validity-ref'] } : undefined
  }
  const commands = {
    list: () => service.workspaces(),
    create: () => service.createWorkspace(input),
    rename: () => service.rename(input),
    attach: () => service.attach(input),
    register: () => service.registerDataAgent(input),
    bind: () => service.bind(input),
    projects: () => service.projects(input.workspace_id),
    annotate: () => service.annotate(input),
    profile: () => service.profile(input),
    search: () => service.search(input, 'cli')
  }
  if (v.index !== undefined && command !== 'register') throw new Error('仅注册命令可指定登记索引')
  if (command === 'register') input.data_agent_index = v.index ?? path.join(
    process.env.DATA_AGENT_HOME || path.join(os.homedir(), '.data-agent'), 'project-index.json')
  if (command !== 'register' && (v['reattach-platform'] || v['claim-device'])) throw new Error('仅注册命令可更新平台路径')
  if (v.port !== undefined && command !== 'register') throw new Error('仅注册命令可核对端口')
  if (command === 'register' && [v.workspace,v['project-id'],v['context-id'],v.port].some(value=>value !== undefined)) {
    if (!v.workspace || !v['project-id'] || !v['context-id'] || !/^\d+$/.test(v.port ?? '')) throw new Error('注册须同时核对空间、项目、上下文和端口')
    input.target = { workspace_id:v.workspace, project_id:v['project-id'], context_id:v['context-id'], port:Number(v.port) }
  }
  if ((validityFlags || v['clear-validity']) && command !== 'annotate') throw new Error('仅记忆标记命令可登记生效区间')
  if (validityFlags && v['clear-validity']) throw new Error('生效区间登记与清除选项冲突')
  if (v['as-of'] != null && command !== 'search') throw new Error('仅检索命令可指定业务时点')
  if (command === 'search' && v.version?.length > 1) throw new Error('检索只接受一个版本')
  if (command === 'annotate' && (v.profile && v['no-profile'] ||
      v.alias && v['clear-aliases'] || v.version && v['clear-versions'])) throw new Error('记忆标记选项冲突')
  if (!Object.hasOwn(commands, command) || positionals.length !== 1) throw new Error('未知命令')
  console.log(JSON.stringify(commands[command](), null, 2))
}
