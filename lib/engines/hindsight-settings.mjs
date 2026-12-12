import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const runtimeHome = path.join(os.homedir(), '.nebula-memory-runtime')
const sharedFile = path.join(runtimeHome, 'config.json')

function readJson(file) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置须为 JSON 对象')
  return value
}

function readSharedConfig(strict) {
  try {
    const config = readJson(sharedFile)
    if ('hindsight' in config && (!config.hindsight || typeof config.hindsight !== 'object' || Array.isArray(config.hindsight))) {
      throw new Error('hindsight 配置须为 JSON 对象')
    }
    return config
  } catch (error) {
    if (strict && error.code !== 'ENOENT') throw new Error('无法读取共享配置：' + error.message)
    return {}
  }
}

export function readHindsightSettings() {
  return readSharedConfig(false).hindsight ?? {}
}

export function saveHindsightSettings(update) {
  const config = readSharedConfig(true)
  const hindsight = { ...config.hindsight, ...update }
  fs.mkdirSync(runtimeHome, { recursive: true })
  const temporary = sharedFile + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temporary, JSON.stringify({ ...config, hindsight }, null, 2) + '\n', { flag:'wx', mode:0o600 })
    fs.renameSync(temporary, sharedFile)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
  return hindsight
}
