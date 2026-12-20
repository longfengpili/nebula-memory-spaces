// 在可信、已标记的副本中再建一次性工作区。每个进程均从同一快照开始。
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'

const [directory,labels,repeat='2',levels='1,4,8']=process.argv.slice(2)
const root=fs.realpathSync(directory)
for(const live of [path.join(os.homedir(),'.nebula-memory-data'),process.env.NEBULA_SPACES_DIR]){
  if(live && fs.existsSync(live))assert.notEqual(fs.realpathSync(live).toLowerCase(),root.toLowerCase())
}
assert.ok(fs.existsSync(path.join(root,'.recall-evaluation')) && fs.existsSync(path.join(root,'nebula.sqlite3')))

async function serve(){
  const dir=fs.realpathSync(process.env.LOAD_RUN)
  assert.equal(path.dirname(dir),root)
  assert.match(path.basename(dir),/^load-[a-zA-Z0-9]{6}$/)
  process.env.NEBULA_SPACES_DIR=dir
  process.env.NEBULA_DATA_DIR=dir
  process.env.NEBULA_DEVICE_FILE=path.join(dir,'test-device.json')
  let external=0
  globalThis.fetch=()=>{external++;throw Error('外部请求已阻止')}
  const {handleProjectMemory,activateSqliteProjectMemory}=await import('../lib/project-memory-http.mjs')
  const {readRecallSettings,saveRecallSettings}=await import('../lib/recall/recall-settings.mjs')
  const service=activateSqliteProjectMemory()
  assert.equal(service.root,dir)
  saveRecallSettings(service,{...readRecallSettings(service),universal:process.env.LOAD_MODE==='candidate'})
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1')
    if(req.method!=='GET'||url.pathname!=='/api/memories/search'||req.headers.authorization!==process.env.LOAD_TOKEN){
      res.writeHead(403).end()
      return
    }
    await handleProjectMemory(req,res,url,{dataDir:dir,sqliteMemory:true,mcpDirs:[]})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  process.send(server.address().port)
  process.on('message',message=>{
    if(message==='close'){
      server.close(()=>{service.database.close();process.disconnect()})
    }else process.send({peak:process.resourceUsage().maxRSS/1024,external,cpu:process.cpuUsage()})
  })
  process.on('disconnect',()=>server.close())
}

async function main(){
  const {scope,cases}=JSON.parse(fs.readFileSync(labels,'utf8'))
  const widths=levels.split(',').map(Number)
  assert.ok(widths.every(n=>Number.isInteger(n)&&n>0&&n<=32))
  assert.ok(Number.isInteger(+repeat)&&+repeat>0&&cases.length>=Math.max(...widths))
  const dir=fs.mkdtempSync(path.join(root,'load-'))
  fs.cpSync(path.join(root,'sources'),path.join(dir,'sources'),{recursive:true})
  const measured=[]
  const quality=[]
  for(const mode of ['baseline','candidate','candidate','baseline']){
    const db=new DatabaseSync(path.join(root,'nebula.sqlite3'),{readOnly:true})
    try{await backup(db,path.join(dir,'nebula.sqlite3'))}finally{db.close()}
    const token=randomUUID()
    const proc=fork(import.meta.filename,process.argv.slice(2),{env:{...process.env,LOAD_MODE:mode,LOAD_TOKEN:token,LOAD_RUN:dir}})
    const ended=once(proc,'exit')
    const message=()=>Promise.race([once(proc,'message').then(([value])=>value),ended.then(()=>{throw Error('服务提前退出')})])
    try{
      const port=await message()
      const stats=()=>{proc.send('stats');return message()}
      async function request(query,session,extra={},reject=false){
        const params=new URLSearchParams({...scope,scope:'project',query,session_id:session,mode:'hybrid',
          include_personal:'true',top_k:'5',evidence_mode:'off',...extra})
        const response=await fetch('http://127.0.0.1:'+port+'/api/memories/search?'+params,{
          headers:{authorization:token},signal:AbortSignal.timeout(30000)})
        const result=await response.json()
        if(reject){
          assert.equal(response.status,400)
          assert.match(result.error,/原范围/)
          assert.ok(!result.hits)
          return
        }
        assert.equal(response.status,200,'意外的 HTTP 状态 '+response.status)
        assert.ok(Array.isArray(result.hits)&&!result.evidence_request)
        return result
      }
      const signature=result=>JSON.stringify([result.hits.map(hit=>hit.path),result.recall])
      const references=[]
      let first=0,found=0,falsePositives=0
      for(const {query,expected} of cases){
        const result=await request(query,'serial')
        const ids=result.hits.map(hit=>hit.path)
        assert.ok(ids.every(Boolean)&&['lexical','time','graph','profile'].every(k=>Array.isArray(result.recall?.[k])))
        first+=Number(ids[0]===expected)
        found+=Number(ids.includes(expected))
        falsePositives+=Number(!expected&&ids.length>0)
        references.push(signature(result))
      }
      console.log(JSON.stringify({mode,first,found,falsePositives}))
      quality.push({mode,first,found,falsePositives})
      for(const width of widths){
        const times=[]
        let cursor=0
        const startCpu=(await stats()).cpu
        const start=performance.now()
        await Promise.all(Array.from({length:width},async(_,lane)=>{
          while(cursor<cases.length*Number(repeat)){
            const index=cursor++%cases.length
            const begin=performance.now()
            const result=await request(cases[index].query,'lane-'+lane)
            times.push(performance.now()-begin)
            assert.ok(signature(result)===references[index],'并发结果或四路依据漂移，题号 '+(index+1))
          }
        }))
        const seconds=(performance.now()-start)/1000
        const {peak,external,cpu}=await stats()
        assert.equal(external,0)
        times.sort((a,b)=>a-b)
        const round=n=>Number(n.toFixed(2))
        const row={mode,width,count:times.length,p95:round(times[Math.ceil(times.length*.95)-1]),
          rps:round(times.length/seconds),peak:round(peak),external,
          cpuMsPerRequest:round((cpu.user+cpu.system-startCpu.user-startCpu.system)/1000/times.length)}
        measured.push(row)
        console.log(JSON.stringify(row))
      }
      if(mode==='candidate'){
        const lanes=Array.from({length:Math.max(...widths)},(_,i)=>'test-'+i)
        await Promise.all(lanes.map(async session=>{
          const {next_context}=await request(cases[0].query,session)
          assert.ok(next_context,'首题需有命中且主题明确')
          const follow={query_context:next_context}
          await request('怎么核验','other-'+session,follow,true)
          const result=await request('怎么核验',session,follow)
          assert.equal(result.query_analysis.original_query,'怎么核验')
        }))
      }
    }finally{
      if(proc.connected)proc.send('close')
      assert.equal((await ended)[0],0)
    }
  }
  assert.deepEqual(quality[0],quality[3])
  assert.deepEqual(quality[1],quality[2])
  assert.ok(quality[1].first>=quality[0].first && quality[1].found>=quality[0].found &&
    quality[1].falsePositives<=quality[0].falsePositives,'召回质量回退')
  for(const width of widths){
    const worst=(mode,key)=>Math.max(...measured.filter(r=>r.mode===mode&&r.width===width).map(r=>r[key]))
    for(const [key,limit] of [['p95',1.15],['peak',1.10]]){
      assert.ok(worst('candidate',key)<=worst('baseline',key)*limit,width+' 并发 '+key+' 超出门槛')
    }
  }
}

if(process.send && process.env.LOAD_RUN)await serve()
else await main()
