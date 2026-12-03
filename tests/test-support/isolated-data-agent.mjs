import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'

// Isolate the real user's registry and machine ID, including CLI subprocesses started by these tests.
const root = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-test-user-'))
const previous = {}
for (const [key,value] of Object.entries({
  DATA_AGENT_HOME:path.join(root,'data-agent'),
  NEBULA_DATA_AGENT_INDEX:path.join(root,'data-agent','project-index.json'),
  NEBULA_DEVICE_FILE:path.join(root,'device.json')
})) {
  previous[key] = process.env[key]
  process.env[key] = value
}
after(()=>{
  for (const [key,value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(root,{recursive:true,force:true})
})
