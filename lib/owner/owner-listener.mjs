import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {randomBytes} from 'node:crypto'
import {ownerDirectory,ownerProof,sameProof} from './owner-client.mjs'

function session(key, dispatch) {
  let nonce,challenge
  return async line => {
    if(Buffer.byteLength(line)>20*1024*1024) throw Error('本机请求太大')
    const input=JSON.parse(line)
    if(!nonce) {
      if(typeof input.nonce!=='string' || !/^[0-9a-f]{64}$/.test(input.nonce)) throw Error('无效握手')
      nonce=input.nonce
      challenge=randomBytes(32).toString('hex')
      return {challenge,proof:ownerProof(key,'server',nonce,challenge)}
    }
    if(!sameProof(input.proof,ownerProof(key,'client',nonce,challenge))) throw Error('本机凭据无效')
    nonce=null
    return dispatch(input)
  }
}

async function windowsListener(endpoint, dir, key, dispatch) {
  const source=fileURLToPath(new URL('./owner-pipe.cs',import.meta.url))
  const cmd='Add-Type -Path $env:NEBULA_PIPE_SOURCE -ErrorAction Stop; [NebulaOwnerPipe]::Run($env:NEBULA_PIPE_NAME,$env:NEBULA_PIPE_DIR,[int]$env:NEBULA_PIPE_PARENT)'
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const child=spawn(ps,['-NoProfile','-NonInteractive','-Command',cmd],{
    env:{...process.env,NEBULA_PIPE_SOURCE:source,NEBULA_PIPE_NAME:endpoint,NEBULA_PIPE_DIR:dir,NEBULA_PIPE_PARENT:String(process.pid)},
    stdio:['pipe','pipe','pipe'],windowsHide:true})
  let errorText=''
  child.stderr.on('data',chunk=>{errorText=(errorText+chunk).slice(-2048)})
  child.stdin.on('error',()=>{})
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('本机命名管道启动超时')),20000)
      child.once('error',reject)
      lines.next().then(({value})=>{clearTimeout(timer); if(value==='READY') resolve(); else reject(Error('本机命名管道启动失败 '+errorText))},reject)
    })
    let exchange=session(key,dispatch)
    child.once('exit',code=>{if(code) console.error('[memory-nebula] 本机命名管道已退出：'+errorText)})
    ;(async()=>{
      for await(const line of lines) {
        if(line==='DISCONNECT') { exchange=session(key,dispatch); continue }
        let result
        try { result=await exchange(line) } catch { result={status:403,value:{error:'本机请求被拒绝'}} }
        child.stdin.write(JSON.stringify(result)+'\n')
      }
    })().catch(()=>child.kill())
    return {stop:()=>child.kill(), available:()=>child.exitCode===null && child.signalCode===null && !child.killed}
  } catch(error) { child.kill(); throw error }
}

async function unixListener(endpoint, dir, key, dispatch) {
  await fs.mkdir(dir,{recursive:true,mode:0o700})
  const sockDir=path.dirname(endpoint)
  await fs.mkdir(sockDir,{recursive:true,mode:0o700})
  for(const directory of [dir,sockDir]) {
    const stat=await fs.lstat(directory)
    if(!stat.isDirectory() || stat.uid!==process.getuid() || stat.mode&0o077) throw Error('本机连接需要账号专用的 0700 目录')
  }
  const sockets=new Set()
  const server=net.createServer(async socket=>{
    sockets.add(socket)
    socket.setTimeout(35000,()=>socket.destroy())
    const exchange=session(key,async input=>{
      if (input.client==='data-agent' && input.method==='GET' && input.target?.startsWith('/api/memories/search?')) {
        const query=new URL(input.target,'http://localhost').searchParams
        const mode=query.get('evidence_mode')
        if (mode==='verify' || mode===null && query.get('evidence_pilot')==='1') socket.setTimeout(200000)
      }
      return dispatch(input)
    })
    try {
      let count=0
      for await(const line of createInterface({input:socket,crlfDelay:Infinity})) {
        let reply
        try { reply=await exchange(line) }
        catch {
          socket.end(JSON.stringify({status:403,value:{error:'本机请求被拒绝'}})+'\n')
          return
        }
        socket.write(JSON.stringify(reply)+'\n')
        if(++count===2) break
      }
      socket.end()
    } catch { socket.destroy() }
    finally { sockets.delete(socket) }
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(endpoint,resolve))
  await fs.chmod(endpoint,0o600)
  return {available:()=>server.listening, stop(){ for(const socket of sockets) socket.destroy(); server.close() }}
}

export async function startOwnerListener({instanceId,port,dispatch,env=process.env}) {
  if(!/^[0-9a-f-]{36}$/.test(instanceId)) throw Error('本机工具需要已认领实例编号')
  const dir=ownerDirectory(env)
  const name=randomBytes(16).toString('hex')
  const win=process.platform==='win32'
  const endpoint=win?'\\\\.\\pipe\\nebula-owner-'+name:'/tmp/nebula-owner-'+process.getuid()+'/'+name+'.sock'
  const key=randomBytes(32).toString('hex')
  const listener=await (win?windowsListener:unixListener)(endpoint,dir,key,dispatch)
  const entry={version:1,instance_id:instanceId,port,pid:process.pid,endpoint,key}
  const file=path.join(dir,instanceId+'.json'), temp=file+'.'+name+'.tmp'
  try {
    await fs.writeFile(temp,JSON.stringify(entry),{flag:'wx',mode:0o600})
    await fs.rename(temp,file)
  } catch(error) { listener.stop(); throw error }
  return {available:listener.available, async stop(){
    listener.stop()
    // 模式切换期间，新进程可能已发布自己的端点。
    try { if(JSON.parse(await fs.readFile(file,'utf8')).endpoint===endpoint) await fs.unlink(file) }
    catch(error) { if(error.code!=='ENOENT') throw error }
  }}
}
