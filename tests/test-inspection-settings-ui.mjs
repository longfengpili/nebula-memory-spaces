import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const settings = read('web/settings/memory-settings.html')
const reviews = read('web/reviews/memory-reviews.js')

test('巡检独立分块，并分开保存模型凭据与执行授权', () => {
  const panel=settings.split('id="memory-maintenance-panel" role=')[1].split('id="galaxy-panel"')[0]
  const titles=[...panel.matchAll(/<h2 id="([^"]+)"/g)].map(([,id])=>id)
  assert.match(panel,/功能总览[\s\S]*模型与授权[\s\S]*运行记录/)
  assert.deepEqual(titles,['smart-heading','ai-option-name','model-usage-title','inspection-model-title','relation-maintenance-title',
    'inspection-capture-title','ai-directory-title'])
  const memory=panel.split('<h2 id="relation-maintenance-title">')[1].split('aria-labelledby="inspection-capture-title"')[0]
  assert.match(memory,/id="relation-maintenance-enabled"[\s\S]*id="relation-ai-enabled"[\s\S]*id="inspection-model-enabled"[\s\S]*id="inspection-run-metrics"/)
  for (const [step,fields] of [
    ['rules',['relation-maintenance-enabled','relation-maintenance-audit','relation-maintenance-next']],
    ['queue',['relation-ai-enabled','inspection-pending-metrics']],
    ['model',['inspection-model-enabled','inspection-run-now','memory-runs-open','inspection-run-metrics']]
  ]) {
    assert.match(memory,new RegExp('role="tab" aria-labelledby="memory-'+step+'-label" aria-describedby="memory-'+step+'-summary" aria-controls="memory-'+step+'-panel"'))
    const panel=memory.split('id="memory-'+step+'-panel"')[1].split('class="memory-inspection-panel workflow-panel"')[0]
    for (const field of fields) assert.ok(panel.includes('id="'+field+'"'))
  }
  assert.doesNotMatch(memory,/今日模型用量/)
  assert.match(settings, /id="inspection-model-key"[^>]*type="password"/)
  assert.match(settings, /id="inspection-model-enabled"/)
  assert.match(settings, /id="inspection-capture-comparison"/)
  assert.match(settings, /capture_comparison:'inspection-capture-comparison'/)
  assert.match(settings, /id="inspection-model-save"/)
  assert.doesNotMatch(settings, /id="inspection-tasks-save"|保存执行设置/)
  assert.match(settings, /byId\('inspection-task-options'\)\.addEventListener\('change'/)
  assert.match(settings, /id="inspection-task-message"[^>]*role="status"/)
  assert.match(settings, /id="inspection-capture-message"[^>]*role="status"/)
  assert.match(settings, /byId\('memory-maintenance-panel'\)\.addEventListener\('click'/)
  assert.match(settings, /label\?\.control\?\.type === 'checkbox' && event\.target !== label\.control/)
  assert.doesNotMatch(settings, /report\(message,'(?:正在保存…|已保存。)'\)|正在保存(?:自动巡检设置|全局 AI 设置)|已保存自动巡检设置/)
})


test('后台任务配置随自动领取隐藏，手动授权和入库比对各自可用', () => {
  const background = settings.split('<h2 id="relation-maintenance-title">')[1].split('aria-labelledby="inspection-capture-title"')[0]
  const capture = settings.split('aria-labelledby="inspection-capture-title"')[1].split('</section>')[0]
  const model = settings.split('id="inspection-model-form"')[1].split('</form>')[0]
  assert.match(background, /id="inspection-model-enabled"[^>]*>AI 自动领取记忆待办/)
  assert.match(background, /id="inspection-native-options" hidden[\s\S]*id="inspection-backlog"[\s\S]*<\/fieldset>\s*<details>/)
  assert.match(background, /<summary>用 Codex 手动处理<\/summary>/)
  assert.match(settings, /id="memory-maintenance-tab"[^>]*>AI 设置<\/button>/)
  assert.match(settings, /id="relation-ai-label"[^>]*>自动生成 AI 记忆待办<\/label>/)
  assert.match(capture, /id="inspection-capture-comparison"[^>]*>启用 AI 辅助比对/)
  assert.ok(model)
  assert.match(model, /id="inspection-scope-mode"[\s\S]*id="inspection-limit"[\s\S]*id="inspection-model-save"/)
  assert.match(background, /id="inspection-model-enabled"[^>]* disabled/)
  assert.match(capture, /id="inspection-capture-comparison"[^>]* disabled/)
  assert.match(background, /id="inspection-native-title">模型处理<\/h3>\s*<button[^>]*popovertarget="inspection-native-model-required"[^>]*>!<\/button>/)
  assert.match(capture, /id="inspection-capture-title">入库比对<\/h2>\s*<button[^>]*popovertarget="inspection-capture-model-required"[^>]*>!<\/button>/)
  assert.match(background, /id="inspection-native-model-required"[^>]* popover>请先在「星域模型设置」中保存模型。<\/p>/)
  assert.match(capture, /id="inspection-capture-model-required"[^>]* popover>请先在「星域模型设置」中保存模型。<\/p>/)
  assert.match(settings, /const configured = value.model_configured === true;/)
  assert.match(settings, /byId\('inspection-model-enabled'\)\.addEventListener\('change', renderInspectionExecutor\)/)
  assert.match(settings, /byId\('inspection-native-options'\)\.hidden = !byId\('inspection-model-enabled'\)\.checked/)
})

test('记忆升级有独立筛选，个人发布需要显式确认跨公司保留', () => {
  assert.match(read('web/reviews/memory-reviews.html'), /<option value="promotion">记忆升级<\/option>/)
  assert.match(reviews, /允许跨公司保留/)
  assert.match(reviews, /payload\.portable=consent\.checked/)
})

test('仅允许后台标记可重试的任务定向重排', () => {
  assert.match(settings, /item\.retryable/)
  assert.match(settings, /retry_job_id:item\.job_id/)
})

test('目录内容和数量在独立弹窗中展示', () => {
  const card=settings.split('id="ai-directories"')[1].split('</section>')[0]
  const dialog=settings.split('id="directory-dialog"')[1].split('</dialog>')[0]
  assert.match(card,/id="directory-open"[^>]*aria-haspopup="dialog"[^>]*aria-controls="directory-dialog"/)
  assert.doesNotMatch(card,/id="directory-preview(?:-status)?"/)
  assert.match(dialog,/id="directory-preview-status"[\s\S]*id="directory-preview"/)
})

test('AI 目录三步共用范围，生成、召回和巡检各自有状态和控件', () => {
  const card=settings.split('id="ai-directories"')[1].split('</section>')[0]
  const [scope,steps]=card.split('id="directory-steps"')
  for (const id of ['directory-workspace','directory-project']) assert.ok(scope.includes('id="'+id+'"'))
  assert.doesNotMatch(card,/id="directory-context"|业务目录/)
  for (const [id,controls] of [
    ['generate',['directory-refresh','directory-batch-refresh','directory-open']],
    ['recall',['directory-enabled','directory-scope-enabled']],
    ['inspect',['directory-inspection-enabled','directory-inspect','directory-runs-open']]
  ]) {
    assert.match(steps,new RegExp('aria-describedby="directory-'+id+'-summary" aria-controls="directory-'+id+'-panel"'))
    const panel=steps.split('id="directory-'+id+'-panel"')[1].split(/<div id="directory-(?:generate|recall|inspect)-panel"/)[0]
    for (const control of controls) assert.ok(panel.includes('id="'+control+'"'))
  }
})

test('目录巡检展示自动更新、暂缓及对应依据', () => {
  const inspector=settings.split('async function loadDirectoryInspection()')[1].split('async function directoryAction(')[0]
  assert.match(inspector,/已自动更新[\s\S]*暂缓更新[\s\S]*待自动处理/)
  assert.match(inspector,/finding\.resolution_reason \|\| finding\.reason/)
  assert.match(inspector,/text\('blockquote',finding\.quote\)/)
  const sourceFindings=inspector.split('for (const finding of ')[1]
  assert.doesNotMatch(sourceFindings,/review_id|\[\['accept'/)
})

test('主题归类复盘保留依据并跳转到统一审核', () => {
  const inspector=settings.split('async function loadDirectoryInspection()')[1].split('async function directoryAction(')[0]
  assert.match(inspector,/response\.topic_reviews/)
  assert.match(inspector,/text\('blockquote',source\.quote\)/)
  assert.match(inspector,/kind:'wiki'/)
  assert.match(inspector,/link.href='\/memory-reviews\?'/)
  assert.doesNotMatch(inspector,/review_id:item\.id,decision/)
})

test('目录归并保留处理类型、原建议数量和引文记录', () => {
  const inspector=settings.split('async function loadDirectoryInspection()')[1].split('async function directoryAction(')[0]
  assert.match(inspector,/归并记录/)
  assert.match(inspector,/response\.reconciliations/)
  assert.match(inspector,/record\.candidate_ids\.length/)
  assert.match(inspector,/record\.evidence/)
})

test('已发布的分层 Wiki 在同一个预览中接入可交互关系树', () => {
  assert.match(settings,/<script src="\/assets\/wiki-relationship-tree\.js"><\/script>/)
  assert.match(settings,/disposeDirectoryGraph=createWikiRelationshipTree\(list,result,/)
  assert.match(settings,/openSource:\(entry,showArchive\)=>openWikiSource\(entry,result\.scope,showArchive\)/)
  assert.match(settings,/readSources:\(entry,signal\)=>readWikiSourceArchive\(entry,result\.scope,signal\)/)
})

test('查看 Wiki 的分层和普通来源都接入本页记忆详情弹窗', () => {
  const preview=settings.split('function renderDirectoryPreview(result)')[1].split('function directoryInspection')[0]
  assert.match(settings,/<!-- MEMORY_DETAIL -->[\s\S]*createMemoryDetail\(/)
  assert.match(preview,/appendSources\(section,child\.sources\)/)
  assert.match(preview,/appendSources\(topic,page\.direct\)/)
  assert.match(preview,/appendSources\(group,entries\.map\(entry=>entry\.id\)\)/)
  assert.match(preview,/addEventListener\('click'[\s\S]*openWikiSource\(entry,result\.scope\)/)
})
