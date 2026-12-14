import { spawn } from 'node:child_process'
import { closeSync, openSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [folder, log, dataDir, port] = process.argv.slice(2)
const out = openSync(log + '.log', 'wx')
const err = openSync(log + '.err.log', 'wx')
try {
  // Detach the supervisor from the deployment command and its output pipes.
  const child = spawn(process.execPath, [join(folder, 'bin', 'nebula.mjs'), 'serve'], {
    cwd: folder,
    env: { ...process.env, NEBULA_SPACES_DIR: dataDir, MEMORY_NEBULA_PORT: port,
      MEMORY_NEBULA_DATA_DIR: undefined, NEBULA_RESTORE_BOOT_ID: undefined },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, err],
  })
  child.once('error', error => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.once('spawn', () => {
    child.unref()
    writeFileSync(log + '.pid.tmp', String(child.pid), { flag: 'wx' })
    renameSync(log + '.pid.tmp', log + '.pid')
  })
} finally {
  closeSync(out)
  closeSync(err)
}
