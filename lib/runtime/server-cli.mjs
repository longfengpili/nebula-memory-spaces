import { memoryDataRoot } from '../storage-paths.mjs'
import { ModeController, ModeStore } from './mode-runtime.mjs'
import { supervise } from './mode-supervisor.mjs'
import { start } from './server.mjs'

export function runServerCli() {
  const store = new ModeStore(memoryDataRoot())
  if (process.argv[2] === '--rotate-setup-code') {
    console.log('初始化码文件已更新：' + store.rotateCode())
  } else if (process.argv[2] === '--reset-admin-from-file') {
    if (!process.argv[3]) throw new Error('请提供部署账号可读的受限凭据文件路径')
    store.resetAdmin(process.argv[3])
    console.log('管理员凭据已重设')
  } else if (process.argv[2] !== '--mode-worker') {
    supervise(store, {restored:process.argv[2] === '--restore-backup' || Boolean(process.env.NEBULA_RESTORE_BOOT_ID)})
  } else {
    if (!process.send) throw new Error('候选服务必须由启动器启动')
    const controller = new ModeController(store,process.argv[3],() => process.send('switch'))
    controller.onStage = () => process.send('staged')
    const starting = start({}, controller)
    const shutdown = async () => {
      const instance = await starting.catch(() => null)
      await instance?.stop()
      process.exit(0)
    }
    process.once('disconnect', shutdown)
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    process.on('message', msg => { if (msg === 'stop') shutdown() })
    starting
    .then((instance) => {
      controller.ready = true
      if (instance.reused) process.exit(0)
    })
    .catch((error) => {
      console.error('[memory-nebula] failed to start:', error)
      process.exit(1)
    })
  }
}
