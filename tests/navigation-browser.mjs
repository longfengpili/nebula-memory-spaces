import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { usageTrace } from '../lib/decisions/context.mjs'
import { appendNavigation } from '../lib/recall/navigation-history.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.NEBULA_TEST_PLAYWRIGHT || 'playwright')
const browser=await chromium.launch({channel:process.env.NEBULA_TEST_BROWSER || undefined})
try {
  const page=await browser.newPage({offline:true})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.setContent('<main></main>')
  for(const name of ['memory-detail','applicable-profiles','search-history']){
    await page.addScriptTag({path:fileURLToPath(new URL('../web/shared/'+name+'.js',import.meta.url))})
  }
  const current={}
  for(let i=0;i<60;i++)appendNavigation(current,'source',1)
  const legacy={navigation:[{action:'source'},...Array(49).fill({action:'topic'})]}
  for(const [row,expected] of [
    [current,'客户端读取原文 60 次'],
    [{navigation_stats:{source_reads:0}},'客户端读取原文 0 次'],
    [{},'客户端读取未回报'],
    [legacy,'客户端读取原文 至少 1 次']
  ]){
    await page.evaluate(usage_trace=>{
      NebulaSearchHistory.renderDetail(document.querySelector('main'),
        {hits:[],recall:{},replay:{trigger:'ordinary'},usage_trace},{getItem:()=>null})
    },usageTrace(row))
    const line=page.locator('main .usage-flow p').filter({hasText:'已阅读'})
    assert.ok(await line.isVisible())
    const text=await line.innerText()
    assert.ok(text.includes(expected),text)
    assert.equal(text.includes('导航明细可能已截断'),row===legacy)
  }
  assert.deepEqual(errors,[])
} finally {await browser.close()}
