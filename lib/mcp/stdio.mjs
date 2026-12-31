import { resolveTeamClient } from '../team-client.mjs'
import {ownerRequest,resolveOwner} from '../owner/owner-client.mjs'
import {AsyncLocalStorage} from 'node:async_hooks'
import { canListReviews, teamToolCall, teamToolOperation } from '../team/team-mcp.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { memoryRequest, selectMemorySearch } from '../memory-http-routes.mjs'
import { readInspectionAuthorization, requestInspection } from '../inspection/client.mjs'
// 星云 MCP stdio 兼容入口。默认连接本机 MEMORY_NEBULA_PORT（8898）。
// 项目工具沿用已登记的绑定，统一召回和分类写入由同一个本机星云服务处理。

import { defaultMcpDirectory, isPersonalProfileDirectory, legacyMcpHasData, mcpMemoryDirectory, memoryRootFingerprint } from '../storage-paths.mjs'
import { ProjectMemory } from '../project-memory.mjs'
import { mcpInspectionTasks, mcpTools, writeScopes } from '../team/team-mcp-tools.mjs'

const teamConnection = await resolveTeamClient('mcp',{autoOwner:false})
const selectedInstance = new AsyncLocalStorage()
let legacyMemory
function legacyService() { return legacyMemory ??= new ProjectMemory() }

async function contextScope(input) {
  const owner=selectedInstance.getStore()?.owner
  if(!owner) return legacyService().resolve(input).scope
  const params=new URLSearchParams()
  for(const key of ['workspace_id','project_id','context_id','work_directory'])
    if(input[key]!==undefined) params.set(key,input[key])
  return ownerRequest(owner,'mcp','GET','/api/owner/context?'+params)
}
const SERVER_INFO = {
  name: 'agent-memory',
  version: '2.0.0',
}

// MCP 协议版本（当前规范）
const PROTOCOL_VERSION = '2024-11-05'

function assertLegacyMcpReady() {
  if(selectedInstance.getStore()?.owner) return
  for (const dir of new Set([defaultMcpDirectory(), mcpMemoryDirectory()])) {
    if (!isPersonalProfileDirectory(dir) && legacyMcpHasData(dir)) {
      throw new Error('旧 MCP 记忆库或命名空间仍有记录，请确认分类并完成迁移后再使用统一入口')
    }
  }
}

function scopedArgs(args) {
  const input = { ...args }
  const workspace=args.workspace_id ?? process.env.NEBULA_WORKSPACE_ID
  if (workspace !== undefined) input.workspace_id=workspace
  if (input.workspace_id === 'default') delete input.workspace_id
  return input
}

async function nebula(endpoint, { query, body } = {}) {
  const port = selectedInstance.getStore()?.port ?? Number(process.env.MEMORY_NEBULA_PORT || 8898)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('星云端口无效')
  const url = new URL(endpoint, 'http://127.0.0.1:' + port)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  const owner=selectedInstance.getStore()?.owner
  if(owner) {
    const headers=process.env.NEBULA_SPACES_DIR ? {'x-nebula-memory-root':memoryRootFingerprint()} : {}
    return ownerRequest(owner,'mcp',body?'POST':'GET',url.pathname+url.search,body,headers)
  }
  let response
  try {
    const headers = { 'x-nebula-memory-root':memoryRootFingerprint() }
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
async function getProfiles(args, input) {
  const { scope,layer,work_directory,context_id } = args
  if (context_id!==undefined && (typeof context_id!=='string' || !context_id.trim())) throw new Error('目录上下文无效')
  if (scope!=='project' && work_directory!==undefined) throw new Error('此画像查询范围无需绑定目录')
  const target = scope==='personal' ? args : input
  const range = scope==='project' && work_directory
    ? await contextScope(input)
    : {workspace_id:target.workspace_id,project_id:target.project_id,context_id}
  return nebula(memoryRequest('applicable-profiles',{scope,layer,...range}))
}

const inspectionTools = new Map([
  ['get_inspection_queue','relation-inspector-status'],
  ['claim_inspection_task','relation-inspector-claim'],
  ['submit_inspection_result','relation-inspector-finish']
])

async function callTool(name, args) {
  let binding
  if(typeof args.work_directory==='string' && ['search_memories','get_applicable_profiles','submit_memory'].includes(name)) {
    const file=path.join(args.work_directory,'.data-agent','memory-binding.json')
    if(fs.existsSync(file)) {
      const record=JSON.parse(fs.readFileSync(file,'utf8'))
      binding=record.schema_version===2 ? record.active : record.schema_version===1 && {...record.nebula,project_id:record.project_id,context_id:record.context_id}
      if(!binding) throw Error('项目尚未绑定星域')
      if(binding.team_url && binding.team_url!==teamConnection?.url) throw Error('项目绑定的远端星域与已配置连接不匹配')
      if(!binding.team_url && teamConnection || binding.port && process.env.MEMORY_NEBULA_PORT && binding.port!==Number(process.env.MEMORY_NEBULA_PORT))
        throw Error('项目绑定的实例与明确指定的连接不匹配')
    }
  }
  if (teamConnection) {
    if(binding?.team_url) {
      const {work_directory,...scoped}=args
      for(const key of ['workspace_id','project_id','context_id']) {
        if(scoped[key] && scoped[key]!==binding[key]) throw Error('项目绑定范围不匹配')
        scoped[key]=binding[key]
      }
      args=scoped
    }
    const personalOrGlobal=['personal','global'].includes(args.scope) || args.layer==='personal'
    const input=personalOrGlobal || !['search_memories','get_applicable_profiles','submit_memory','create_profile'].includes(name) ? args : scopedArgs(args)
    return reply(await teamToolCall(name,input,teamConnection))
  }
  const owner=resolveOwner({port:binding?.port,instanceId:binding?.instance_id})
  if(owner && binding && args.work_directory) {
    const expected={workspace_id:binding.workspace_id || args.workspace_id,project_id:binding.project_id,
      context_id:binding.context_id,work_directory:args.work_directory}
    const proof=await ownerRequest(owner,'mcp','GET','/api/owner/context?'+new URLSearchParams(expected),undefined,
      process.env.NEBULA_SPACES_DIR ? {'x-nebula-memory-root':memoryRootFingerprint()} : {})
    if(['workspace_id','project_id','context_id'].some(key=>expected[key]!==proof[key])) throw Error('本机星域未核验该目录绑定')
  }
  return selectedInstance.run({owner,port:binding?.port ?? owner?.port},()=>callLocalTool(name,args))
}

async function callLocalTool(name,args) {
  if(['list_reviews','get_review','get_review_source'].includes(name)){
    const {route,input}=teamToolOperation(name,args)
    return reply(await nebula('/api/'+route,{query:input}))
  }
  const operation = inspectionTools.get(name)
  if (operation) {
    if (operation==='relation-inspector-claim' && args.capabilities!==undefined &&
        (!Array.isArray(args.capabilities) || !args.capabilities.length || args.capabilities.some(task=>!mcpInspectionTasks.includes(task)))) {
      throw new Error('当前 MCP 工具支持关系巡检和画像推荐')
    }
    const authorization = readInspectionAuthorization()
    const body = operation==='relation-inspector-status' ? undefined :
      operation==='relation-inspector-claim' ? {capabilities:args.capabilities === undefined ? mcpInspectionTasks : args.capabilities} : args
    return reply(await requestInspection(operation,body,authorization))
  }
  const input = scopedArgs(args)
  const wikiTools={get_wiki_index:'wiki-index',get_wiki_topic:'wiki-topic',get_memory:'catalog-source',
    report_memory_input:'report-input',get_memory_source:'catalog-source',verify_wiki_evidence:'wiki-verify',get_verification_receipt:'verification-receipt',validate_memory_adoption:'validate-adoption'}
  if (Object.hasOwn(wikiTools,name)) {
    const op=wikiTools[name]
    if (op==='report-input'||op==='wiki-verify'||op==='validate-adoption') return reply(await nebula(memoryRequest(op,{},true),{body:args}))
    if (op==='catalog-source' && args.project_id) args={...args,scope:args.context_id?'context':'project'}
    const value=await nebula(memoryRequest(op,args))
    return reply(name==='get_memory'?{item:value}:value)
  }
  if (name === 'get_applicable_profiles') return reply(await getProfiles(args,input))
  if (args.namespace != null && String(args.namespace).trim()) throw new Error('旧 MCP 命名空间已停用')
  if (name === 'create_profile') {
    assertLegacyMcpReady()
    const allowed=['layer','source_type','title','text','tags','importance']
    if (args.layer!=='personal' || args.source_type!=='text' || Object.keys(args).some(key=>!allowed.includes(key))) {
      throw new Error('MCP 仅允许创建个人文本画像')
    }
    return reply(await nebula(memoryRequest('create-profile',{},true),{body:args}))
  }
  if (name === 'submit_memory') {
    if (!writeScopes.includes(input.scope)) throw new Error('请明确指定记忆分类 scope')
    if (typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > 64 * 1024) {
      throw new Error('记忆正文无效或超出长度限制')
    }
    assertLegacyMcpReady()
    if (input.scope === 'project') {
      if (!input.workspace_id) throw new Error('业务知识须指定已绑定的工作空间和业务目录')
      const scope = await contextScope(input)
      return reply(await nebula(memoryRequest('submit-project-note', scope, true), { body:{ ...input, ...scope } }))
    }
    if (args.workspace_id && args.workspace_id !== 'default' || args.project_id || args.context_id || args.work_directory) {
      throw new Error('个人记忆请直接选择个人分类，清除项目范围')
    }
    return reply(await nebula(memoryRequest('save-personal-memory', {}, true), { body:{scope:'personal',title:input.title,text:input.text,confirm_comparison:input.confirm_comparison} }))
  }
  if (name === 'search_memories') {
    if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 2000) {
      throw new Error('查询须为 1 至 2000 字')
    }
    assertLegacyMcpReady()
    const {query,version,as_of,known_at,recent,updated_after,mode,layered,include_personal,top_k,limit}=input
    const defaultRange=input.work_directory || input.context_id ? 'context' : input.project_id ? 'project' :
      input.workspace_id ? 'workspace' : 'global'
    const scope=input.scope ?? defaultRange
    const target=(scope==='global' || scope==='personal') && input.scope!==undefined
      ? scopedArgs({...args,workspace_id:args.workspace_id ?? 'default'}) : input
    if (input.work_directory!==undefined && scope!=='context') throw new Error('业务目录仅用于上下文检索')
    for (const key of ['workspace_id','project_id','context_id','work_directory']) {
      if (target[key]!==undefined && (typeof target[key]!=='string' || !target[key].trim())) throw new Error('检索范围无效')
    }
    const ids=scope==='context' ? await contextScope(target) : {
      workspace_id:target.workspace_id,project_id:target.project_id,context_id:target.context_id
    }
    const selected=selectMemorySearch({scope,...ids,query,query_context:input.query_context,session_id:input.session_id,
      domains:input.domains,knowledge_types:input.knowledge_types,intent:input.intent,explain:input.explain,version,as_of,known_at,recent,updated_after,mode,layered,include_personal,
      top_k:top_k ?? (limit!==undefined ? Math.max(1,Math.min(30,Math.trunc(Number(limit) || 6))) : undefined),
      client_source:'mcp',track_usage:input.track_usage===true?'true':undefined,include_wiki_index:input.include_wiki_index,wiki_revision:input.wiki_revision})
    return reply(await nebula(memoryRequest(selected.operation,selected.args)))
  }
  if (name === 'get_memory_stats') {
    assertLegacyMcpReady()
    const { items, edges } = await nebula(memoryRequest('catalog'))
    if (input.workspace_id) {
      const owner=selectedInstance.getStore()?.owner
      if(owner) await ownerRequest(owner,'mcp','GET','/api/owner/workspace?workspace_id='+encodeURIComponent(input.workspace_id))
      else legacyService().workspace(input.workspace_id)
    }
    const selected = input.workspace_id ? items.filter(item => item.workspace_id === input.workspace_id) : items
    const ids = new Set(selected.map(item => item.id))
    return reply({ nodes:selected.length, edges:edges.filter(([from, to]) => ids.has(from) && ids.has(to)).length })
  }
  if (['forget', 'restore', 'compact'].includes(name)) throw new Error('旧 MCP 库维护工具已停用，请使用星云记忆管理')
  throw new Error('未知 MCP 工具')
}

export async function runStdio() {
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
          ok(id, { tools: mcpTools(Boolean(teamConnection),!teamConnection || await canListReviews(teamConnection)) })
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
