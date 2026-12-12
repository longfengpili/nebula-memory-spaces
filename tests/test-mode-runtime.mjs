import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {ModeStore,ModeController,confirmationWindow} from '../lib/runtime/mode-runtime.mjs'

function fixture(t, env) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'nebula-mode-'))
  t.after(() => fs.rmSync(directory,{recursive:true,force:true}))
  const store = new ModeStore(path.join(directory,'spaces'),env)
  const lock = store.acquire()
  try { store.initialize() } finally { lock.close() }
  return store
}

test('云部署、初始化码轮换与断电回退保持原确认模式', t => {
  const store = fixture(t,{NEBULA_TEAM_ORIGIN:'https://example.test'})
  let now = 10
  const controller = new ModeController(store,'',() => {},() => now)
  controller.ready = true
  assert.equal(controller.status().mode,'setup')
  const original = store.setupCode()
  store.rotateCode()
  assert.equal(controller.verifySetupCode(original), false)
  assert.equal(controller.verifySetupCode(store.setupCode()), true)
  const token = 'test-admin-credential-only'
  const target = {mode:'team',origin:'https://example.test',adminToken:token}
  const trial = controller.stage(target)
  assert.throws(() => controller.confirm(trial.id))
  const candidate = new ModeController(store,trial.id,() => {},() => now)
  candidate.ready = true
  assert.equal(candidate.verifyAdmin(token),true)
  assert.equal(JSON.stringify(candidate.status()).includes('Digest'), false)
  assert.equal(fs.readFileSync(store.file,'utf8').includes(token),false)
  now += confirmationWindow
  assert.throws(() => candidate.confirm(trial.id))
  store.env = {}
  store.initialize()
  assert.equal(store.read().confirmed.mode,'setup')
  assert.equal(store.read().pending,null)
})

test('单机默认、候选确认、管理员离线重设与团队旧配置兼容', t => {
  const store = fixture(t,{})
  const original = new ModeController(store)
  original.ready = true
  assert.equal(original.status().mode,'standalone')
  assert.throws(() => original.stage({mode:'team',origin:'http://localhost:8898',adminToken:'1234567'}), /至少 8/)
  const token = '12345678'
  const trial = original.stage({mode:'team',origin:'http://localhost:8898',adminToken:token})
  const candidate = new ModeController(store,trial.id)
  assert.throws(() => candidate.confirm(trial.id))
  candidate.ready = true
  assert.equal(original.status().hasAdmin,false)
  assert.equal(fs.existsSync(store.codeFile),false)
  candidate.confirm(trial.id)
  assert.equal(fs.existsSync(store.codeFile),false)
  assert.equal(original.verifySetupCode('unused'),false)
  assert.equal(store.initialize().confirmed.mode,'team')
  const replacement = '87654321'
  const file = path.join(store.dir,'recovery-input')
  fs.writeFileSync(file,replacement.slice(1),{mode:0o600})
  assert.throws(() => store.resetAdmin(file), /至少 8/)
  fs.writeFileSync(file,replacement)
  store.resetAdmin(file)
  const reset = new ModeController(store)
  assert.equal(reset.verifyAdmin(token),false)
  assert.equal(reset.verifyAdmin(replacement),true)
  const legacy = fixture(t,{NEBULA_TEAM_MODE:'1',NEBULA_ADMIN_TOKEN:token,NEBULA_TEAM_ORIGIN:'https://team.example'})
  assert.equal(new ModeController(legacy).verifyAdmin(token),true)
  assert.equal(legacy.read().confirmed.origin,'https://team.example')
})


test('普通重启保留部署码，显式恢复未认领快照轮换部署码并保留实例标识', t => {
  const store = fixture(t,{NEBULA_TEAM_ORIGIN:'https://example.test'})
  const before = store.setupCode()
  const identity = store.initialize().instanceId
  assert.equal(store.setupCode(),before)
  assert.equal(store.initialize({restored:true}).instanceId,identity)
  assert.notEqual(store.setupCode(),before)
  assert.equal(new ModeController(store).verifySetupCode(before),false)
})
