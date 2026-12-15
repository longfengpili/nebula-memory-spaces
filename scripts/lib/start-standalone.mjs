import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

function launch(folder, log, dataDir, port) {
  const out = openSync(log + '.log', 'wx')
  try {
    const err = openSync(log + '.err.log', 'wx')
    try {
      // The supervisor stays detached, but its preload must finish before serve can run.
      const child = spawn(process.execPath, [
        '--title=nebula-' + basename(log), '--import', import.meta.url, join(folder, 'bin', 'nebula.mjs'), 'serve',
      ], {
        cwd: folder,
        env: { ...process.env, NEBULA_SPACES_DIR: dataDir, MEMORY_NEBULA_PORT: port,
          MEMORY_NEBULA_DATA_DIR: undefined, NEBULA_RESTORE_BOOT_ID: undefined, NEBULA_RELEASE_LAUNCH_LOG: log },
        detached: true,
        windowsHide: true,
        stdio: ['ignore', out, err],
      })
      child.once('error', error => {
        console.error(error.message)
        process.exitCode = 1
      })
      child.unref()
    } finally {
      closeSync(err)
    }
  } finally {
    closeSync(out)
  }
}

async function waitForRelease(log) {
  delete process.env.NEBULA_RELEASE_LAUNCH_LOG
  writeFileSync(log + '.pid.tmp', String(process.pid), { flag: 'wx' })
  renameSync(log + '.pid.tmp', log + '.pid')
  const permission = log + '.start'
  const deadline = Date.now() + 15_000
  while (!existsSync(permission)) {
    if (Date.now() >= deadline) throw Error('未收到星域启动许可')
    await setTimeout(50)
  }
  if (readFileSync(permission, 'utf8') !== String(process.pid)) {
    throw Error('星域启动许可的进程标识不符')
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  launch(...process.argv.slice(2))
} else if (process.env.NEBULA_RELEASE_LAUNCH_LOG) {
  await waitForRelease(process.env.NEBULA_RELEASE_LAUNCH_LOG)
}
