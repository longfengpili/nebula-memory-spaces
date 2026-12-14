import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { memoryRequest } from '../memory-http-routes.mjs'
import { mcpInspectionTasks } from '../team/team-mcp-tools.mjs'

const defaultFile = () => path.join(os.homedir(),'.nebula-memory','inspection-auth.json')
const legacyFile = () => path.join(os.homedir(),'.data-agent','nebula-inspector.json')

export function readInspectionAuthorization(file = process.env.NEBULA_INSPECTOR_AUTH_FILE ??
    (fs.existsSync(defaultFile()) ? defaultFile() : legacyFile())) {
  let config
  try { config = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) }
  catch { throw new Error('未读取到巡检授权，请核对授权文件路径及格式') }
  if (config?.schema_version!==1 || !Number.isInteger(config.port) || config.port<1 || config.port>65535 ||
      typeof config.instance_id!=='string' || !/^[a-f0-9]{64}$/.test(config.instance_id) ||
      typeof config.token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(config.token)) {
    throw new Error('巡检授权文件格式无效')
  }
  const {schema_version,instance_id,port,token}=config
  return {schema_version,instance_id,port,token}
}

export async function requestInspection(operation, input, authorization) {
  const endpoint=memoryRequest(operation,input,Boolean(input))
  const url=new URL(endpoint,'http://127.0.0.1:'+authorization.port)
  const headers={authorization:'Bearer '+authorization.token,'x-nebula-inspector-instance':authorization.instance_id}
  if (input) headers['content-type']='application/json'
  let response
  try {
    response=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000),
      ...(input ? {method:'POST',body:JSON.stringify(input)} : {})})
  } catch { throw new Error('无法连接本机星域，请检查已授权实例的端口和运行状态') }
  const status=`HTTP ${response.status}`
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{})
    const message=response.status===401 || response.status===403
      ? '巡检 Agent 授权无效，请核对目标实例和授权文件'
      : '巡检请求失败'
    throw new Error(`${message}（${status}）`)
  }
  if (response.status===204 || response.status===205) throw new Error(`巡检响应为空（${status}）`)
  let result
  try { result=await response.json() }
  catch { throw new Error(`巡检响应不是有效 JSON（${status}）`) }
  if (result?.instance_id!==authorization.instance_id || !result.result || typeof result.result!=='object' ||
      Array.isArray(result.result)) throw new Error('星域实例或巡检响应不匹配')
  return result
}

function saveAuthorization(file, authorization) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
  const temporary=file+'.'+randomUUID()+'.tmp'
  try {
    fs.writeFileSync(temporary,JSON.stringify(authorization),{flag:'wx',mode:0o600})
    fs.renameSync(temporary,file)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

function readSubmission(file) {
  let result
  try { result=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) }
  catch { throw new Error('无法读取巡检结果 JSON，请核对文件和格式') }
  if (!result || typeof result!=='object' || Array.isArray(result) || typeof result.id!=='string' || !result.id ||
      Object.keys(result).some(key=>!['id','lease','result','retry'].includes(key))) throw new Error('巡检回传仅接受任务编号、领取凭证及结果')
  return result
}

const usage=`用法：nebula inspect <connect|status|claim|finish> [选项]
  connect --input <授权文件>
  status
  claim [--capability <任务类型>]
  finish --input <结果 JSON 文件>
  所有子命令支持 --auth-file <已导入授权路径>。`

export async function runInspectionCli(args) {
  const [action,...options]=args
  if (!action || action==='help' || args.includes('--help')) return console.log(usage)
  if (!['connect','status','claim','finish'].includes(action)) throw new Error('未知巡检命令，请使用 inspect --help')
  const definitions={'auth-file':{type:'string'}}
  if (action==='connect' || action==='finish') definitions.input={type:'string'}
  if (action==='claim') definitions.capability={type:'string',multiple:true}
  const {values}=parseArgs({args:options,options:definitions})
  const file=values['auth-file'] ?? process.env.NEBULA_INSPECTOR_AUTH_FILE
  let result
  if (action==='connect') {
    if (!values.input) throw new Error('请通过 --input 提供授权文件的本机路径')
    const authorization=readInspectionAuthorization(values.input)
    const verified=await requestInspection('relation-inspector-status',undefined,authorization)
    saveAuthorization(file ?? defaultFile(),authorization)
    result={authorized:true,port:authorization.port,...verified}
  } else {
    const authorization=readInspectionAuthorization(file)
    if (action==='status') result={port:authorization.port,...await requestInspection('relation-inspector-status',undefined,authorization)}
    if (action==='claim') {
      const capabilities=values.capability ?? mcpInspectionTasks
      if (capabilities.some(task=>!mcpInspectionTasks.includes(task))) throw new Error('巡检任务类型无效')
      result=await requestInspection('relation-inspector-claim',{capabilities},authorization)
    }
    if (action==='finish') {
      if (!values.input) throw new Error('请通过 --input 提供巡检结果的本机路径')
      result=await requestInspection('relation-inspector-finish',readSubmission(values.input),authorization)
    }
  }
  console.log(JSON.stringify(result,null,2))
}
