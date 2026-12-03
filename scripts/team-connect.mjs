import { parseArgs } from 'node:util'
import { importTeamConnection } from '../lib/team-client.mjs'

const usage = '用法：node scripts/team-connect.mjs --input <签发文件> [--trust-origin <已核对的完整服务源地址>] [--replace <旧凭据 ID>]'
try {
  let args
  try {
    const parsed = parseArgs({options:{
      input:{type:'string'}, 'trust-origin':{type:'string'}, replace:{type:'string'}, help:{type:'boolean', short:'h'}
    }, tokens:true})
    if (new Set(parsed.tokens.map(token => token.name)).size !== parsed.tokens.length) throw Error()
    args = parsed.values
  } catch { throw new Error(usage) }
  if (args.help) console.log(usage)
  else {
    if (!args.input || args.replace === '') throw new Error(usage)
    const identity = await importTeamConnection(args.input, {replaceId:args.replace, trustOrigin:args['trust-origin']})
    console.log(JSON.stringify(identity, null, 2))
  }
} catch (error) {
  console.error(error.code || error instanceof TypeError ? '团队连接导入失败，请核对文件访问权限和网络连接。' : error.message)
  process.exitCode = 1
}
