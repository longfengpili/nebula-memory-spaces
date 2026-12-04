import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {ConventionalChangelog} from 'conventional-changelog'

const git = (...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
const base = process.argv[2] || git('describe','--tags','--abbrev=0','--match','v[0-9]*')
const end = process.argv[3] || 'HEAD'
const config = JSON.parse(fs.readFileSync('.release-it.json','utf8')).plugins['@release-it/conventional-changelog']
const generator = new ConventionalChangelog().loadPreset(config.preset).readRepository()
  .commits({from:base,to:end},config.parserOpts).context({version:'预览'})
const chunks = []
for await (const chunk of generator.write()) chunks.push(chunk)
const preview = chunks.join('')
const expected = {功能:'Added',修复:'Fixed'}
const lines = git('log','--no-merges','--format=%H %s',base+'..'+end).split('\n')
const allowed = new Set(lines.map(line=>line.slice(0,7)))
for (const entry of preview.split('\n').filter(row=>row.startsWith('* '))) {
  const hash = entry.match(/\[([a-f0-9]{7})\]\([^)]*\/commit\//)?.[1]
  if (hash) assert.ok(allowed.has(hash),'出现区间外的提交：'+hash)
}
let verified = 0
for (const line of lines) {
  const match = /^(\w+) (功能|修复)(?:\([^)]*\))?!?: /.exec(line)
  if (!match) continue
  const [,hash,type] = match
  const short = hash.slice(0,7)
  const entries = preview.split('\n').filter(row=>row.startsWith('* ') && row.includes(short))
  assert.equal(entries.length,1,'所选版本区间漏记或重复：'+line)
  const section = preview.slice(0,preview.indexOf(entries[0])).match(/^### .+$/gm)?.at(-1)
  assert.equal(section,'### '+expected[type],line)
  verified++
}
console.log(base+'..'+end+' 已核对 '+verified+' 条中文功能和修复提交')
