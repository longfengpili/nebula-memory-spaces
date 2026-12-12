import { memoryDataRoot } from '../storage-paths.mjs'
import { ModeController, ModeStore } from './mode-runtime.mjs'
import { supervise } from './mode-supervisor.mjs'
import { start } from './server.mjs'

export function runServerCli([option, value, ...extra]) {
  if (extra.length || (option && !['--rotate-setup-code','--reset-admin-from-file','--restore-backup','--mode-worker'].includes(option)) ||
      (value !== undefined && !['--reset-admin-from-file','--mode-worker'].includes(option))) {
    throw new Error('未知服务参数，请使用 --help 查看可用命令')
  }
  const store = new ModeStore(memoryDataRoot())
  if (option === '--rotate-setup-code') {
    console.log('初始化码文件已更新：' + store.rotateCode())
  } else if (option === '--reset-admin-from-file') {
    if (!value) throw new Error('请提供部署账号可读的受限凭据文件路径')
    store.resetAdmin(value)
    console.log('管理员凭据已重设')
  } else if (option !== '--mode-worker') {
    supervise(store, {restored:option === '--restore-backup' || Boolean(process.env.NEBULA_RESTORE_BOOT_ID)})
  } else {
    if (!process.send) throw new Error('候选服务必须由启动器启动')
    const controller = new ModeController(store,value,() => process.send('switch'))
    controller.onStage = () => process.send('staged')
    const starting = start({standaloneRestore:true}, controller)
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
