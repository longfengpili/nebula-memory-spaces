
import fs from 'node:fs'
import { typedReviewId } from '../lib/reviews/review-resources.mjs'
import path from 'node:path'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { parseArgs } from 'node:util'
import { auditRelations, checkMaintenancePath } from '../lib/relations/relation-maintenance.mjs'
import { memoryRootFingerprint } from '../lib/storage-paths.mjs'

const usage = '用法：node scripts/relation-maintenance.mjs audit|candidates|show|review --data-root <数据根> [参数]'
const { values, positionals } = parseArgs({ allowPositionals:true,options:{
  'data-root':{type:'string'}, 'workspace-id':{type:'string'},
  'project-id':{type:'string'}, port:{type:'string'}, id:{type:'string'}, decision:{type:'string'},
  reviewer:{type:'string'}, reason:{type:'string'}, 'replace-existing':{type:'boolean'},
  output:{type:'string'}, record:{type:'boolean'}, help:{type:'boolean'}
} })
const command = positionals[0]
async function run() {
  if (values.help) return console.log(usage)
  if (positionals.length!==1 || !values['data-root'] || !['audit','candidates','show','review'].includes(command)) {
    throw new Error(usage)
  }
  const root = fs.realpathSync(values['data-root'])
  const workspace_id = values['workspace-id']
  const project_id = values['project-id']
  if (command === 'audit') {
    const output = values.output && checkMaintenancePath(root,values.output)
    const selection = { workspaceId:workspace_id,projectId:project_id }
    let result
    if (values.record) {
      if (!fs.existsSync(path.join(root,'nebula.sqlite3'))) throw new Error('星域主库不存在')
      const database = MemoryDatabase.open(root)
      try { result = database.relationMaintenance.recordAudit(selection) }
      finally { database.close() }
    } else result = auditRelations(root,selection)
    const report = JSON.stringify(result,null,2)+'\n'
    if (output) fs.writeFileSync(output,report,{flag:'wx',mode:0o600})
    else process.stdout.write(report)
    return
  }
  const port = Number(values.port)
  if (!Number.isInteger(port) || port<1 || port>65535 || !workspace_id || !project_id ||
      (command !== 'candidates' && !values.id)) throw new Error('候选操作须给出端口、空间、项目和需要的候选编号')
  const address = 'http://127.0.0.1:'+port
  const prefix = '/api/reviews'
  const headers = { 'x-nebula-memory-root':memoryRootFingerprint(root) }
  const scope = { workspace_id,project_id }
  const detail = prefix+'/'+encodeURIComponent(typedReviewId('relation',{...scope,id:values.id}))
  let response
  if (command === 'review') {
    if (!values.decision || !values.reviewer || !values.reason) throw new Error('审核须给出决定、审核人和理由')
    response = await fetch(address+detail+'/decisions',{ method:'POST',signal:AbortSignal.timeout(10000),
      headers:{ ...headers,'content-type':'application/json',origin:address },
      body:JSON.stringify({ ...scope,id:values.id,decision:values.decision,reviewer:values.reviewer,
        reason:values.reason, ...(values['replace-existing'] ? { replace_existing:true } : {}) })
    })
  } else {
    const query = new URLSearchParams({...scope,kind:'relation',status:'all'})
    response = await fetch(address+(command==='show' ? detail : prefix+'?'+query),
      { headers,signal:AbortSignal.timeout(10000) })
  }
  const data = await response.json()
  if (!response.ok) throw new Error(data.error ?? '星域关系维护入口返回 HTTP '+response.status)
  process.stdout.write(JSON.stringify(data,null,2)+'\n')
}
try { await run() }
catch (error) { process.stderr.write(error.message+'\n'); process.exitCode = 1 }
