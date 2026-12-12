import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'

export function ownerDirectory(env = process.env, home = os.homedir()) {
  const directory=path.resolve(env.NEBULA_OWNER_DIRECTORY || path.join(home, '.nebula-memory', 'owner-instances'))
  return process.platform==='darwin' ? directory.replace(/^\/(var|tmp)\//,'/private/$1/') : directory
}

export function ownerProof(key, ...parts) {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(parts.join('\n')).digest('hex')
}

export function sameProof(left, right) {
  return typeof left === 'string' && /^[a-f0-9]{64}$/.test(left) &&
    timingSafeEqual(Buffer.from(left,'hex'), Buffer.from(right,'hex'))
}

export function resolveOwner({port, instanceId, env=process.env, home=os.homedir()}={}) {
  const dir=ownerDirectory(env,home)
  const id=instanceId || env.NEBULA_INSTANCE_ID
  if(instanceId && env.NEBULA_INSTANCE_ID && instanceId!==env.NEBULA_INSTANCE_ID)
    throw Error('明确指定的实例与当前项目绑定不匹配')
  const selectedPort=port ?? (env.MEMORY_NEBULA_PORT ? Number(env.MEMORY_NEBULA_PORT) : null)
  let files
  try {
    const stat=fs.lstatSync(dir)
    if (!stat.isDirectory() || path.relative(dir,fs.realpathSync(dir)) ||
        process.platform !== 'win32' && (stat.uid!==process.getuid() || (stat.mode & 0o077))) throw Error('本机连接目录权限无效')
    files=fs.readdirSync(dir)
  } catch(error) {
    if(error.code==='ENOENT' && !id) return null
    throw error
  }
  const matches=[]
  for(const name of files.filter(v=>/^[a-f0-9-]{36}\.json$/.test(v))) {
    const file=path.join(dir,name), stat=fs.lstatSync(file)
    if(!stat.isFile() || process.platform!=='win32' && (stat.uid!==process.getuid() || (stat.mode&0o077))) throw Error('本机连接文件权限无效')
    const entry=JSON.parse(fs.readFileSync(file,'utf8'))
    if(entry.version!==1 || name!==entry.instance_id+'.json' || !/^[0-9a-f]{64}$/.test(entry.key)) throw Error('本机连接登记无效')
    if(id && entry.instance_id!==id || selectedPort!==null && entry.port!==selectedPort) continue
    if(process.platform==='win32' ? !/^\\\\\.\\pipe\\nebula-owner-[a-f0-9]{32}$/.test(entry.endpoint) :
        !/^\/tmp\/nebula-owner-\d+\/[a-f0-9]{32}\.sock$/.test(entry.endpoint)) throw Error('本机传输地址无效')
    try { process.kill(entry.pid,0) } catch(error) { if(error.code==='ESRCH') continue; throw error }
    matches.push(entry)
  }
  if(matches.length>1) throw Error('有多个本机星域，请用 NEBULA_INSTANCE_ID 或 MEMORY_NEBULA_PORT 选择实例')
  if(!matches.length && id) throw Error('已选择的本机星域未运行或目标不匹配')
  return matches[0] ?? null
}

export async function ownerRequest(entry, client, method, target, body, extraHeaders={}) {
  let socket
  const start=Date.now()
  for(;;) {
    socket=net.createConnection(entry.endpoint)
    try { await once(socket,'connect'); break }
    catch(error) {
      socket.destroy()
      if(process.platform!=='win32' || !['EBUSY','ENOENT'].includes(error.code) ||
          Date.now()-start>(error.code==='ENOENT'?1500:35000)) throw error
      await delay(30)
    }
  }
  const timeout=setTimeout(()=>socket.destroy(Error('本机连接超时')),35000)
  const lines=createInterface({input:socket,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read() {
    const {value,done}=await lines.next()
    if(done) throw Error('本机星域连接中断')
    return JSON.parse(value)
  }
  try {
    const nonce=randomBytes(32).toString('hex')
    socket.write(JSON.stringify({nonce})+'\n')
    const hello=await read()
    if(!sameProof(hello.proof,ownerProof(entry.key,'server',nonce,hello.challenge))) throw Error('本机服务身份不匹配')
    const proof=ownerProof(entry.key,'client',nonce,hello.challenge)
    socket.write(JSON.stringify({proof,client,method,target,body,headers:extraHeaders})+'\n')
    const result=await read()
    if(result.status<200 || result.status>=300) throw Error(result.value?.error || '本机星域请求失败')
    return result.value
  } finally { clearTimeout(timeout); socket.destroy() }
}
