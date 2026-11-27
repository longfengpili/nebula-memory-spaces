import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SourceArchive } from '../lib/source-archive.mjs'

test('原件归档保留原字节，重试幂等，同版本内容冲突时保留已登记快照', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-source-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const input = path.join(root, '原文.md')
  const content = '# 实测资料\n\n原始正文。\n'
  fs.writeFileSync(input, content)
  const archive = new SourceArchive(root)
  const request = { id:'S000001', version:'v001', title:'实测资料', files:[{ source:input, name:'原文.md' }] }
  const first = archive.save(request)
  assert.deepEqual(archive.save(request), first)
  fs.writeFileSync(input, '改稿')
  assert.throws(() => archive.save(request), /版本/)
  const id = 'source-archive:S000001:v001'
  assert.equal(archive.document(id).text, content)
  assert.equal(fs.readFileSync(archive.file(id, '0').path, 'utf8'), content)
  assert.throws(() => archive.file(id, '../0'))
  assert.throws(() => archive.save({ ...request, id:'../elsewhere' }))
  assert.equal(archive.entries()[0].id, id)
})
