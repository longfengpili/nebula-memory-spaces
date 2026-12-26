import assert from 'node:assert/strict'
import test from 'node:test'
import {evaluateFallback} from '../lib/wiki/fallback.mjs'
import {configureDirectory} from '../lib/wiki/project-directory.mjs'

const query='首日广告展示次数'
const tree=()=>({wiki:[{title:query,direct:['a','b'],children:[]}],
  entries:['a','b'].map(id=>({id,title:query,summary:''}))})
const policy={zero:true,weak:true}
const check=(hits=[],options={},settings=policy)=>evaluateFallback({project_id:'p',query,...options},{hits},tree,settings)
test('命中等级、意图、重复来源和时间范围保护',()=>{
  assert.equal(check().candidate,true)
  assert.equal(check([{id:'c',match_quality:2}]).reason,'weak')
  assert.equal(check([{id:'a',match_quality:2}]).reason,'duplicate')
  assert.equal(check([{id:'a',match_quality:3}]).reason,'strong')
  assert.equal(check([],{},{}).reason,'disabled')
  for(const query of ['调整图表布局','提交 git','修改提示框','修改气泡图']) assert.equal(check([],{query}).reason,'operation')
  for(const options of [{query:'money.ads_daily.dau'},{known_at:'old'},{as_of:'old'},{version:'v1'}])
    assert.equal(check([],options).reason,'protected')
  assert.equal(check([],{query:'测算首日广告展示次数'}).reason,'calculation')
  assert.equal(check([],{query:'首日广告展示次数如何计算'}).candidate,true)
  assert.equal(check().model_calls,0)
})
test('设置单独校验并保留已有目录配置',()=>{
  let value={enabled:true,scopes:[],inspection:false}
  const service={configRecord:()=>value,saveConfigRecord:(a,b,v)=>{value=v}}
  for(const navigation of [{zero:'yes'},{page_size:51},{budget:-1},{unknown:true}])
    assert.throws(()=>configureDirectory(service,{navigation}))
  configureDirectory(service,{navigation:{agent:true,zero:true,budget:3000}})
  configureDirectory(service,{inspection:true})
  assert.equal(value.navigation.zero,true)
  assert.equal(value.inspection,true)
})
