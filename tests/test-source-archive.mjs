import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryDatabase } from '../lib/memory-database.mjs'
import { SourceArchive, deliverySourceId } from '../lib/storage/source-archive.mjs'

test('SQLite 项目导入下载选择同范围的最新附件，原版仍能独立读取', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-source-versions-'))
  const database = MemoryDatabase.open(root)
  t.after(() => { database.close(); fs.rmSync(root, { recursive:true, force:true }) })
  const archive = new SourceArchive(root, database.db)
  const scope = { workspace_id:'fixture',project_id:'P000001',context_id:null }
  const taskId = 'project-import-reading-guide'
  const id = deliverySourceId(scope, taskId)
  const file = path.join(root, 'guide.md')
  const request = { id, title:'归档资料', files:[{source:file,name:'guide.md'}] }
  fs.writeFileSync(file, '旧版摘要')
  archive.save({ ...request, scope, version:'v001' })
  fs.writeFileSync(file, '正文第 2 版导读')
  archive.save({ ...request, scope, version:'v002' })
  archive.save({ ...request, scope:{...scope,project_id:'P000002'}, version:'v003' })
  const current = archive.deliveryDocument(scope,taskId)
  assert.equal(current.archive_id, 'source-archive:' + id + ':v002')
  assert.equal(fs.readFileSync(archive.file(current.archive_id,'0').path,'utf8'), '正文第 2 版导读')
  assert.equal(fs.readFileSync(archive.file('source-archive:' + id + ':v001','0').path,'utf8'), '旧版摘要')
})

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

test('聊天总结用于阅读和检索，逐字原件保留独立下载', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-chat-summary-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const input = path.join(root, '对话.md')
  const original = '# 对话\n\n## 用户 · 2026-11-26T10:00:00Z\n\n私有逐字问题\n\n## 助手 · 2026-11-26T10:01:00Z\n\n答复\n'
  const summary = '# 对话总结\n\n确认使用项目画像来保存长期业务背景。'
  fs.writeFileSync(input, original)
  const archive = new SourceArchive(root)
  const request = { id:'S000002', version:'v001', title:'工作记录', files:[{ source:input, name:'对话.md' }] }
  const id = 'source-archive:S000002:v001'
  assert.throws(() => archive.save(request), /聊天总结/)
  archive.save({ ...request, chatSummary:summary })
  assert.equal(archive.document(id).text, summary)
  assert.equal(archive.entries()[0].source_kind, 'chat_summary')
  assert.equal(fs.readFileSync(archive.file(id, '0').path, 'utf8'), original)
  assert.equal(archive.recall('项目画像', 5).hits[0]?.id, id)
  assert.equal(archive.recall('私有逐字问题', 5).hits.length, 0)
  const revised = '# 决策摘要\n\n使用四路召回。'
  archive.setChatSummary(id, revised)
  assert.equal(archive.document(id).text, revised)
  assert.equal(fs.readFileSync(archive.file(id, '0').path, 'utf8'), original)
})

test('旧知识库发布条目归个人知识，未归类的来源只保留为原件', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-personal-knowledge-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const archive = new SourceArchive(root)
  const source = path.join(root, '参考资料.md')
  fs.writeFileSync(source, '# 参考资料\n\n个人知识正文用于验证检索。')
  const files = [{ source, name:'参考资料.md' }]
  archive.save({ id:'S000003', version:'v001', title:'参考原件', files,
    legacy:{ kind:'registered_source', status:'completed', origin:'registry.json', references:[] } })
  archive.save({ id:'W' + 'a'.repeat(32), version:'v001', title:'参考知识', files,
    legacy:{ kind:'published_wiki', status:'published', origin:'wiki/参考资料.md', references:[] } })
  archive.save({ id:'S000004', version:'v001', title:'其他附件', files })
  assert.deepEqual(archive.entries().filter(item => item.level === 'source').map(item => item.title),
    ['参考原件', '其他附件'])
  const hits = archive.recall('个人知识正文', 5, 'personal_knowledge').hits
  assert.equal(hits[0]?.source_kind, 'published_wiki')
  assert.ok(hits.every(item => item.level === 'personal_knowledge'))
  assert.equal(archive.recall('参考原件', 5, 'personal_knowledge').hits.length, 0)
  assert.ok(archive.recall('参考原件', 5).hits.some(item => item.level === 'source' && item.title === '参考原件'))
  assert.equal(archive.recall('其他附件', 5, 'personal_knowledge').hits.length, 0)
})

test('个人知识保留可检索的正文和可下载的 PDF 原件，重复导入复用归档', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-personal-pdf-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const archive = new SourceArchive(root)
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const input = { title:'历史技能报告', text:'# 选择指南\n\n按任务交付目标选择技能。',
    original:{ filename:'技能盘点.pdf', base64:pdf.toString('base64'), sha256 } }
  const legacy = archive.savePersonalKnowledge({ title:input.title, text:input.text })
  const { id } = archive.savePersonalKnowledge(input)
  assert.notEqual(id, legacy.id)
  assert.equal(archive.savePersonalKnowledge(input).id, id)
  const document = archive.document(id)
  assert.equal(document.text, input.text)
  assert.equal(document.files[1].name, input.original.filename)
  assert.deepEqual(fs.readFileSync(archive.file(id, '1').path), pdf)
  assert.ok(archive.recall('选择技能', 5, 'personal_knowledge').hits.some(hit => hit.id === id))
  assert.throws(() => archive.savePersonalKnowledge({
    ...input, original:{ ...input.original, sha256:'f'.repeat(64) },
  }), /校验值无效/)
  assert.equal(archive.entries().length, 2)
})
