import { runStdio } from './lib/mcp/stdio.mjs'

runStdio().catch((e) => { console.error(e); process.exit(1) })
