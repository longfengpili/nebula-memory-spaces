import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { routes } from '../lib/memory-http-routes.mjs'
import { renderIndex, verifyGuide, verifyDocument, verifyServerPaths } from '../scripts/http-contract-index.mjs'

const source = readFileSync(new URL('../lib/runtime/server.mjs', import.meta.url), 'utf8')
assert.throws(() => renderIndex({ ...routes, future: ['GET', '/api/future'] }), /缺少契约 future/)
assert.throws(() => verifyServerPaths(source + "\nif (pathname === '/new-runtime') {}"), /运行时路径未登记/)
const document = renderIndex()
assert.throws(() => verifyDocument(document.replace('/events', '/wrong'), document), /文档未同步/)
const guide = readFileSync(new URL('../docs/api-architecture.html',import.meta.url),'utf8')
assert.throws(()=>verifyGuide(guide.replaceAll('/api/profiles/applicable','/api/invalid/profile')),/架构图缺少/)
verifyGuide(guide)
verifyServerPaths(source)
verifyDocument(readFileSync(new URL('../docs/http-contract-index.md', import.meta.url), 'utf8'), document)
console.log('HTTP 契约覆盖、故障注入与文档同步检查通过')
