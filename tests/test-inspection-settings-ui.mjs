import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const settings = read('web/settings/memory-settings.html')
const reviews = read('web/reviews/memory-reviews.js')

test('巡检独立分块，并分开保存模型凭据与执行授权', () => {
  const cards = [...settings.split('id="memory-maintenance-panel" role=')[1].split('id="galaxy-panel"')[0]
    .matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(match => match[1])
  assert.deepEqual(cards, ['星域模型设置','目录与召回','巡检规则','巡检执行','入库比对','巡检进度'])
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
  const background = settings.split('aria-labelledby="inspection-native-title"')[1].split('</section>')[0]
  const capture = settings.split('aria-labelledby="inspection-capture-title"')[1].split('</section>')[0]
  const model = settings.split('id="inspection-model-form"')[1].split('</form>')[0]
  assert.match(background, /id="inspection-model-enabled"[^>]*>星域自动处理待办/)
  assert.match(background, /id="inspection-native-options" hidden[\s\S]*id="inspection-backlog"[\s\S]*<\/fieldset>\s*<details>/)
  assert.match(background, /<summary>用 Codex 手动处理<\/summary>/)
  assert.match(settings, /id="memory-maintenance-tab"[^>]*>AI 设置<\/button>/)
  assert.match(settings, /id="relation-ai-label"[^>]*>生成 AI 巡检任务<\/label>/)
  assert.match(capture, /id="inspection-capture-comparison"[^>]*>启用 AI 辅助比对/)
  assert.ok(model)
  assert.match(model, /id="inspection-scope-mode"[\s\S]*id="inspection-limit"[\s\S]*id="inspection-model-save"/)
  assert.match(background, /id="inspection-model-enabled"[^>]* disabled/)
  assert.match(capture, /id="inspection-capture-comparison"[^>]* disabled/)
  assert.match(background, /id="inspection-native-title">巡检执行<\/h2>\s*<button[^>]*popovertarget="inspection-native-model-required"[^>]*>!<\/button>/)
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


test('目录巡检展示自动处理进度和可追溯的处理记录', () => {
  assert.match(settings, /id="directory-inspection-status"[^>]*role="status"/)
  assert.match(settings, /id="directory-audit-details" hidden>\s*<summary>查看处理结果和依据/)
  for (const label of ['已自动更新', '暂缓更新', '待自动处理']) assert.ok(settings.includes(label))
  assert.match(settings, /finding\.resolution_reason \|\| finding\.reason/)
  assert.doesNotMatch(settings, /\{\.\.\.scope,review_id:finding\.review_id,decision\}/)
})

test('目录巡检展示归并策略、原建议数量和复核依据', () => {
  assert.match(settings, /findings\.reconciliations \?\? \[\]/)
  assert.match(settings, /groupActions=\{dedup:'去重',merge:'合并',choose:'择优',hold:'暂缓'\}/)
  assert.match(settings, /record\.candidate_ids\.length\+' 条原建议'/)
  assert.match(settings, /text\('p',record\.verification\)/)
  assert.match(settings, /record\.evidence\) item\.append\(text\('blockquote',quote\)\)/)
})
