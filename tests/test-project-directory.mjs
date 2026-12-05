import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectDirectoryDraft} from '../lib/project-directory.mjs'

const scope={workspace_id:'space',project_id:'P1',context_id:'C1'}
const page={path:'native/1',title:'注册日',definition:'统计日按 UTC 计算。',scope:'产品'}
function fixture(change) {
  const pages=[page,{...page,path:'hidden',source_context_id:'C2'},{...page,path:'old',superseded_by:'native/1'}]
  return {resolve:()=>({native:true,pages}),inspectionModel:{async directoryBatch(job) {
    assert.deepEqual(job.sources.map(item=>[item.id,item.project_id]),[['native/1','P1']])
    const row={id:'native/1',topic:'统计日期',summary:'注册日使用 UTC。',quote:'统计日按 UTC 计算。'}
    change?.(row,pages)
    return {status:'ok',reply:{entries:[row]}}
  }}}
}
test('目录草稿逐项关联来源，排除其他目录和已替代记忆',async()=>{
  const draft=await projectDirectoryDraft(fixture(),scope)
  assert.equal(draft.source_count,1)
  assert.equal(draft.pages[0].sections[0].id,page.path)
  assert.equal(draft.index[0].topic,draft.pages[0].title)
})
test('目录草稿拒绝伪引文、未知来源和过期快照',async()=>{
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.quote='本地日期'}),scope),/引用无法核实/)
  await assert.rejects(projectDirectoryDraft(fixture(row=>{row.id='hidden'}),scope),/引用无法核实/)
  await assert.rejects(projectDirectoryDraft(fixture((row,pages)=>{pages.shift()}),scope),/已变更/)
})