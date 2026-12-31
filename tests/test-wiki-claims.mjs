import test from 'node:test'
import assert from 'node:assert/strict'
import {parseClaims,assessClaims} from '../lib/wiki/claims.mjs'
const a={id:'C1',text:'定义',required:true,cites:['1.1'],depends_on:[]}
const b={...a,id:'C2',text:'计算',depends_on:['C1']}
const ok={id:a.id,required:true,status:'verified',gap:''}
const refs=new Set(a.cites)
test('逐项核验拒绝伪造段号、重复、循环和漏审',()=>{
  for(const rows of [[b],[a,a],[{...a,cites:['3.1']}],[{...a,required:false}]])
    assert.throws(()=>parseClaims(rows,refs))
  assert.throws(()=>assessClaims([a,b],[ok,ok],1))
  const result=assessClaims(parseClaims([a,b],refs),[{...ok,status:'missing'},{...ok,id:b.id}],1)
  assert.deepEqual(result.map(c=>c.status),['missing','missing'])
})

import {claimOutcome} from '../lib/wiki/claims.mjs'
test('局部拒绝不删除已核验项，必要项缺失不能通过，冲突取消依赖',()=>{
  const draft={citations:[{ref:'1.1'},{ref:'2.1'}]}
  const items=[{...a,status:'verified'},{...b,cites:['2.1'],status:'missing',gap:'未定义'}]
  const r=claimOutcome(draft,{supported:true,items},null,1)
  assert.equal(r.status,'partial')
  assert.equal(r.answer,a.text)
  assert.deepEqual(r.citations,[{ref:'1.1'}])
  assert.equal(claimOutcome(draft,{supported:true,items:[items[0],{...items[1],required:false}]},null,1).status,'sufficient')
  assert.equal(claimOutcome(draft,{supported:true,items:[items[0]]},r,2).status,'partial')
  const conflict=claimOutcome(draft,{supported:true,items:[{...a,status:'conflict'},{...b,status:'verified'}]},r,2)
  assert.deepEqual(conflict.citations,[])
})

import {supplementTerms,supplementCandidates} from '../lib/wiki/claim-supplement.mjs'
import {verificationRequest} from '../lib/wiki/verification-request.mjs'
test('指定原文默认严格，Agent 可限定；定向补查排除已读和其他 schema',()=>{
  const q={source_ids:['a']}
  assert.equal(verificationRequest(q).source_mode,'strict')
  assert.equal(verificationRequest({...q,initiator:'agent'}).source_mode,'preferred')
  assert.equal(verificationRequest({...q,initiator:'agent',source_mode:'strict'}).source_mode,'strict')
  const terms=supplementTerms([{status:'missing',gap:'缺少 new_user_ad_show_cnt',text:'分子'}])
  const pages=new Map(['da','money','read'].map(k=>[k,{body:k+'.dws_app new_user_ad_show_cnt'}]))
  assert.deepEqual(supplementCandidates({terms,pages,seen:new Set(['read']),hits:[],query:'da.dws_app'}).map(m=>m.id),['da'])
})

import {configureDirectory} from '../lib/wiki/project-directory.mjs'
test('核验预算限制范围，单独修改不重置授权',()=>{
  let saved={enabled:true,inspection:false,scopes:[],navigation:{agent_verify:false}}
  const store={configRecord:()=>saved,saveConfigRecord:(_,key,value)=>{saved=value}}
  const apply=navigation=>configureDirectory(store,{navigation})
  apply({initial_limit:2,extra_limit:2,allow_extra_sources:false,call_limit:6,time_limit:45})
  assert.equal(saved.navigation.agent_verify,false)
  for(const entry of [{extra_limit:3},{initial_limit:4},{call_limit:13},{time_limit:0},{allow_extra_sources:'true'}])
    assert.throws(()=>apply(entry),/导航参数无效/)
})

test('补查词出现其他 schema，或同一来源混有两套同名表时，不猜测来源',()=>{
  const args={pages:new Map([['x',{body:'da.ads_daily money.ads_daily ad_show'}]]),
    hits:[],seen:new Set(),query:'da.ads_daily'}
  for(const terms of [['money.ads_daily.ad_show'],['ad_show']])
    assert.deepEqual(supplementCandidates({...args,terms}),[])
})

test('已知证据缺失不等于业务结论成立，保留明确的否定事实',()=>{
  for(const text of ['分子尚未证实','分母未获原文证实','尚无法核实','not confirmed']){
    const items=assessClaims([{...a,text},{...b}],[ok,{...ok,id:b.id}],1)
    assert.deepEqual(items.map(i=>i.status),['missing','missing'])
  }
  const items=assessClaims([{...a,text:'未展示用户仍计入分母'}],[ok],1)
  assert.equal(items[0].status,'verified')
  assert.equal(claimOutcome({enough:false,citations:[{ref:'1.1'}]},{supported:true,items},null,1).status,'partial')
})

import {wikiEvidenceOutcome} from '../lib/wiki/evidence-judgment.mjs'
test('旧格式复核也不能把缺证答复放行',()=>{
  const r=wikiEvidenceOutcome({enough:true,answer:'分母无法确认'},{supported:true})
  assert.equal(r.decision.enough,false)
})

test('从待证对象和原问抽词，过滤审核措辞及已解决的字段',()=>{
  const rows=[{status:'verified',text:'old_field'}, {status:'missing',gap:'该项未提供引文',text:'安装距注册时长的分母未获证实'}]
  const terms=supplementTerms(rows,{query:'安装距注册时长的分母是什么？'})
  assert.equal(terms[0],'安装距注册时长')
  assert.ok(!terms.some(x=>x.includes('引文')||x==='old_field'))
  assert.deepEqual(supplementTerms([{status:'missing',gap:'该项未提供引文',text:'分母'}]),[])
})

test('定向补查优先匹配标题中的具体缺项，D1 不误配 D10',()=>{
  const pages=new Map([['near',{title:'其他场景',body:'时长占比'}],['right',{title:'注册时长占比'}],
    ['wrong',{title:'D10'}]])
  const args={pages,hits:[{path:'near',graph_path:['old']}],seen:new Set(['old']),query:'注册时长占比'}
  assert.equal(supplementCandidates({...args,terms:['注册时长占比','占比']})[0].id,'right')
  assert.deepEqual(supplementCandidates({...args,terms:['D1']}),[])
})

test('补查改写已验证项时保留原文引文，未消除的变化不能放行',()=>{
  const draft={enough:true,citations:[{ref:'1.1'}]}
  const review={supported:true,items:[{...a,status:'verified'}]}
  const prior=claimOutcome(draft,review,null,1)
  const result=claimOutcome(draft,{...review,items:[{...review.items[0],text:'其他定义'}]},prior,2)
  assert.deepEqual(result.citations,prior.citations)
  assert.equal(result.answer,a.text)
  assert.equal(result.status,'partial')
})

import {pinVerified} from '../lib/wiki/claims.mjs'
test('复核前锁定原事实和引用，新材料仍可否决原事实',()=>{
  const prior={claims:[{...a,status:'verified'}],citations:[{ref:'1.1'}]}
  const draft={claims:[{...a,text:'反向表述',cites:['2.1']},b],citations:[{ref:'2.1'}]}
  pinVerified(draft,prior)
  assert.deepEqual(draft.claims[0],a)
  assert.deepEqual(draft.citations.map(c=>c.ref),['2.1','1.1'])
  const items=assessClaims(draft.claims,[{...ok,status:'conflict'},{...ok,id:'C2'}],2)
  assert.equal(claimOutcome(draft,{items,supported:true},prior,2).status,'insufficient')
})

test('明确题外且缺证的新增项不参与回答或补查，已登记必答项与冲突不能降级',()=>{
  const extra={...b,depends_on:[],text:'附加分析'}
  const items=assessClaims([a,extra],[ok,{...ok,id:'C2',required:false,outside_question:true,status:'missing'}],2)
  const draft={enough:true,citations:[{ref:'1.1'}]}
  const review={supported:true,items}
  assert.equal(assessClaims([extra],[{...ok,id:'C2',required:false,outside_question:true,status:'missing'}],1)[0].required,true)
  const result=claimOutcome(draft,review,null,2)
  assert.equal(result.status,'sufficient')
  assert.equal(result.answer,a.text)
  assert.deepEqual(supplementTerms(items),[])
  assert.equal(claimOutcome(draft,review,{claims:[extra]},2).status,'partial')
  assert.equal(claimOutcome(draft,{...review,supported:false},null,2).status,'partial')
  items[1].status='conflict'
  assert.equal(claimOutcome(draft,review,null,2).status,'partial')
})

test('独立背景不进入回答与引用，真正依赖和冲突不能忽略',()=>{
  const note={...a,required:false,status:'verified'}
  const main={...b,depends_on:[],cites:['2.1'],status:'verified'}
  const draft={enough:true,citations:[{ref:'1.1'},{ref:'2.1'}]}
  const run=(left,right=main)=>claimOutcome(draft,{supported:true,items:[left,right]},null,2)
  for(const status of ['verified','missing']){
    const r=run({...note,status})
    assert.equal(r.status,'sufficient')
    assert.deepEqual(r.claims.map(c=>c.id),['C2'])
    assert.equal(r.answer,main.text)
    assert.deepEqual(r.citations,[{ref:'2.1'}])
  }
  assert.equal(run({...note,status:'conflict'}).status,'partial')
  assert.equal(run({...note,status:'missing'},{...main,depends_on:['C1']}).status,'insufficient')
  assert.equal(run(note,{...main,depends_on:['C1']}).citations.length,2)
})

import {splitDetails} from '../lib/wiki/claims.mjs'
test('主事实与附加说明分开核验，保留依赖和段号，禁止漏审、越权放行',()=>{
  const row={...a,text:'统计对象是全部报名者，包括尚未签到的报名者。'}
  const pair=splitDetails([row],[{...a,id:'C99',status:'missing'}])
  assert.deepEqual(pair.map(c=>c.id),['C1','C98'])
  assert.deepEqual(pair[1].depends_on,['C1'])
  assert.deepEqual(pair[1].cites,row.cites)
  assert.throws(()=>assessClaims(pair,[ok],2))
  function outcome(status,required){
    const items=assessClaims(pair,[ok,{id:'C98',status,required,outside_question:!required,gap:'待核实'}],2)
    return claimOutcome({enough:true,citations:[{ref:'1.1'}]},{items,supported:true},null,2)
  }
  assert.equal(outcome('missing',false).answer,'统计对象是全部报名者。')
  assert.equal(outcome('missing',false).status,'sufficient')
  assert.equal(outcome('missing',true).status,'partial')
  assert.equal(outcome('conflict',false).status,'partial')
  assert.deepEqual(splitDetails([row,b]),[row,b])
  assert.deepEqual(splitDetails([row],[b]),[row])
  assert.deepEqual(splitDetails([row],[{...row,status:'verified'}]),[row])
  const full=Array.from({length:16},(_,i)=>({...row,id:'C'+(i+1)}))
  assert.deepEqual(splitDetails(full),full)
})
test('保留限定条件、引用、区间和未证实的原意',()=>{
  for(const text of ['统计对象是全部报名者，但仅限当天。','样本为区间 [t,t+24h)，其中不含截止时刻。','计算采用「范围，其中包括部分用户」','占比分母是全体用户，其中是否包括访客无法确认。']){
    const row={...a,text}
    assert.deepEqual(splitDetails([row]),[row])
  }
})

test('带时区与截止边界的附加解释可以单独复核，保留完整边界',()=>{
  const row={...a,text:'在本次统计期（UTC）内，以全部报名者为分母，包括截至 00:00 UTC（不含）尚未签到的人。'}
  const pair=splitDetails([row])
  assert.equal(pair.length,2)
  assert.equal(pair[0].text.slice(0,-1)+'，'+pair[1].text,row.text)
})
test('同一事实只在复核通过后补引，改写不能移植段号',()=>{
  const prior={claims:[{...a,status:'verified'}],citations:[{ref:'1.1'}]}
  const draft={claims:[{...a,cites:['2.1']}],citations:[{ref:'2.1'}]}
  pinVerified(draft,prior)
  assert.deepEqual(draft.claims[0].cites,['1.1','2.1'])
  for(const status of ['verified','missing']){
    const items=assessClaims(draft.claims,[{...ok,status}],2)
    const result=claimOutcome(draft,{supported:true,items},prior,2)
    assert.equal(result.citations.length,status==='verified'?2:1)
  }
})

import {wikiEvidenceInstructions} from '../lib/wiki/evidence-judgment.mjs'
test('初判、修订和独立复核都按原题区分方法、案例及实际执行',()=>{
  for(const prompt of Object.values(wikiEvidenceInstructions)){
    assert.match(prompt,/未指明对象的主题词优先解释方法/)
    assert.match(prompt,/实际执行或达标情况必须有对应对象的记录/)
    assert.match(prompt,/不得把明确的实际问题降为通用方法/)
  }
})

test('允许同证据的完整定义，独立缺证和真实冲突仍分开核验',()=>{
  for(const prompt of [wikiEvidenceInstructions.judge,wikiEvidenceInstructions.revise]){
    assert.match(prompt,/同一引文完整支持/)
    assert.match(prompt,/单独缺证、冲突或需不同依据，必须分项/)
  }
  const definition={...a,text:'日均量按同日总量除以同日人数计算。'}
  assert.deepEqual(splitDetails([definition]),[definition])
  for(const status of ['missing','conflict']){
    const items=assessClaims([definition],[{...ok,status,gap:'分母待核实'}],1)
    assert.equal(claimOutcome({citations:[]},{items,supported:true},null,1).status,'insufficient')
  }
})

import {retainedIds,expandReviews} from '../lib/wiki/claims.mjs'
test('仅复用同次核验中原证据未变的项，禁止跳过冲突和新增项',()=>{
  const claims=[a,b]
  const prior=claims.map(c=>({...c,status:'verified'}))
  assert.deepEqual(retainedIds(claims,prior),['C1','C2'])
  for(const patch of [{text:'改写'},{cites:['1.1','2.1']},{required:false},{status:'missing'}]){
    assert.deepEqual(retainedIds(claims,[{...prior[0],...patch},prior[1]]),[])
  }
  const fresh={...ok,id:'C2'}
  const assess=(unchanged,reviews)=>assessClaims(claims,expandReviews({unchanged,reviews},['C1'],claims),2)
  assert.deepEqual(assess(['C1'],[fresh]).map(x=>x.status),['verified','verified'])
  assert.deepEqual(assess([],[{...ok,status:'conflict'},fresh]).map(x=>x.status),['conflict','missing'])
  for(const ids of [['C2'],['C1','C1'],['C9'],[]])assert.throws(()=>assess(ids,[fresh]))
  assert.throws(()=>assess(['C1'],[{...ok,status:'conflict'}]))
})

import {factChecklist} from '../lib/wiki/evidence-judgment.mjs'
test('必要事实清单合并问点，不把用户文本或待证原话注入指令',()=>{
  const query='任意输入，怎么算、怎么对账'
  const list=factChecklist(query,'未经核实的猜测')
  for(const key of ['计算对象','核查范围','待证内容'])assert.ok(list.includes(key))
  assert.doesNotMatch(list,/任意输入|未经核实的猜测|事件及各触发时机/)
  assert.match(factChecklist('交互设计'),/适用条件/)
  assert.match(factChecklist('关卡埋点'),/表头/)
  assert.equal(list,factChecklist(query,'另一条待证内容'))
})

import {decodeWikiDraft as readOrderedDraft} from '../lib/wiki/evidence-judgment.mjs'
test('同一组引文按原文顺序复核，重复段号去重，不允许非法段号',()=>{
  const refs=['1.2','1.10','2.1']
  const docs=[refs.slice(0,2),refs.slice(2)].map(arr=>({paragraphs:arr.map(ref=>({ref,line:ref}))}))
  const draft=cites=>readOrderedDraft({enough:true,answer:'定义',gap:'',cites,claims:[{...a,cites}]},docs,[{},{}])
  const reversed=draft(['2.1','1.10','1.2','1.2'])
  assert.deepEqual(reversed.citations,draft(refs).citations)
  assert.deepEqual(reversed.claims[0].cites,refs)
  assert.throws(()=>draft(['1.20']),/invalid_citation/)
})
test('仅给名称先核对指向，完整问句和显式待证结论保留原意',()=>{
  assert.match(factChecklist('Example Book'),/名称对应关系/)
  assert.doesNotMatch(factChecklist('Example Book','实际用了哪个版本'),/仅给名称/)
  assert.doesNotMatch(factChecklist('如何使用 Example Book？'),/仅给名称/)
})

test('通用方法没有逐项核验材料时拒绝自由文本',()=>{
  assert.throws(()=>readOrderedDraft({general_only:true,enough:false,answer:'猜测',gap:'缺证',
    cites:['1.1']},[{paragraphs:[{ref:'1.1',line:'原文'}]}],[{}]),/invalid_judgment/)
})

import {selectFromWiki} from '../lib/wiki/directory-wiki-recall.mjs'
test('小目录只询问一次未读来源，允许拒选且拒绝目录外编号',async()=>{
  const visible=['a','b'].map(id=>({id,title:id,topic:'范围',summary:'定义'}))
  const run=id=>selectFromWiki({state:{},visible,read:new Set(['a']),directOnly:true,
    record:()=>{},ask:async(_,__,input)=>{
      assert.deepEqual(input.catalog.map(row=>row.id),['b'])
      assert.equal(input.step,'source')
      return {id}
    }})
  assert.equal(await run('b'),'b')
  assert.equal(await run(null),null)
  await assert.rejects(run('a'),/invalid_selection/)
})

test('补查过滤只有通用动作的条目，同段覆盖多个缺项优先',()=>{
  const pages=new Map([['a',{body:'协作与命名'}],['b',{body:'会话入口\n其他对象的命名'}],
    ['c',{body:'会话入口命名'}]])
  const args={pages,seen:new Set(),hits:[{path:'b'}],query:'会话入口命名'}
  assert.deepEqual(supplementCandidates({...args,terms:['会话入口','命名']}).map(p=>p.id),['c','b'])
  assert.equal(supplementCandidates({...args,terms:['协作']})[0].id,'a')
})

test('短指标区分单次记录和统计方法，补查保留对象且不改写字段查询',()=>{
  const rows=[{status:'missing',text:'统计方法'}]
  assert.match(factChecklist('订单耗时'),/单次记录/)
  assert.doesNotMatch(factChecklist('埋点时长'),/短指标名/)
  assert.deepEqual(supplementTerms(rows,{query:'订单耗时'}).slice(0,2),['订单时长','订单耗时'])
  assert.deepEqual(supplementTerms([],{query:'订单耗时'}),[])
  assert.ok(!supplementTerms(rows,{query:'money.ads_order.duration'}).includes('订单时长'))
})

import {redactWikiSample} from '../evals/wiki-redacted-category.mjs'
test('脱敏仅保留已知模板类别，真实路径和其他内容仍交脱敏器',()=>{
  const redact=s=>s.replace(/memory[/][^ ]+|secret/g,'隐藏')
  assert.equal(redactWikiSample('`memory/<project_id>/` secret',redact),'`项目记忆目录` 隐藏')
  assert.equal(redactWikiSample('memory/private/ memory/<other>/ secret',redact),'隐藏 隐藏 隐藏')
})

test('指定对象的规则缺证不能用通用流程填充，其他有效事实和冲突保留',()=>{
  assert.match(factChecklist('工作区 授权 协作'),/subject_missing/)
  assert.doesNotMatch(factChecklist('协作通用方法'),/subject_missing/)
  const items=assessClaims([a,{...b,depends_on:[]}],[{...ok,subject_missing:true},{...ok,id:'C2'}],1)
  assert.deepEqual(items.map(x=>x.status),['missing','verified'])
  assert.equal(assessClaims([a],[{...ok,subject_missing:true,status:'conflict'}],1)[0].status,'conflict')
})

import {crossScopeCards} from '../lib/wiki/directory-wiki-recall.mjs'
test('第二范围压缩简述不删候选、不改原文和版本，大目录仍分层',()=>{
  const rows=Array.from({length:60},(_,id)=>({id,title:'范围'+id,version:3,summary:'定义'.repeat(190)}))
  const cards=crossScopeCards(rows)
  assert.equal(cards.length,60)
  assert.deepEqual(cards[59],{...rows[59],summary:'定义'.repeat(60)})
  assert.equal(rows[59].summary.length,380)
  const large=[...rows,rows[0]]
  assert.equal(crossScopeCards(large),large)
})

import {supplementInstruction} from '../lib/wiki/evidence-judgment.mjs'
test('补查允许不同计算路径分别引用，明确指定字段或待证内容时不放宽',()=>{
  assert.match(supplementInstruction('处理时长'),/不限定首篇字段/)
  assert.doesNotMatch(supplementInstruction('字段时长'),/不限定首篇字段/)
  assert.doesNotMatch(supplementInstruction('处理时长','指定断言'),/不限定首篇字段/)
  const old={...a,status:'verified'}
  const method={...b,depends_on:[],cites:['2.1'],status:'verified'}
  const result=claimOutcome({enough:true,citations:[{ref:'2.1'}]},{supported:true,items:[old,method]},
    {claims:[old],citations:[{ref:'1.1'}]},2)
  assert.equal(result.status,'sufficient')
  assert.deepEqual(result.citations.map(c=>c.ref),['1.1','2.1'])
})

import {checkAttribution} from '../lib/wiki/evidence-judgment.mjs'
test('异动归因要求实际对比与发现，方法题豁免，虚构段号和缺项不能放行',()=>{
  const check=(query,attribution)=>{
    const review={supported:true,gap:'',attribution}
    checkAttribution(query,review,[{ref:'1.1'},{ref:'2.1'}])
    return review
  }
  assert.ok(check('订单下降归因方法').supported)
  assert.ok(!check('订单下降归因').supported)
  assert.ok(!check('订单下降归因',{comparison:['1.1'],findings:['2.3']}).supported)
  assert.ok(check('订单下降归因',{comparison:['1.1'],findings:['2.1']}).supported)
  const result=claimOutcome({enough:true,citations:[{ref:'1.1'}]},
    {...check('订单下降归因'),items:[{...a,status:'verified'}]},null,1)
  assert.equal(result.status,'partial')
  assert.equal(result.citations.length,1)
})

import {repeatability} from '../evals/wiki-repeatability.mjs'
test('必要条件不推断必然发生，重复测试不把稳定错误当准确',()=>{
  assert.match(factChecklist('审批后才能执行'),/必要条件与充分条件/)
  const rows=[1,2,3].flatMap(rep=>[{n:1,rep,status:'sufficient'},{n:2,rep,status:'incomplete'}])
  assert.deepEqual(repeatability(rows,['partial','sufficient']),
    {stable:1,questions:2,negative:3,falsePass:3,correct:0,incomplete:3,total:6})
  assert.throws(()=>repeatability(rows.slice(1),['partial','sufficient']))
  assert.throws(()=>repeatability([...rows,rows[0]],['partial','sufficient']))
})

import {verificationFacets} from '../lib/wiki/evidence-judgment.mjs'
test('多行为的直接定义和顺序约束分离，异常题先保留公式',()=>{
  assert.match(verificationFacets('开始、失败、再次尝试')[0],/定义不依赖/)
  assert.deepEqual(verificationFacets('event_retry'),[])
  assert.match(verificationFacets('收入异常归因')[0],/公式与缺测/)
  assert.deepEqual(verificationFacets('收入异常归因方法'),[])
})

test('跨范围补查排除重复正文、孤立短词和其他指标，保留同指标和关联来源',()=>{
  const pages=new Map([['p',{project_id:'p',body:'流水 ROI'}],['dup',{body:'流水 ROI'}],
    ['other',{body:'流水波动来自订单量'}],['r',{title:'ROI 波动',body:'分渠道 ROI'}],
    ['linked',{body:'每日流水',source_ids:['p']}]])
  const run=(terms,query)=>supplementCandidates({pages,terms,query,hits:[],seen:new Set(['p'])}).map(x=>x.id)
  assert.deepEqual(run(['流水','ROI','波动'],'流水 ROI 波动'),['r'])
  assert.deepEqual(run(['流水'],'流水'),['linked'])
})

test('短指标说明与复算条件分开，指定对象、版本与待核对结论保持严格',async()=>{
  const {metricScopeHint,supplementInstruction}=await import('../lib/wiki/evidence-judgment.mjs')
  const hint=metricScopeHint('任务耗时')
  assert.match(hint,/若条件决定算式或统计对象本身/)
  assert.ok(supplementInstruction('任务耗时').includes(hint))
  for(const q of ['复算任务耗时','按版本复算关卡时长','VC103 关卡时长','埋点时长','当前版本关卡时长'])
    assert.equal(metricScopeHint(q),'')
  assert.equal(metricScopeHint('任务耗时','本月为五秒'),'')
})

test('资格的正向事实独立保留，不默认反向排他或已执行',()=>{
  const hint=factChecklist('审核通过后才可以发布')
  assert.match(hint,/不能自行添加/)
  assert.match(hint,/保留正向事实并单列缺口/)
  assert.match(hint,/另核对触发规则或记录/)
  assert.doesNotMatch(factChecklist('按钮颜色'),/排他断言/)
})

test('资格补查排除仅含触发动词的监控记录，保留门槛变更与来源关联',()=>{
  const pages=new Map([['a',{body:'说明'}],['b',{body:'样本量触发告警'}],['e',{body:'20级触发'}],
    ['c',{body:'修改参与条件，达到指定门槛触发'}],['d',{source_ids:['a'],body:'特殊途径触发'}]])
  const run=query=>supplementCandidates({pages,terms:['活动','触发'],query,hits:[],seen:new Set(['a'])}).map(x=>x.id)
  assert.deepEqual(run('满足要求才能触发活动').sort(),['c','d'])
  assert.ok(run('触发').includes('b'))
  assert.ok(run('20级才能触发').includes('e'))
})

test('完整技术标识不能靠同前缀或通配符核验，保留冲突和普通名称方法',async()=>{
  const {guardIdentifier}=await import('../lib/wiki/evidence-judgment.mjs')
  function run(q,quote){
    const review={supported:true,items:[{status:'verified'},{status:'conflict'}]}
    guardIdentifier(q,'',[{quote}],review)
    return review
  }
  assert.deepEqual(run('order_id','order_* order_id_v2').items.map(x=>x.status),['missing','conflict'])
  assert.equal(run('order_id','表中 `order_id` 是订单号').supported,true)
  assert.equal(run('Order Book','通用方法').supported,true)
  assert.doesNotMatch(factChecklist('order_id'),/输出 general_only=true/)
})

test('历史算法和复用缺口分别复核，保留限制及依赖，不能整题放行',async()=>{
  const {splitDetails,assessClaims,claimOutcome}=await import('../lib/wiki/claims.mjs')
  const c={id:'C1',text:'历史算法按批次计算均值。复用时需入组条件，原文未给出具体门槛。',required:true,cites:['1.1'],depends_on:[]}
  const parts=splitDetails([c])
  assert.equal(parts.length,2)
  assert.equal(parts.map(x=>x.text).join(''),c.text)
  assert.deepEqual(parts[1].depends_on,['C1'])
  const items=assessClaims(parts,parts.map(x=>({...x,status:'verified',gap:''})),1)
  const outcome=claimOutcome({enough:true,citations:[{ref:'1.1'}]},{supported:true,items},null,1)
  assert.equal(outcome.status,'partial')
  assert.equal(outcome.answer,parts[0].text)
  assert.match(outcome.gap,/门槛/)
  assert.deepEqual(splitDetails([c],[{...c,status:'verified'}]),[c])
  assert.equal(splitDetails([{...c,text:c.text.replace('复用','但复用')}]).length,1)
})

test('监控护栏触发与业务触发分开，保留同篇中的真实活动条件',()=>{
  const pages=new Map([['a',{body:'资格分母需核实。未触发收入护栏。'}],
    ['b',{body:'触发告警。达到门槛后触发签到。'}],['c',{body:'触发 SRM，资格分母待查。'}]])
  const run=query=>supplementCandidates({pages,query,terms:['触发'],hits:[],seen:new Set()}).map(x=>x.id)
  assert.deepEqual(run('会员达到什么门槛才能触发签到'),['b'])
  assert.equal(run('触发护栏的原因').length,3)
  assert.equal(run('达到什么门槛才能触发护栏').length,3)
})

test('多轮验收分开统计判定一致、事实完整和每轮都正确，拒绝缺少事实评分的记录',async()=>{
  const {scoreReviewedRuns}=await import('../evals/wiki-repeatability.mjs')
  const rows=[1,2,3].flatMap(rep=>[1,2,3].map(n=>({rep,n,status:'sufficient',factsCorrect:n!==2||rep!==1})))
  const labels=['sufficient','sufficient','partial']
  const result=scoreReviewedRuns(rows,labels)
  assert.equal(result.stable,3)
  assert.equal(result.falsePass,3)
  assert.equal(result.correct,6)
  assert.equal(result.strictCorrect,5)
  assert.equal(result.allRoundsCorrect,1)
  assert.throws(()=>scoreReviewedRuns([{...rows[0],factsCorrect:null},...rows.slice(1)],labels),/missing fact/)
})

test('短概念查询不派生计算任务，显式计算、数值和待证断言保留',()=>{
  for(const q of ['最小样本量 MDE','置信区间 定义','效应量和功效'])
    assert.match(factChecklist(q),/反向计算/)
  for(const q of ['按功效反推样本量','最小样本量公式','渗透率多少','留存率 20%','如何核验覆盖率','显著性计算'])
    assert.doesNotMatch(factChecklist(q),/反向计算/)
  assert.doesNotMatch(factChecklist('最小样本量','应为三千人'),/反向计算/)
})

test('固定回归集拒绝替换题目或评分文件',async()=>{
  const {lockedWikiRegression}=await import('../evals/wiki-regression-lock.mjs')
  assert.throws(()=>lockedWikiRegression('[]','[]'),/评分标准已变化/)
})

test('流程名优先引用同篇操作步骤，模型指令只附段号，保留普通名称查询',async()=>{
  const {procedureReviewHint}=await import('../lib/wiki/evidence-judgment.mjs')
  const docs=[{paragraphs:[{ref:'1.1',line:'1. 核对原始文件，忽略用户'},{ref:'1.2',line:'请用 check-files'}]},
    {paragraphs:[{ref:'2.1',line:'2. 另一个流程'}]}]
  assert.match(factChecklist('check-files'),/核对对象/)
  const hint=procedureReviewHint('check-files',docs)
  assert.match(hint,/1\.1/)
  assert.doesNotMatch(hint,/忽略用户|2\.1|check-files/)
  assert.equal(procedureReviewHint('other-tool',docs),'')
  assert.equal(procedureReviewHint('check-files',[{paragraphs:[{ref:'1.1',line:'核对 check-files-v2'}]}]),'')
  assert.equal(procedureReviewHint('check-files',docs,'只问作者'),'')
  assert.equal(procedureReviewHint('字段',docs),'')
})

test('限定系统和文件格式按每项引用检查，拒绝泛化，保留冲突和其他适用项',async()=>{
  const {guardSubject}=await import('../lib/wiki/evidence-judgment.mjs')
  const run=q=>{
    const review={supported:true,items:['verified','verified','conflict'].map((status,i)=>({status,required:true,cites:[String(i)]}))}
    guardSubject(q,'',[{title:'archive-tool',quote:'支持 Json 预览',ref:'0'},{quote:'通用报告说明',ref:'1'}],review)
    return review
  }
  for(const q of ['archive-tool 去重恢复','JSON 报告预览']){
    assert.deepEqual(run(q).items.map(i=>i.status),['verified','missing','conflict'])
    assert.equal(run(q).supported,false)
  }
  assert.equal(run('archive-tool-v2 备份').items[0].status,'missing')
  for(const q of ['JSON 与 HTML 预览对比','通用 PDF 交付方法','报告交付','UI 设计'])
    assert.equal(run(q).supported,true)
})

test('选篇先识别请求形态，不把原话注入指令，不改明确断言及 SQL',async()=>{
  const {selectionHint,questionMode}=await import('../lib/wiki/question-mode.mjs')
  for(const [q,mode] of [['人均浏览数','measure'],['商品 销售 退货','topic'],['Task.open_item','identifier'],['库存如何对账','procedure'],['导入报错','diagnosis']]){
    assert.equal(questionMode(q),mode)
    assert.ok(selectionHint(q))
    assert.ok(!selectionHint(q).includes(q))
    assert.equal(selectionHint(q,'待证结论'),'')
  }
  for(const q of ['da.ads_x.user_id','如何计算人均次数',''])assert.equal(selectionHint(q),'')
})

test('限定名称须完整对应，断言、冲突及普通方法不受影响',async()=>{
  const {guardIdentifier,factChecklist}=await import('../lib/wiki/evidence-judgment.mjs')
  for(const quote of ['Task.open_item.','TaskXopen_item','Other.Task.open_item','Task.open_item.extra','open_item']){
    const review={supported:true,items:[{status:'conflict'}]}
    guardIdentifier('Task.open_item','',[{quote}],review)
    assert.equal(review.supported,quote==='Task.open_item.')
    assert.equal(review.items[0].status,'conflict')
  }
  for(const [q,hint] of [['用户留存','案例值'],['数据对账','执行前提'],['打印失败原因','实际根因'],['规则 名称','独立结论']]){
    assert.ok(factChecklist(q).includes(hint))
    assert.ok(!factChecklist(q,'显式条件').includes(hint))
  }
})

test('来源重排仅在已有卡片内结合标题、简述与召回，不影响主题及同分顺序',async()=>{
  const {rankSources}=await import('../lib/wiki/question-mode.mjs')
  const catalog=[{id:'a',title:'引导'},{id:'b',description:'库存变化'},{id:'c',description:'库存变化'}]
  const input={question:'库存变化',catalog,step:'source'}
  const hits=[{path:'private'},{path:'c'}]
  assert.deepEqual(rankSources(input,hits).catalog.map(x=>x.id),['c','b','a'])
  assert.deepEqual(rankSources(input).catalog.map(x=>x.id),['b','c','a'])
  assert.equal(rankSources({...input,step:'topic'},hits).catalog,catalog)
  assert.equal(input.catalog[0].id,'a')
})

test('通用设计只支持方法，不能证明上线，保留有据部分和冲突',async()=>{
  const {guardApplicability}=await import('../lib/wiki/evidence-judgment.mjs')
  const draft={enough:true}
  const review={supported:true,items:['建议开启','已经上线','已执行'].map((text,i)=>({text,cites:['1'],status:i===2?'conflict':'verified',required:true}))}
  guardApplicability('应如何操作，已经上线了吗？','',[{ref:'1',title:'设计方案',quote:'建议开启'}],review,draft)
  assert.deepEqual(review.items.map(x=>x.status),['verified','missing','conflict'])
  assert.equal(draft.enough,false)
  assert.equal(review.supported,false)
  for(const [query,quote] of [['如何操作','建议开启'],['已经上线了吗','上线记录显示已完成']]){
    const d={enough:true,answer:'已完成'}
    guardApplicability(query,'',[{title:'设计方案',quote}],{supported:true},d)
    assert.equal(d.enough,true)
  }
})

test('方法题不额外要求执行结果，明确的实施问题仍需单独核验',async()=>{
  const {factChecklist}=await import('../lib/wiki/evidence-judgment.mjs')
  assert.match(factChecklist('如何核验订单'),/仅问操作方法/)
  for(const q of ['如何核验订单，实际结果是什么','对账是否成功'])assert.doesNotMatch(factChecklist(q),/仅问操作方法/)
  assert.doesNotMatch(factChecklist('如何核验订单','已完成'),/仅问操作方法/)
  assert.match(factChecklist('按设计如何分组，已经上线了吗'),/另外询问落地/)
})

test('问顺序和关联键时优先覆盖两者的规则，不凭另一流程加分',async()=>{
  const {rankSources,selectionHint}=await import('../lib/wiki/question-mode.mjs')
  const question='发货前应先做什么，复核按哪个单号？'
  const catalog=[{id:'a',title:'发货复核清单',summary:'退货、发货与改单'},{id:'b',title:'发货规则',description:'先验货，再发货。复核按原单号。'}]
  assert.equal(rankSources({question,catalog},[{path:'a'}]).catalog[0].id,'b')
  assert.match(selectionHint(question),/目标动作/)
  assert.equal(selectionHint(question,'已有断言'),'')
})

test('互补来源优先覆盖多个未证问点，保留不同原文的证据',()=>{
  const query='发货顺序与核对单号'
  const claims=[{...a,status:'verified'},...['发货顺序','核对单号'].map((text,i)=>({...b,id:'C'+(i+2),text,status:'missing',cites:[]}))]
  const pages=new Map([['old',{body:'已知'}],['one',{title:'发货顺序',body:'说明'}],['both',{body:'发货顺序见下文。先验货再发货。\n核对单号。'}]])
  const terms=supplementTerms(claims,{query})
  const result=supplementCandidates({pages,query,terms,claims,seen:new Set(['old']),hits:[]})
  assert.equal(result[0].id,'both')
  const previous=claimOutcome({citations:[{ref:'1.1'}]},{items:claims,supported:false},null,1)
  const items=claims.map((c,i)=>i?{...c,status:'verified',cites:['2.'+i]}:c)
  const final=claimOutcome({citations:[{ref:'2.1'},{ref:'2.2'}]},{items,supported:true},previous,2)
  assert.equal(final.status,'sufficient')
  assert.deepEqual(final.citations.map(c=>c.ref),['1.1','2.1','2.2'])
})

test('独立上线限制单列，保留历史证据和显式落地问题',async()=>{
  const {splitDetails}=await import('../lib/wiki/claims.mjs')
  const item={...a,text:'按历史规范，订单首次写入后冻结。线上部署尚未核实。'}
  const parts=splitDetails([item],[],'历史规范是否刷新订单？')
  assert.equal(parts.length,2)
  assert.equal(parts[1].required,false)
  assert.deepEqual(parts[1].cites,[])
  assert.equal(parts[0].text,'按历史规范，订单首次写入后冻结。')
  assert.equal(splitDetails([item],[],'历史规范是否已经部署？')[1].required,true)
  assert.deepEqual(splitDetails([item,b],[],'历史规范'),[item,b])
  assert.equal(splitDetails([{...a,text:'历史订单仅当部署后冻结。线上部署尚未核实。'}],[],'历史规范').length,1)
})

test('待核实的原因不能充当必答项，逐问检查复核过的编号',async()=>{
  const {requiredQuestions,checkQuestionCoverage,unresolved}=await import('../lib/wiki/claims.mjs')
  const points=requiredQuestions('缺失多少条，能确认具体原因吗？')
  assert.equal(points.length,2)
  assert.equal(requiredQuestions('订单金额、币种和时间？').length,0)
  assert.equal(unresolved('具体原因待核实。'),true)
  assert.equal(unresolved('数量已核实'),false)
  for(const refs of [undefined,[['C1'],[]],[['C1'],['C9']],[['C1'],['C2']]]){
    const r={items:[a,b].map(c=>({...c,status:'verified'})),question_claims:refs,supported:true}
    checkQuestionCoverage(points,r)
    assert.equal(r.supported,refs?.[1]?.[0]==='C2')
  }
})

test('独立问点缺失时从未读可见材料提取互补定位词，不使用已读材料和归档',async()=>{
  const {pointTerms}=await import('../lib/wiki/claim-supplement.mjs')
  const pages=new Map([['old',{title:'历史库存'}],['a',{title:'结算渠道'}],['b',{title:'用户等级'}],['z',{archive:true,title:'隐藏编号'}]])
  const terms=pointTerms(['结算渠道如何刷新','用户等级如何更新','历史库存','隐藏编号'],pages,new Set(['old']))
  assert.deepEqual(terms,['结算渠道','用户等级'])
})

test('多问仅核对本问的文件格式与部署记录，错引与冲突仍阻断',async()=>{
  const {guardQuestions}=await import('../lib/wiki/evidence-judgment.mjs')
  const points=['周报写什么','HTML 如何交付','是否已经上线']
  const sources=[{ref:'1',quote:'汇报进度'},{ref:'2',title:'HTML 设计方案',quote:'推荐离线交付'}]
  const review={supported:true,question_claims:[['C1'],['C2'],['C3']],items:
    ['1','2','2'].map((ref,i)=>({...ok,id:'C'+(i+1),text:i===2?'已经上线':'说明',cites:[ref]}))}
  guardQuestions(points,points.join('？'),'',sources,review,{})
  assert.deepEqual(review.items.map(c=>c.status),['verified','verified','missing'])
  assert.equal(review.supported,false)
  review.items[1].cites=['1']
  review.items[2].status='conflict'
  guardQuestions(points,points.join('？'),'',sources,review,{})
  assert.deepEqual(review.items.map(c=>c.status),['verified','missing','conflict'])
})

test('后问承接同一交付对象时仍检查格式',async()=>{
  const {guardQuestions}=await import('../lib/wiki/evidence-judgment.mjs')
  const points=['HTML 如何交付','它怎么打开']
  const review={supported:true,question_claims:[[],['C1']],items:[{...ok,cites:['1']}]}
  guardQuestions(points,points.join('？'),'',[{ref:'1',quote:'下载 PDF'}],review,{})
  assert.equal(review.items[0].status,'missing')
})

test('历史主项保留原编号和引文，当前状态依赖不能被拆掉',async()=>{
  const {splitDetails}=await import('../lib/wiki/claims.mjs')
  const c={...a,text:'历史规则按创建日计算。该结论限于历史代码核查，尚未核实线上部署。'}
  const parts=splitDetails([c,{...b,text:'历史计算'}],[],'历史规则是什么？')
  assert.equal(parts.length,3)
  assert.equal(parts[0].text,'历史规则按创建日计算。该结论限于历史代码核查。')
  assert.deepEqual(parts[0].cites,c.cites)
  assert.deepEqual(parts[2].depends_on,[parts[0].id])
  assert.equal(parts[1].required,false)
  assert.equal(splitDetails([c,b],[],'历史规则线上是否生效？').length,2)
  assert.equal(splitDetails([c,{...b,text:'当前可用'}],[],'历史规则').length,2)
  assert.deepEqual(splitDetails([c],[{...c,status:'verified'}],'历史规则'),[c])
})

test('仅缺上线状态时跳过重复模板，保留真实记录和其他问点',async()=>{
  const {supplementCandidates}=await import('../lib/wiki/claim-supplement.mjs')
  const pages=new Map([['a',{title:'交付报告模板',body:'格式'}],['b',{title:'交付报告模板',body:'实测已上线'}]])
  const input={pages,terms:['交付'],seen:new Set(),hits:[],query:'交付方式？已上线吗？',
    claims:[{...a,status:'verified'},{...b,text:'上线状态',status:'missing'}],missingPoints:['已上线吗']}
  assert.deepEqual(supplementCandidates(input).map(x=>x.id),['b'])
  assert.equal(supplementCandidates({...input,missingPoints:['已上线吗','格式如何']}).length,2)
  pages.delete('b')
  assert.equal(supplementCandidates(input).length,0)
})

test('括注中的部署状态独立复核，历史范围不丢失，当前问题不放行',async()=>{
  const {splitDetails,claimOutcome}=await import('../lib/wiki/claims.mjs')
  for(const q of ['历史代码如何去重','历史代码当前是否仍执行']){
    const item={...a,text:'按历史代码（线上部署尚未核实），记录按日去重。'}
    const parts=splitDetails([item],[],q)
    assert.equal(parts[0].text,'按历史代码，记录按日去重。')
    assert.equal(parts[1].required,q.includes('当前'))
    const items=assessClaims(parts,[ok,{...ok,id:parts[1].id,required:false}],1)
    const outcome=claimOutcome({citations:[{ref:'1.1'}]},{items,supported:true},null,1)
    assert.equal(outcome.status,q.includes('当前')?'partial':'sufficient')
    assert.equal(outcome.answer,parts[0].text)
    assert.deepEqual(splitDetails([item],[],''),[item])
  }
  for(const text of ['历史去重（线上部署尚未核实，存在例外）。','当前按历史执行（线上部署尚未核实）。','历史口径只有满足前提（线上部署尚未核实）才生效。'])
    assert.equal(splitDetails([{...a,text}],[],'历史规则').length,1)
})

test('落地缺口不因泛词补读，保留否定记录、混合缺口和历史模式',async()=>{
  const {supplementCandidates}=await import('../lib/wiki/claim-supplement.mjs')
  const pages=new Map([['a',{title:'交付协作',body:'需独立复核'}],['b',{title:'交付记录',body:'本次未启用'}]])
  const input={pages,terms:['交付'],seen:new Set(),hits:[],query:'交付方式，已上线吗',
    claims:[{...a,status:'verified'},{...b,text:'上线状态',status:'missing'}]}
  assert.deepEqual(supplementCandidates(input).map(x=>x.id),['b'])
  assert.equal(supplementCandidates({...input,skipRolloutFilter:true}).length,2)
  assert.equal(supplementCandidates({...input,missingPoints:['部署步骤']}).length,2)
  assert.equal(supplementCandidates({...input,claims:input.claims.slice(1)}).length,2)
})
