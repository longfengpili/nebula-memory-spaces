import {runSmartReviews} from '../reviews/smart-review.mjs'
import http from 'node:http'
import { CORS, sendJson } from './server-response.mjs'
import { readRestoreJson, restorePaths } from '../backup/restore-journal.mjs'

export class ServerLifecycle {
  async listen() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch((error) => {
          console.error('[memory-nebula] request failed:', error)
          if (!res.headersSent) sendJson(res, 500, { error: error.message })
          else { try { res.end() } catch { /* ignore */ } }
        })
      })
      server.once('error', reject)
      server.listen(this.port, this.cfg.host, () => {
        this.server = server
        const address = server.address()
        if (address && typeof address === 'object') this.port = address.port
        resolve()
      })
    })
  }

  startTimers(relationMaintenance) {
    if (relationMaintenance) {
      let retryAfter = 0
      let aiRetryAfter = 0
      const runRelationMaintenance = () => {
        if (this.restoreClosing || this.memoryRestore?.applying) return
        const at = Date.now()
        const service=this.teamGateway?.service
        try {
          if(service?.descriptors && service.configRecord('recall-settings','current')?.universal) service.descriptors.batch()
        } catch { console.warn('[memory-nebula] 知识描述生成失败，稍后重试') }
        try {
          if(service?.database && service.configRecord?.('settings','smart-review'))runSmartReviews(service,1)
        }catch{ console.warn('[memory-nebula] 智能审核未完成，稍后重试') }
        if (at>=retryAfter) {
          try { relationMaintenance.runDue(at) }
          catch {
            retryAfter = at + 5 * 60 * 1000
            console.warn('[memory-nebula] 关系巡检失败，将重试')
          }
        }
        if (at>=aiRetryAfter) {
          try { relationMaintenance.runAiDue(at) }
          catch {
            aiRetryAfter = at + 5 * 60 * 1000
            console.warn('[memory-nebula] AI 关系任务排队失败，将重试')
          }
        }
        if (this.inspectionModel) {
          this.runInspectionModel(relationMaintenance).catch(()=>console.warn('[memory-nebula] 内置巡检执行失败，可在运行记录中查看'))
        }
      }
      this.relationStartup = setTimeout(runRelationMaintenance,0)
      this.relationTimer = setInterval(runRelationMaintenance,60 * 1000)
      this.relationStartup.unref()
      this.relationTimer.unref()
    }
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      this.tick().catch((e) => console.warn('[memory-nebula] tick failed:', e.message))
    }, this.cfg.refreshMs)
    this.timer.unref?.()
  }

  serveEvents(res) {
    res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    res.write(': connected\n\n')
    this.currentState().then((state) => {
      res.write(`data: ${JSON.stringify({ ...state, type: 'hello' })}\n\n`)
    })
    this.clients.add(res)
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n') } catch { /* ignore */ } }, 15000)
    heartbeat.unref?.()
    const cleanup = () => { clearInterval(heartbeat); this.clients.delete(res) }
    req_on_close(res, cleanup)
  }

  afterRestoreResponse(res,ticket) {
    res.once('finish',()=>this.restartForRestore(ticket))
    res.once('close',()=>{
      if(!res.writableFinished) this.memoryRestore.abortSwitch(ticket,new Error('确认响应中断，原库保持可用'))
    })
  }

  async restartForRestore(ticket) {
    this.restoreClosing=true
    try {
      await this.inspectionModel?.stop()
      await this.memoryRestore.activate(ticket)
      for(const client of this.clients) client.end()
      await new Promise(resolve=>this.server.close(resolve))
      this.server=null
      if(readRestoreJson(restorePaths(ticket.root).lock)?.id!==ticket.id) {
        await this.listen()
        throw new Error('恢复登记已取消，原库保持可用')
      }
      this.stop()
      process.exit(0)
    } catch(error) {
      this.memoryRestore.abortSwitch(ticket,error)
      this.restoreClosing=false
      this.inspectionModel?.resume()
    }
  }

  stop() {
    const inspection = this.inspectionModel?.stop().catch(()=>{})
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    clearTimeout(this.relationStartup)
    clearInterval(this.relationTimer)
    clearTimeout(this.backupTimer)
    for (const client of this.clients) { try { client.end() } catch { /* ignore */ } }
    this.clients.clear()
    let listening
    if (this.server) {
      const server = this.server
      listening = new Promise(resolve => server.close(resolve))
      this.server = null
    }
    return Promise.all([listening,inspection,this.engine.close().catch(() => {})])
  }
}

// req.on('close') 的辅助（避免 close 时再写）
function req_on_close(res, fn) {
  res.rawReq?.on?.('close', fn)
  res.on('close', fn)
  res.on('error', fn)
}
