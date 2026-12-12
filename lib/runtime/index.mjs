import { initializeProjectHttp } from './server.mjs'

export { VERSION, loadConfig, MemoryNebulaServer, start } from './server.mjs'

await initializeProjectHttp()
