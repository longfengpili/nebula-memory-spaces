import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = name => fs.readFileSync(new URL('../lib/' + name, import.meta.url), 'utf8')
const settings = read('memory-settings.html')
const reviews = read('memory-reviews.js')

test('巡检独立分块，并分开保存模型凭据与执行授权', () => {
  const cards = [...settings.split('id="memory-maintenance-panel" role=')[1].split('id="galaxy-panel"')[0]
    .matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(match => match[1])
  assert.deepEqual(cards, ['AI 模型','巡检任务','巡检运行'])
  assert.match(settings, /id="inspection-model-key"[^>]*type="password"/)
  assert.match(settings, /id="inspection-model-enabled"/)
  assert.match(settings, /id="inspection-capture-comparison"/)
  assert.match(settings, /capture_comparison:'inspection-capture-comparison'/)
  assert.match(settings, /id="inspection-model-save"/)
  assert.match(settings, /id="inspection-tasks-save"/)
})

test('记忆升级有独立筛选，个人发布需要显式确认跨公司保留', () => {
  assert.match(read('memory-reviews.html'), /<option value="promotion">记忆升级<\/option>/)
  assert.match(reviews, /允许跨公司保留/)
  assert.match(reviews, /payload\.portable=consent\.checked/)
})

test('仅允许后台标记可重试的任务定向重排', () => {
  assert.match(settings, /item\.retryable/)
  assert.match(settings, /retry_job_id:item\.job_id/)
})
