import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(import.meta.url)

test('检索历史网页显示累计、零次、未回报和旧记录下限',async t=>{
  if(!process.env.NEBULA_TEST_PLAYWRIGHT){
    try {require.resolve('playwright')}
    catch(error){
      if(error.code!=='MODULE_NOT_FOUND')throw error
      return t.skip('未安装 Playwright，未验证网页显示')
    }
  }
  await import('./navigation-browser.mjs')
})

test('本机和团队回退后只读历史，恢复新版仍保留累计',t=>{
  if(!existsSync(new URL('../.git',import.meta.url)))return t.skip('无本地 Git 历史，未验证版本回退')
  // 将旧模块的加载钩子隔离在子进程中。
  try {
    execFileSync(process.execPath,['tests/navigation-rollback.mjs','--skip-missing-base'],{cwd:root})
  } catch(error){
    if(error.status===77)return t.skip('本地缺少原 PR 前的提交，未验证版本回退')
    throw error
  }
})
