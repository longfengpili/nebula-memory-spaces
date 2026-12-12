import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLexicalIndex, LexicalIndexCache } from '../lib/recall/project-lexical.mjs'
import { understandQuery } from '../lib/recall/retrieval-query.mjs'

const page = (id, title, definition, fields = {}) => ({
  path:id, concept_key:id, aliases:[], scope:'', title, definition, ...fields
})
const pages = [
  page('wiki','jf_dws 用户日表的 SQL 使用边界','统计口径与 SQL 模型边界', { source_kind:'published_wiki' }),
  page('original','jf_dws 用户日表 SQL 原件组','', { source_kind:'registered_source', source_id:'S000047',
    version:'v001', file_names:['001_dws_user_daily_di_ddl.sql'] }),
  page('revision','jf_dws 用户日表 SQL 原件组','', { source_kind:'registered_source', source_id:'S000047',
    version:'v002', file_names:['002_dws_user_daily_di_ddl.sql'] }),
  page('funnel','game-registration-level-funnel','注册同期群关卡漏斗，第一次通关按关卡事件判断'),
  page('wrong','本体实践','系统让用户注册账户，自动发现实体关系与流失风险'),
  page('retention','次日留存定义','登记次日留存率的定义', { aliases:['D1 留存'] }),
  page('wrong-field','另一事件字段','字段名 user_id，和目标字段只有通用子词相同'),
  page('partial-retention','预测输入','每日留存和留存率只是预测的输入', { aliases:['留存'] })
]
const search = query => buildLexicalIndex(pages).search(query, new Set(pages))

test('精确说明、原件、源码文件名和版本分别匹配', () => {
  assert.equal(search('jf_dws 用户日表 SQL 使用边界')[0]?.page.path, 'wiki')
  assert.deepEqual(search('下载 S000047/v001 的原始 DDL').map(hit => hit.page.path), ['original'])
  assert.equal(search('下载 S000047/v999 原始 DDL').length, 0)
  assert.equal(search('下载原始 DDL')[0]?.page.source_kind, 'registered_source')
})
test('保留原词并报告别名，排除只有噪声或标识符子词的候选', () => {
  const query = understandQuery('次留是怎么算的')
  assert.equal(query.aliases[0]?.to, '次日留存')
  const top = search(query)[0]
  assert.equal(top.page.path, 'retention')
  assert.match(top.reason, /次留.*次日留存/)
  assert.ok(!search(query).some(hit => hit.page.path === 'partial-retention'))
  const plain = search('注册用户到第一次通关的流失')
  assert.equal(plain[0]?.page.path, 'funnel')
  assert.ok(!plain.some(hit => hit.page.path === 'wrong'))
  assert.equal(search('跃迁引擎仓储小行星补给公式').length, 0)
  assert.equal(search('user_new').length, 0)
})

test('复用词法索引时使用本次可见条目，不保留旧画像、版本或评分语料', () => {
  const cache = new LexicalIndexCache()
  const oldPage = page('metric','广告换算指标','整数事件分母', { level:'project', source_id:'S000047', version:'v001' })
  const extra = page('old','广告换算指标旧版','整数事件分母')
  const cached = cache.index('project',[oldPage,extra])
  const current = { ...oldPage,level:'company',version:'v002' }
  const reused = cache.index('project',[current,extra])
  const searchIndex = (index, query, allowed) => index.search(query,new Set(allowed),{bm25f:true})
  assert.equal(searchIndex(reused,'广告换算指标',[current])[0]?.page,current)
  assert.equal(searchIndex(reused,'下载 S000047/v001',[current]).length,0)
  assert.equal(searchIndex(cached,'下载 S000047/v001',[oldPage])[0]?.page,oldPage)

  const revised = { ...current,definition:'分位数精确归因',aliases:['曝光确证'] }
  const another = page('metric','其他空间指标','其他空间基数')
  cache.index('other-project',[another])
  const refreshed = cache.index('project',[revised])
  for (const query of ['分位数精确归因','曝光确证','整数事件分母','广告换算指标旧版']) {
    assert.deepEqual(searchIndex(refreshed,query,[revised]),searchIndex(buildLexicalIndex([revised]),query,[revised]))
  }
  assert.equal(searchIndex(refreshed,'曝光确证',[revised])[0]?.page,revised)
  assert.deepEqual(searchIndex(cache.index('project',[]),'曝光确证',[]),[])
})
