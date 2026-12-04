import { parseArgs } from 'node:util'
import { importTeamConnection,loginOwnerApi } from '../lib/team-client.mjs'

const usage = '用法：node scripts/team-connect.mjs --owner-url <本人星域地址> 或 --input <签发文件> [--trust-origin <服务源地址>]；替换连接时加 --replace <旧凭据 ID>'
try {
  let args
  try {
    const parsed = parseArgs({options:{
      input:{type:'string'}, 'owner-url':{type:'string'}, 'trust-origin':{type:'string'}, replace:{type:'string'}, help:{type:'boolean', short:'h'}
    }, tokens:true})
    if (new Set(parsed.tokens.map(token => token.name)).size !== parsed.tokens.length) throw Error()
    args = parsed.values
  } catch { throw new Error(usage) }
  if (args.help) console.log(usage)
  else {
    if (Boolean(args.input) === Boolean(args['owner-url']) || (args['owner-url'] && args['trust-origin']) || args.replace === '') throw new Error(usage)
    const identity = args['owner-url'] ? await loginOwnerApi(args['owner-url'],{replaceId:args.replace}) :
      await importTeamConnection(args.input, {replaceId:args.replace, trustOrigin:args['trust-origin']})
    console.log(JSON.stringify(identity, null, 2))
  }
} catch (error) {
  console.error(error.code || error instanceof TypeError ? '团队连接导入失败，请核对文件访问权限和网络连接。' : error.message)
  process.exitCode = 1
}
