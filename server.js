import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initializeServerEntry } from './lib/runtime/server.mjs'

export { VERSION, loadConfig, MemoryNebulaServer, start } from './lib/runtime/server.mjs'

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false
    return path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
  } catch {
    return false
  }
})()

await initializeServerEntry(invokedDirectly)
if (invokedDirectly) {
  const { runServerCli } = await import('./lib/runtime/server-cli.mjs')
  runServerCli()
}
