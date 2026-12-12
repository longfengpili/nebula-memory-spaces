import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../../bin/nebula.mjs', import.meta.url))

export function supervise(store, options) {
  const lock = store.acquire()
  try {
    const state = store.initialize(options)
    if (state.confirmed.mode === 'setup') {
      const escaped = store.codeFile.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''")
      console.info('查看一次性部署码：' + (process.platform === 'win32' ? 'Get-Content -LiteralPath ' : 'cat -- ') + "'" + escaped + "'")
    }
  } catch (error) { lock.close(); throw error }
  let child, timer, forceStop, next, stopping = false
  function closeWorker() {
    if (!child || forceStop) return
    if (child.connected) child.send('stop', () => {})
    forceStop = setTimeout(() => child.kill('SIGKILL'), 5000)
  }
  function stop() {
    stopping = true
    closeWorker()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  function launch(runId = '') {
    next = null
    const running = fork(cli, ['serve','--mode-worker', runId], { stdio:['inherit','inherit','inherit','ipc'], windowsHide:true })
    child = running
    function armDeadline() {
      clearTimeout(timer)
      const {pending} = store.read()
      if (pending) timer = setTimeout(() => {
        if (store.read().pending?.id === pending.id) {
          next = ''
          closeWorker()
        }
      }, Math.max(0, pending.expiresAt - Date.now()))
    }
    armDeadline()
    running.on('message', message => {
      if (message === 'staged') return armDeadline()
      if (message !== 'switch' || stopping || next !== null) return
      const {pending} = store.read()
      if (!pending) return
      next = pending.id
      closeWorker()
    })
    running.once('error', () => { process.exitCode = 1 })
    running.once('close', (code, signal) => {
      clearTimeout(timer)
      clearTimeout(forceStop)
      forceStop = null
      const {pending} = store.read()
      if (!stopping && next && pending?.id === next && pending.expiresAt > Date.now()) return launch(next)
      if (pending) {
        store.rollback()
        if (!stopping) return launch()
      }
      lock.close()
      process.removeListener('SIGTERM', stop)
      process.removeListener('SIGINT', stop)
      process.exitCode = stopping ? 0 : code ?? (signal ? 1 : 0)
    })
  }
  launch()
}
