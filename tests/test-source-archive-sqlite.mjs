
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SourceArchive } from '../lib/storage/source-archive.mjs'
import { readMemoryHistory } from '../lib/reviews/memory-revision-history.mjs'

const sourceCli = fileURLToPath(new URL('../scripts/source-archive.mjs', import.meta.url))

function fixture(t) {
  const temporary = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temporary, 'nebula-archive-sqlite-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => {
    db.close()
    assert.equal(path.dirname(fs.realpathSync(root)), temporary)
    assert.match(path.basename(root), /^nebula-archive-sqlite-/)
    fs.rmSync(root, { recursive:true })
  })
  const archive = new SourceArchive(root, db)
  return { archive, db, root }
}

test('SQLite 保管个人知识正文和原件登记，源文件保留原字节', t => {
  const { archive, db, root } = fixture(t)
  const title = '本地实验验证'
  const text = '# 选择指南\n\n按任务交付目标选择技能。'
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
  const original = { filename:'技能盘点.pdf', base64:pdf.toString('base64'),
    sha256:createHash('sha256').update(pdf).digest('hex') }
  const { id } = archive.savePersonalKnowledge({ title, text, original })
  assert.equal(archive.savePersonalKnowledge({ title, text, original }).id, id)
  assert.equal(archive.document(id).text, text)
  assert.deepEqual(archive.document(id).files.map(({name}) => name), [original.filename])
  assert.equal(db.prepare('SELECT body FROM source_archives').get().body, text)
  const file = archive.file(id, '0')
  assert.deepEqual(fs.readFileSync(file.path), pdf)
  assert.equal(path.relative(root, file.path).split(path.sep)[0], 'sources')
  assert.deepEqual(fs.readdirSync(path.dirname(file.path)), ['0'])
  assert.equal(fs.existsSync(path.join(root, 'source-archive')), false)
  assert.ok(archive.recall('选择技能', 5, 'personal_knowledge').hits.some(hit => hit.id === id))
})

test('SQLite 归档迁移核验 SHA-256 并保留原件、聊天总结和收录时间', t => {
  const { archive, db, root } = fixture(t)
  const source = path.join(root, '输入.md')
  const initial = '# 聊天总结\n\n保留正式知识。'
  const original = '# 对话\n\n## 用户 · 2026-11-26T10:00:00Z\n\n内部逐字问题\n\n## 助手 · 2026-11-26T10:01:00Z\n\n答复\n'
  fs.writeFileSync(source, original)
  const originalSha = createHash('sha256').update(original).digest('hex')
  const files = [{ index:0, name:'对话.md', size:Buffer.byteLength(original), sha256:originalSha }]
  const manifest = { id:'S000001', version:'v001', title:'工作记录', files, saved_at:'2026-11-27T02:00:00.000Z' }
  const key = 'source-archive:S000001:v001'
  assert.throws(() => archive.importLegacy({ ...manifest, files:[{...files[0],sha256:'f'.repeat(64)}] }, [source], initial), /校验/)
  assert.equal(archive.entries().length, 0)
  assert.deepEqual(archive.importLegacy(manifest, [source], initial), manifest)
  assert.deepEqual(archive.importLegacy(manifest, [source], initial), manifest)
  assert.equal(archive.entries()[0].updated_at, manifest.saved_at)
  assert.equal(archive.document(key).text, initial)
  assert.equal(fs.readFileSync(archive.file(key, '0').path, 'utf8'), original)
  assert.equal(archive.recall('内部逐字问题', 5).hits.length, 0)
  const changed = '# 决策摘要\n\n使用四路召回。'
  archive.setChatSummary(key, changed)
  assert.equal(db.prepare('SELECT chat_summary FROM source_archives').get().chat_summary, changed)
  const stamp = archive.entries()[0].updated_at
  assert.ok(stamp > manifest.saved_at)
  archive.setChatSummary(key, changed)
  assert.equal(archive.entries()[0].updated_at, stamp)
  assert.equal(fs.existsSync(path.join(path.dirname(archive.file(key, '0').path), 'chat-summary.md')), false)
  assert.equal(archive.document(key).text, changed)
  const service = {database:db, sourceArchive:archive, assertArchiveVisible:()=>{}}
  const history = readMemoryHistory(service,{id:key})
  assert.deepEqual(history.revisions.map(row=>row.version),[2,1])
  const {revision,previous} = readMemoryHistory(service,{id:key,entry:key,track:'memory',version:2})
  assert.equal(previous.snapshot.body,initial)
  assert.equal(revision.snapshot.body,changed)
  assert.equal(revision.snapshot.files[0].name,'对话.md')
  db.exec('BEGIN')
  archive.setChatSummary(key,'这次更新应当回滚')
  db.exec('ROLLBACK')
  assert.deepEqual(readMemoryHistory(service,{id:key}).revisions.map(row=>row.version),[2,1])
})

test('外部事务回滚后原件登记不可见，同一原件可安全重试', t => {
  const { archive, db, root } = fixture(t)
  const source = path.join(root, '正文.md')
  fs.writeFileSync(source, '# 知识\n\n保留可检索原文。')
  const request = { id:'S000009', version:'v001', title:'来源说明',
    files:[{ source, name:'正文.md' }], legacy:{ kind:'published_wiki', origin:'test', references:[] } }
  const key = 'source-archive:S000009:v001'
  const file = request.files[0]
  assert.throws(()=>archive.save({...request,files:[{...file,expected_sha256:'0'.repeat(64)}]}),/指纹/)
  assert.equal(archive.entries().length,0)
  file.expected_sha256 = createHash('sha256').update(fs.readFileSync(source)).digest('hex')

  db.exec('BEGIN IMMEDIATE')
  archive.save(request)
  db.exec('ROLLBACK')
  assert.equal(archive.entries().length, 0)
  assert.throws(() => archive.manifest(key), /找不到/)
  archive.save(request)
  assert.equal(archive.entries().length, 1)
  assert.equal(archive.document(key).text, '# 知识\n\n保留可检索原文。')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('已迁移的个人知识重复提交继续使用原有版本和原件', t => {
  const { archive, root } = fixture(t)
  const old = new SourceArchive(path.join(root, 'legacy-input'))
  const title = '可迁移的重复提交'
  const text = '# 保留版本\n\n个人知识仍然关联原件。'
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
  const original = { filename:'原件.pdf', base64:pdf.toString('base64'),
    sha256:createHash('sha256').update(pdf).digest('hex') }
  const { id } = old.savePersonalKnowledge({ title, text, original })
  const manifest = old.manifest(id)
  archive.importLegacy(manifest, manifest.files.map(file => old.file(id, String(file.index)).path))
  assert.equal(archive.savePersonalKnowledge({ title, text, original }).id, id)
  assert.deepEqual(archive.manifest(id), manifest)
  assert.equal(archive.entries().length, 1)
})

test('SQLite 个人知识入口拒绝用逐字对话充当正式正文', t => {
  const { archive } = fixture(t)
  const text = '# 对话\n\n## 用户 · 2026-11-26T10:00:00Z\n\n问题\n\n## 助手 · 2026-11-26T10:01:00Z\n\n答复\n'
  assert.throws(() => archive.savePersonalKnowledge({ title:'未总结对话', text }), /聊天总结/)
  assert.equal(archive.entries().length, 0)
})



function archiveCli(dataRoot, args) {
  return spawnSync(process.execPath, [sourceCli, ...args], {
    env:{ ...process.env, NEBULA_SPACES_DIR:dataRoot }, encoding:'utf8',
  })
}

test('原件登记 CLI 从空目录启动 SQLite，后续摘要使用同一份数据库', t => {
  const { root } = fixture(t)
  const dataRoot = path.join(root, 'output')
  const original = path.join(root, 'original.md')
  const summary = path.join(root, 'summary.md')
  fs.writeFileSync(original, '# 原件')
  fs.writeFileSync(summary, '# 已核对的摘要')
  const created = archiveCli(dataRoot, ['--source-id','S000011','--version','v001','--title','本地资料','--file',original])
  assert.equal(created.status, 0, created.stderr)
  const updated = archiveCli(dataRoot, ['--source-id','S000011','--version','v001','--chat-summary',summary])
  assert.equal(updated.status, 0, updated.stderr)
  assert.equal(fs.existsSync(path.join(dataRoot, 'source-archive')), false)
  const db = new DatabaseSync(path.join(dataRoot, 'nebula.sqlite3'), { readOnly:true })
  try {
    assert.equal(db.prepare('SELECT chat_summary FROM source_archives').get().chat_summary, '# 已核对的摘要')
  } finally {
    db.close()
  }
})

test('原件登记 CLI 拒绝往未迁移的旧库写入', t => {
  const { root } = fixture(t)
  const dataRoot = path.join(root, 'legacy-input')
  const old = new SourceArchive(dataRoot)
  const original = path.join(root, 'original.md')
  fs.writeFileSync(original, '# 原件')
  old.save({ id:'S000021', version:'v001', title:'旧库登记', files:[{ source:original, name:'original.md' }] })
  const refused = archiveCli(dataRoot, ['--source-id','S000022','--version','v001','--title','本地资料','--file',original])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /迁移/)
  assert.equal(old.entries().length, 1)
  assert.equal(fs.existsSync(path.join(dataRoot, 'nebula.sqlite3')), false)
})

test('同次召回复用原文读结果，下次读取可见新修订', t=>{
  const { archive, db, root } = fixture(t)
  const file = path.join(root,'正文.md')
  fs.writeFileSync(file,'# 旧原文\n\n已归档的正文。')
  const key = 'source-archive:S000091:v001'
  archive.save({ id:'S000091',version:'v001',title:'测试原件',files:[{ source:file,name:'正文.md' }] })
  const original = archive.databaseRow.bind(archive)
  const reads = t.mock.method(archive,'databaseRow',original)
  assert.match(archive.document(key).text,/旧原文/)
  assert.equal(reads.mock.callCount(),1)
  const read = archive.documentReader()
  assert.match(read(key).text,/旧原文/)
  assert.match(read(key).text,/旧原文/)
  assert.equal(reads.mock.callCount(),2)
  db.prepare("UPDATE source_archives SET body=? WHERE id='S000091'").run('本次之后发布的新正文')
  assert.equal(archive.documentReader()(key).text,'本次之后发布的新正文')
  assert.equal(reads.mock.callCount(),3)
})

test('热召回关系图复用已注册的正文引用，修订后重读，旧明细接口仍返回正文', t=>{
  const { archive, root } = fixture(t)
  const file = path.join(root,'来源.md')
  fs.writeFileSync(file,'# 固定原文\n\n[原件](/memories?memory=source-archive%3AS000094%3Av001)')
  archive.save({ id:'S000093',version:'v001',title:'来源',files:[{ source:file,name:'来源.md' }] })
  const key = 'source-archive:S000093:v001'
  const read = t.mock.method(archive,'document',archive.document.bind(archive))
  const current = ()=>archive.entries().find(row=>row.id===key)
  assert.deepEqual(archive.recallReferences(current()),['source-archive:S000094:v001'])
  assert.deepEqual(archive.recallReferences(current()),['source-archive:S000094:v001'])
  assert.equal(read.mock.callCount(),1)
  archive.setChatSummary(key,'本次新发布的摘要没有相关引用。')
  assert.deepEqual(archive.recallReferences(current()),[])
  assert.equal(read.mock.callCount(),2)
  assert.equal(archive.document(key).text,'本次新发布的摘要没有相关引用。')
})

test('热词法索引立即反映归档摘要、版本和可见范围的变化', t=>{
  const { archive, root } = fixture(t)
  const file = path.join(root,'归档.md')
  fs.writeFileSync(file,'归档正文')
  const save = version => archive.save({id:'S000096',version,title:'留存试验',files:[{source:file,name:'归档.md'}]})
  const first = 'source-archive:S000096:v001', second = 'source-archive:S000096:v002'
  save('v001')
  archive.setChatSummary(first,'正交基准的校验标准')
  assert.equal(archive.recall('正交基准',5).hits[0]?.id,first)
  archive.setChatSummary(first,'分位数稳健校验法')
  assert.deepEqual(archive.recall('正交基准',5).hits,[])
  assert.equal(archive.recall('分位数稳健校验法',5).hits[0]?.id,first)
  save('v002')
  assert.equal(archive.recall('下载 S000096/v002',5).hits[0]?.id,second)
  assert.deepEqual(archive.recall('下载 S000096/v002',5,undefined,entry=>entry.id!==second).hits,[])
  assert.equal(archive.recall('下载 S000096/v001',5).hits[0]?.id,first)
})
