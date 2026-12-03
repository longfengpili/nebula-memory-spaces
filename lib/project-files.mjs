import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const readable = value => typeof value === 'string' && Boolean(value.trim())
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
export const realDirectory = location => {
  if (!readable(location) || !path.isAbsolute(location)) throw new Error('目录须使用绝对路径')
  const resolved = fs.realpathSync(location)
  if (!fs.statSync(resolved).isDirectory()) throw new Error('目标不是目录')
  return resolved
}
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value
export const samePath = (a, b) => pathKey(a) === pathKey(b)

export function writeJson(file, value, replace = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  try {
    if (replace) fs.renameSync(temporary, file)
    else fs.linkSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}
