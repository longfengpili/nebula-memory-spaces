import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memoryRequest } from './lib/memory-http-routes.mjs'
// 星云 MCP stdio 兼容入口。默认连接本机 MEMORY_NEBULA_PORT（8898）。
// 项目工具沿用已登记的绑定，统一召回和分类写入由同一个本机星云服务处理。

import { defaultMcpDirectory, isPersonalProfileDirectory, legacyMcpHasData, mcpMemoryDirectory, memoryRootFingerprint } from './lib/storage-paths.mjs'
import { ProjectMemory } from './lib/project-memory.mjs'

const projectMemory = new ProjectMemory()
const workspaceField = { type:'string', description:'指定已登记的工作空间 ID' }
const projectScopeFields = {
  workspace_id:workspaceField,
  work_directory:{ type:'string', description:'已绑定的业务绝对目录。也可同时指定 project_id 和 context_id' },
  project_id:{ type:'string', description:'当前项目 ID' },
  context_id:{ type:'string', description:'当前上下文 ID' }
}
const profileLayers = {
  personal:['personal'],
  workspace:['personal','workspace'],
  project:['personal','workspace','project']
}
const retiredNamespace = { type:'string', description:'旧库参数已停用，请使用记忆分类或项目范围' }
const writeScopes = ['personal_profile', 'personal_knowledge', 'business_knowledge']

const SERVER_INFO = {
  name: 'agent-memory',
  version: '2.0.0',
}

// MCP 协议版本（当前规范）
const PROTOCOL_VERSION = '2024-11-05'

function assertLegacyMcpReady() {
  for (const dir of new Set([defaultMcpDirectory(), mcpMemoryDirectory()])) {
    if (!isPersonalProfileDirectory(dir) && legacyMcpHasData(dir)) {
      throw new Error('旧 MCP 记忆库或命名空间仍有记录，请确认分类并完成迁移后再使用统一入口')
    }
  }
}

function scopedArgs(args) {
  const input = { ...args, workspace_id:args.workspace_id ?? process.env.NEBULA_WORKSPACE_ID }
  if (input.workspace_id === 'default') delete input.workspace_id
  return input
}

async function nebula(endpoint, { query, body, authorization } = {}) {
  const port = authorization?.port ?? Number(process.env.MEMORY_NEBULA_PORT || 8898)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('星云端口无效')
  const url = new URL(endpoint, 'http://127.0.0.1:' + port)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  let response
  try {
    const headers = authorization ? { authorization:'Bearer '+authorization.token,
      'x-nebula-inspector-instance':authorization.instance_id } : { 'x-nebula-memory-root':memoryRootFingerprint() }
    if (body) headers['content-type'] = 'application/json'
    response = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(15000), headers,
      ...(body ? { method:'POST', body:JSON.stringify(body) } : {}) })
  } catch {
    throw new Error('无法连接本机星云，请启动服务并核对 MEMORY_NEBULA_PORT')
  }
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || '星云请求失败')
  return result
}

const reply = value => ({ content:[{ type:'text', text:typeof value === 'string' ? value : JSON.stringify(value) }] })

// ── stdio 行缓冲读写 ─────────────────────────────────────────────────────
// MCP stdio transport：每行一个 JSON-RPC 消息（LF 分隔），无 Content-Length 头
// （那是 LSP 的做法；MCP stdio 用换行分隔的 JSON）。

function readStdinLines(onLine) {
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (line.trim()) onLine(line)
    }
  })
  process.stdin.on('end', () => { if (buf.trim()) onLine(buf) })
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

// ── JSON-RPC 响应助手 ────────────────────────────────────────────────────
function ok(id, result) { send({ jsonrpc: '2.0', id, result }) }
function err(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }) }

// ── MCP 工具定义 ─────────────────────────────────────────────────────────
const TOOLS = [
  {
    name:'get_relation_inspection_queue',
    description:'查看已授权星域实例的全项目 AI 巡检队列。返回待处理、处理中、失败和待审核数量。',
    inputSchema:{ type:'object',properties:{},additionalProperties:false },
    annotations:{ readOnlyHint:true,openWorldHint:false }
  },
  {
    name:'claim_relation_inspection_task',
    description:'在用户明确要求处理巡检任务时，从已授权实例领取一项任务。返回当前记忆证据和领取凭证。',
    inputSchema:{ type:'object',properties:{},additionalProperties:false },
    annotations:{ destructiveHint:false,idempotentHint:false,openWorldHint:false }
  },
  {
    name:'submit_relation_inspection_result',
    description:'提交一项已领取任务的判断、跳过或重试结果。建议由星域人工审核。',
    inputSchema:{ type:'object',additionalProperties:false,required:['id','lease'],properties:{
      id:{ type:'string',description:'已领取的任务编号' },
      lease:{ type:'string',description:'该次领取凭证' },
      retry:{ type:'boolean',description:'执行中断时请求重试' },
      result:{ oneOf:[
        {type:'object',required:['skip'],additionalProperties:false,properties:{skip:{const:true}}},
        {type:'object',required:['action','type','reason','quotes'],additionalProperties:false,properties:{
          action:{type:'string',enum:['add','keep','replace','remove']},
          type:{type:'string',enum:['same','difference','reference','related','update']},
          reason:{type:'string',maxLength:1200},
          quotes:{type:'object',required:['from','to'],additionalProperties:false,properties:{
            from:{type:'string',maxLength:600},to:{type:'string',maxLength:600}
          }}
        }}
      ] }
    }},
    annotations:{ destructiveHint:false,idempotentHint:true,openWorldHint:false }
  },
  {
    name: 'search_project_memories',
    description: '在已绑定的项目上下文中只读检索正式业务记忆。',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectScopeFields, query: { type: 'string' }, version: { type: 'string' },
        as_of: { type: 'string', description: '在指定 YYYY-MM-DD 业务时点有效的口径' },
        recent: { type: 'boolean', description: '在同一业务层级内优先最近收录的相关记忆' },
        updated_after: { type: 'string', description: '只检索该 ISO 8601 时间起正式更新的条目' },
        mode: { type: 'string', enum: ['hybrid', 'lexical'], description: '四路召回或原有词法检索' },
        layered: { type: 'boolean', description: '检索当前项目、关联场景和空间记忆' },
        include_personal: { type: 'boolean', description: '分层检索时同时查看个人方法' },
        top_k: { type: 'integer', minimum: 1, maximum: 30 }
      },
      required: ['query']
    }
  },
  {
    name:'get_profiles',
    description:'按个人、空间或已绑定项目读取适用画像，默认分别返回一层、两层或三层。',
    inputSchema:{
      type:'object',
      properties:{
        ...projectScopeFields,
        scope:{ type:'string',enum:Object.keys(profileLayers),description:'画像查询范围' },
        layer:{ type:'string',enum:profileLayers.project,description:'可选，仅展示所选范围内的一层画像' }
      },
      required:['scope']
    }
  },
  {
    name:'submit_memory',
    description:'写入明确分类的记忆。业务知识需要项目授权，提交后等待确认。',
    inputSchema:{
      type:'object',
      properties:{
        ...projectScopeFields,
        scope:{ type:'string', enum:writeScopes },
        text:{ type:'string', description:'要记住的内容' },
        title:{ type:'string', description:'个人知识或业务知识的标题' },
        applicability:{ type:'string', description:'业务知识的适用范围' },
        concept_key:{ type:'string', description:'业务知识概念标识，使用字母、数字、下划线或连字符' },
        importance:{ type:'number', minimum:0, maximum:1, description:'画像记忆的重要性' },
        tags:{ type:'array', items:{ type:'string' }, description:'画像记忆标签' },
        namespace:retiredNamespace
      },
      required:['scope', 'text']
    }
  },
  {
    name:'search_memories',
    description:'通过星云统一检索可见记忆。指定工作空间或绑定时按相应范围检索。',
    inputSchema:{
      type:'object',
      properties:{ ...projectScopeFields, query:{ type:'string' }, limit:{ type:'number' },
        namespace:retiredNamespace },
      required:['query']
    }
  },
  {
    name:'stats',
    description:'统计星云当前可见目录的条目和关系。',
    inputSchema:{ type:'object', properties:{ workspace_id:workspaceField, namespace:retiredNamespace } }
  }
]

function filterProfileLayer(profile, layer) {
  if (!layer) return profile
  return { scope:profile.scope, [layer]:profile[layer],
    conflicts:profile.conflicts.filter(conflict=>conflict.variants.some(item=>item.profile_kind===layer)) }
}

async function getProfiles(args, input) {
  const { scope,layer } = args
  if (typeof scope !== 'string' || !Object.hasOwn(profileLayers,scope)) throw new Error('请选择画像查询范围')
  if (layer !== undefined && !profileLayers[scope].includes(layer)) throw new Error('所选画像层级超出查询范围')
  if (scope === 'personal') {
    if ([args.workspace_id,args.project_id,args.context_id,args.work_directory].some(value=>value != null)) {
      throw new Error('个人画像查询无需项目或空间范围')
    }
    const personal = await nebula(memoryRequest('personal-profile'))
    return { scope:{ kind:'personal' },personal:personal.items,conflicts:personal.conflicts }
  }
  if (scope === 'workspace') {
    if (!input.workspace_id || args.context_id != null || args.work_directory != null) {
      throw new Error('空间画像范围须指定空间，可选项目，不能指定绑定目录或上下文')
    }
    const [workspace,personal] = await Promise.all([
      nebula(memoryRequest('workspace-profile',{ workspace_id:input.workspace_id,project_id:input.project_id })),
      layer === 'workspace' ? null : nebula(memoryRequest('personal-profile'))
    ])
    const result = { scope:workspace.scope,workspace:workspace.items,conflicts:workspace.conflicts }
    if (personal) result.personal = personal.items
    return filterProfileLayer(result,layer)
  }
  const binding = projectMemory.resolve(input).scope
  const profiles = await nebula(memoryRequest('analysis-profile',binding))
  return filterProfileLayer(profiles,layer)
}

const inspectionTools = new Map([
  ['get_relation_inspection_queue','relation-inspector-status'],
  ['claim_relation_inspection_task','relation-inspector-claim'],
  ['submit_relation_inspection_result','relation-inspector-finish']
])

function inspectionAuthorization() {
  const file = process.env.NEBULA_INSPECTOR_AUTH_FILE ?? path.join(os.homedir(),'.data-agent','nebula-inspector.json')
  let config
  try { config = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) }
  catch { throw new Error('未读取到巡检 Agent 授权，请从星域记忆维护页面签发并导入') }
  if (config?.schema_version!==1 || !Number.isInteger(config.port) || config.port<1 || config.port>65535 ||
      typeof config.instance_id!=='string' || !/^[a-f0-9]{64}$/.test(config.instance_id) ||
      typeof config.token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(config.token)) {
    throw new Error('巡检 Agent 授权文件格式无效')
  }
  return config
}

async function callTool(name, args) {
  const operation = inspectionTools.get(name)
  if (operation) {
    const authorization = inspectionAuthorization()
    const body = operation==='relation-inspector-status' ? undefined :
      operation==='relation-inspector-claim' ? {} : args
    const response = await nebula(memoryRequest(operation,{},Boolean(body)),{ body,authorization })
    if (response.instance_id!==authorization.instance_id) throw new Error('星域实例不匹配')
    return reply(response)
  }
  const input = scopedArgs(args)
  if (name === 'search_project_memories') {
    const { scope } = projectMemory.resolve(input)
    const { work_directory, ...parameters } = input
    return reply(await nebula(memoryRequest('search', { ...parameters, ...scope, client_source:'mcp' })))
  }
  if (name === 'get_profiles') return reply(await getProfiles(args,input))
  if (args.namespace != null && String(args.namespace).trim()) throw new Error('旧 MCP 命名空间已停用')
  if (name === 'submit_memory') {
    if (!writeScopes.includes(input.scope)) throw new Error('请明确指定记忆分类 scope')
    if (typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > 64 * 1024) {
      throw new Error('记忆正文无效或超出长度限制')
    }
    assertLegacyMcpReady()
    if (input.scope === 'business_knowledge') {
      if (!input.workspace_id) throw new Error('业务知识须指定已绑定的工作空间和业务目录')
      const { scope } = projectMemory.resolve(input)
      return reply(await nebula(memoryRequest('submit-project-note', scope, true), { body:{ ...input, ...scope } }))
    }
    if (args.workspace_id && args.workspace_id !== 'default' || args.project_id || args.context_id || args.work_directory) {
      throw new Error('个人记忆请直接选择个人分类，清除项目范围')
    }
    if (input.scope === 'personal_profile') {
      return reply(await nebula('/api/personal/profile', { body:{ text:input.text, scope:input.scope,
        importance:input.importance, tags:input.tags } }))
    }
    return reply(await nebula(memoryRequest('save-personal-memory', {}, true), { body:input }))
  }
  if (name === 'search_memories') {
    if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 2000) {
      throw new Error('查询须为 1 至 2000 字')
    }
    assertLegacyMcpReady()
    const query = { query:input.query, top_k:Math.max(1, Math.min(30, Math.trunc(Number(input.limit) || 6))),
      client_source:'mcp' }
    let operation = 'global-recall'
    if (input.work_directory || input.context_id) {
      const { scope } = projectMemory.resolve(input)
      Object.assign(query, scope, { mode:'hybrid' })
      operation = 'search'
    } else if (input.workspace_id) {
      Object.assign(query, { workspace_id:input.workspace_id, project_id:input.project_id })
      operation = 'overview-search'
    } else if (input.project_id) {
      throw new Error('项目检索须指定已绑定的工作空间')
    }
    const { hits } = await nebula(memoryRequest(operation, query))
    const lines = await Promise.all(hits.map(async (hit, i) => {
      const text = operation === 'global-recall'
        ? (await nebula(memoryRequest('catalog-source', { id:hit.id }))).text
        : hit.definition
      return `${i + 1}. [${hit.level}] ${text || hit.title} (score ${hit.score ?? 0})`
    }))
    return reply(lines.join('\n') || '(无匹配记忆)')
  }
  if (name === 'stats') {
    assertLegacyMcpReady()
    const { items, edges } = await nebula(memoryRequest('catalog'))
    if (input.workspace_id) projectMemory.workspace(input.workspace_id)
    const selected = input.workspace_id ? items.filter(item => item.workspace_id === input.workspace_id) : items
    const ids = new Set(selected.map(item => item.id))
    return reply({ nodes:selected.length, edges:edges.filter(([from, to]) => ids.has(from) && ids.has(to)).length })
  }
  if (['forget', 'restore', 'compact'].includes(name)) throw new Error('旧 MCP 库维护工具已停用，请使用星云记忆管理')
  throw new Error('未知 MCP 工具')
}

async function main() {
  if (process.argv[2] === 'compact') throw new Error('旧 MCP 库压缩命令已停用')
  readStdinLines(async (line) => {
    let msg
    try { msg = JSON.parse(line) } catch { return } // 忽略无法解析的行
    const { id, method, params } = msg

    // 通知（无 id）→ 不回复
    if (id == null) return

    try {
      switch (method) {
        case 'initialize':
          ok(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          })
          break
        case 'tools/list':
          ok(id, { tools: TOOLS })
          break
        case 'tools/call': {
          const { name, arguments: args } = params || {}
          const result = await callTool(name, args || {})
          ok(id, result)
          break
        }
        case 'ping':
          ok(id, {})
          break
        default:
          err(id, -32601, `method not found: ${method}`)
      }
    } catch (e) {
      err(id, -32603, e.message || String(e))
    }
  })
}

main().catch((e) => { console.error(e); process.exit(1) })
