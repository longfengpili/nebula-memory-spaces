import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const defaults = Object.freeze({ auto_strengthen: true, auto_forget: true })

export function createMemoryBehaviorReader() {
  const root = process.env.NEBULA_SPACES_DIR || path.join(os.homedir(), '.nebula-memory-spaces')
  const file = path.resolve(root, 'settings', 'memory-behavior.json')
  let previous = defaults
  return function readMemoryBehavior() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      const autoStrengthen = raw.auto_strengthen !== false
      const autoForget = raw.auto_forget !== false
      let pausedAt
      if (!autoForget) {
        pausedAt = Number.isFinite(raw.auto_forget_paused_at) && raw.auto_forget_paused_at > 0
          ? raw.auto_forget_paused_at
          : previous.auto_forget_paused_at ?? fs.statSync(file).mtimeMs
      }
      previous = { auto_strengthen: autoStrengthen, auto_forget: autoForget, auto_forget_paused_at: pausedAt }
    } catch (error) {
      // A missing file is an unconfigured install. A transient read or parse failure keeps the last valid settings.
      if (error.code === 'ENOENT') previous = defaults
    }
    return previous
  }
}
