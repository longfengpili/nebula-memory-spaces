import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes,createHash} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'

// 浏览器驱动由验收环境提供，可用 NEBULA_TEST_PLAYWRIGHT 指向本机安装。
const require = createRequire(import.meta.url)
const {chromium} = require(process.env.NEBULA_TEST_PLAYWRIGHT || 'playwright')
async function verify(root) {
  let browser, server
  try {
    const dest = path.join(root,'package')
    process.chdir(dest)
    const load = name=>import(pathToFileURL(path.join(dest,name)).href)
    const reservation = net.createServer().listen(0,'127.0.0.1')
    await once(reservation,'listening')
    const port = reservation.address().port
    await new Promise(resolve=>reservation.close(resolve))
    const origin = 'http://127.0.0.1:'+port
    const token = randomBytes(32).toString('hex')
    const home = path.join(root,'home')
    await fs.mkdir(home)
    Object.assign(process.env,{USERPROFILE:home,HOME:home,NEBULA_TEAM_ORIGIN:origin,NEBULA_TEAM_MODE:'1',
      NEBULA_ADMIN_TOKEN:token,NEBULA_SPACES_DIR:path.join(root,'spaces'),MEMORY_NEBULA_PORT:String(port),
      MEMORY_NEBULA_DISABLE_HINDSIGHT:'1',DATA_AGENT_STATE_DIR:path.join(root,'agent')})
    const {MemoryDatabase} = await load('lib/memory-database.mjs')
    MemoryDatabase.prepare(process.env.NEBULA_SPACES_DIR).close()
    const {ProjectMemory} = await load('lib/project-memory.mjs')
    const service = new ProjectMemory(process.env.NEBULA_SPACES_DIR)
    const title = '离线包验收口径'
    const definition = '测试证据来自独立解压的交付包'
    let reviewScope
    try {
      const {workspace_id} = service.management.createWorkspace({name:'验收空间'})
      const {project_id} = service.management.createProject({workspace_id,name:'验收项目',project_type:'product'})
      const bytes = Buffer.from(definition)
      service.importProjectKnowledge({workspace_id,project_id,import_key:'package-test',confirm:true,confirmation_ref:'测试确认',
        original:{filename:'source.md',base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')},
        notes:[{title,concept_key:'package-test',scope:'离线验收',definition}]})
      const target=service.native.overviewPages(workspace_id,project_id).find(page=>page.title===title)
      const originalId=target.path.slice(7)
      const {record_id: _recordId,...saved}=service.database.memory(JSON.stringify([workspace_id,originalId]))
      const copyId='00000000-0000-4000-a000-000000000001'
      service.database.putMemory({...saved,id:JSON.stringify([workspace_id,copyId]),title:'等价记忆验收样例',
        record:{...saved.record,id:copyId}})
      const historicalId='00000000-0000-4000-a000-000000000002'
      const older={...saved,id:JSON.stringify([workspace_id,historicalId]),title:'双时态样例口径',body:'历史分母为成熟新增',
        updated_at:'2026-07-01T00:00:00.000Z',record:{...saved.record,id:historicalId,concept_key:'historical-package-test',
          confirmed_at:'2026-07-01T00:00:00.000Z',validity:{from:'2026-06-01',to:null,evidence:'隔离测试依据'}}}
      service.database.putMemory(older)
      service.database.putMemory({...older,body:'现行分母为全部活跃',updated_at:'2026-07-03T00:00:00.000Z'})
      const personalArchive=Buffer.from('隔离测试归档原文')
      service.sourceArchive.saveDatabase({id:'S471234',version:'v001',title:'个人归档双时态验收',files:[
        {name:'source.md',index:0,size:personalArchive.length,sha256:createHash('sha256').update(personalArchive).digest('hex')}
      ]},[personalArchive],{savedAt:'2026-06-10T00:00:00Z'})
      service.database.db.prepare('UPDATE source_archives SET chat_summary=?,updated_at=? WHERE id=?')
        .run('这是后来整理的摘要','2026-06-20T00:00:00Z','S471234')
      const {configureDirectory}=await load('lib/wiki/project-directory.mjs')
      configureDirectory(service,{enabled:true,scopes:[{workspace_id,project_id}],web_trigger:'manual'})
      reviewScope={workspace_id,project_id}
      const reviewTitles=['Wiki 待采纳样例','Wiki 待驳回样例','描述待采纳样例','描述待驳回样例']
      const reviewBody='只统计满足条件的新增用户。'
      for(const [index,reviewTitle] of reviewTitles.entries()){
        const bytes=Buffer.from(reviewBody+index)
        service.importProjectKnowledge({...reviewScope,import_key:'review-test-'+index,confirm:true,confirmation_ref:'测试确认',
          original:{filename:'review.md',base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')},
          notes:[{title:reviewTitle,concept_key:'review-test-'+index,scope:'仅用于隔离验证',definition:reviewBody}]})
      }
      const {directoryKey,directoryInventory,directorySnapshot,publishDirectory}=await load('lib/wiki/project-directory.mjs')
      const {saveTopicReviews}=await load('lib/wiki/topic-review-records.mjs')
      const wikiEntries=directoryInventory(service,reviewScope).map(source=>({...source,topic:source.title,summary:source.title,quote:source.body}))
      publishDirectory(service,reviewScope,directorySnapshot(reviewScope,wikiEntries),null)
      const wikipedia=wikiEntries.find(row=>row.title===title)
      const topics=reviewTitles.slice(0,2).map((name,index)=>{
        const row=wikiEntries.find(entry=>entry.title===name)
        return {kind:'link',status:'pending',from:row.topic,to:wikipedia.topic,options:[wikipedia.topic],moves:[{id:row.id,title:row.title,to:wikipedia.topic}],
          sources:[row,wikipedia],reason:'隔离测试来源 '+index}
      })
      saveTopicReviews(service,directoryKey(reviewScope),topics)
      const {InspectionModel}=await load('lib/inspection/inspection-model.mjs')
      const model=new InspectionModel({dataRoot:service.root})
      model.configure({base_url:'http://127.0.0.1:1/v1',model:'test-model',
        scopes:{all:true,personal:false,workspaces:[],projects:[]},policy:{
          enhance:true,enhance_backlog:true,enhance_memory:true,background:false}})
      service.descriptors.batch()
      const insert=service.database.db.prepare(`INSERT INTO description_jobs(id,revision,fingerprint,scope,state,review,updated)
        SELECT d.id,d.revision,d.fingerprint,json_object('workspace_id',m.workspace_id,'project_id',m.project_id,
          'kind','memory','owner_level',m.owner_level,'stamp',m.updated_at),'review',?,?
        FROM memory_entries m JOIN memory_descriptors d ON d.id='business:'||m.entry_id
        WHERE m.title=? AND d.active=1`)
      const proposal=JSON.stringify({auto:{},applied:{},review:{suggestions:{synonyms:['语义需复核']},quote:reviewBody}})
      for(const reviewTitle of reviewTitles.slice(2)) assert.equal(insert.run(proposal,Date.now(),reviewTitle).changes,1)
    } finally {service.database.close()}
    server = await (await load('lib/runtime/index.mjs')).start()
    assert.ok(!server.reused)
    browser = await chromium.launch({channel:process.env.NEBULA_TEST_BROWSER || undefined})
    const page = await browser.newPage()
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin+'/memories')
    await page.locator('#secret').fill(token)
    await page.getByRole('button',{name:'登录'}).click()
    await page.waitForURL('**/memory-settings')
    const reviewUrl=(kind)=>origin+'/memory-reviews?'+new URLSearchParams({kind,workspace:reviewScope.workspace_id,project:reviewScope.project_id})
    for(const [kind,labels] of [['wiki',['Wiki 待采纳样例','Wiki 待驳回样例']],['description',['描述待采纳样例','描述待驳回样例']]]){
      await page.goto(reviewUrl(kind))
      const queue=page.locator('#review-queue')
      const pane=page.locator('#review-detail')
      await queue.getByRole('button',{name:new RegExp(labels[0])}).click()
      await pane.getByText('来源摘录',{exact:true}).waitFor()
      const [accepted]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/decisions')),
        pane.getByRole('button',{name:'采纳建议'}).click()])
      assert.equal(accepted.status(),200,kind+' 采纳 · '+await accepted.text())
      await page.locator('#review-status').getByText(/已采纳建议/).waitFor()
      await queue.getByRole('button',{name:new RegExp(labels[1])}).click()
      const [rejected]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/decisions')),
        pane.getByRole('button',{name:'驳回建议'}).click()])
      assert.equal(rejected.status(),200,kind+' 驳回 · '+await rejected.text())
      await page.locator('#review-status').getByText(/已驳回建议/).waitFor()
      for(const [state,label,outcome] of [['confirmed',labels[0],'已采纳'],['rejected',labels[1],'已驳回']]){
        await page.locator('#review-state').selectOption(state)
        await queue.getByRole('button',{name:new RegExp(label)}).click()
        await pane.getByText(new RegExp(outcome)).first().waitFor()
        await pane.getByText(/所有者/).first().waitFor()
      }
    }
    await page.goto(origin+'/memories')
    await page.locator('#query').fill(title)
    await page.locator('#search-submit').click()
    await page.locator('#results .recall-row').filter({hasText:title}).first().click()
    await page.locator('#detail[open]').waitFor()
    await page.locator('#detail-body').getByText(definition,{exact:false}).first().waitFor()
    const ranking=page.locator('#detail-ref');
    await ranking.getByText('基础分', {exact:false}).waitFor();
    await ranking.getByRole('spinbutton',{name:'当前手动权重 (%)'}).fill('5');
    await ranking.getByRole('button',{name:'保存权重'}).click();
    await ranking.getByRole('status').getByText('已保存，下次召回生效。').waitFor();
    await ranking.getByRole('button',{name:'标记有用'}).click();
    await ranking.getByRole('button',{name:'取消有用标记'}).waitFor();
    await page.goto(origin+'/memory-settings');
    await page.getByRole('tab',{name:'四路召回'}).click();
    await page.getByLabel('使用反馈参与排序').check();
    await page.getByRole('button',{name:'保存四路召回设置'}).click();
    await page.getByText('已保存。下一次检索生效。',{exact:true}).waitFor();
    await page.goto(origin+'/memories');
    await page.locator('#query').fill(title);
    await page.locator('#search-submit').click();
    await page.locator('#results .recall-row').filter({hasText:title}).first().click();
    await ranking.getByText(/使用 \+1\.5%.*手动 \+5%/).waitFor();
    await ranking.getByText('合并等价记忆',{exact:true}).click();
    await ranking.getByRole('combobox',{name:'选择要合并的记忆'}).waitFor();
    await ranking.getByRole('button',{name:'提交合并审核'}).click();
    await ranking.getByRole('link',{name:'打开记忆审核'}).click();
    await page.getByRole('button',{name:/离线包验收口径/}).first().click();
    await page.getByRole('button',{name:'审核合并'}).click();
    const decision=page.locator('#review-confirm-form');
    await decision.locator('select').selectOption('merge');
    await decision.locator('#review-evidence').fill('隔离库验证等价合并');
    await Promise.all([page.waitForResponse(response=>/\/api\/reviews\/[^/]+\/decisions$/.test(response.url()) && response.ok()),
      decision.locator('#review-submit').click()]);
    const catalog=(await (await page.request.get(origin+'/api/memories')).json()).items;
    const item=catalog.find(entry=>entry.title===title);
    assert.ok(item?.workspace_id && item?.project_id);
    await page.goto(origin+'/memories?'+new URLSearchParams({workspace:item.workspace_id,project:item.project_id}));
    let evidenceRequests=0;
    page.on('request',request=>{ if (/search-history\/[^/]+\/evidence$/.test(request.url())) evidenceRequests++; });
    await page.locator('#query').fill('zz-empty-package-evidence-test');
    await page.locator('#search-submit').click();
    const verify=page.getByRole('button',{name:'核对原文',exact:true});
    await verify.waitFor();
    assert.equal(evidenceRequests,0);
    await Promise.all([page.waitForResponse(response=>/search-history\/[^/]+\/evidence$/.test(response.url()) && response.ok()),verify.click()]);
    assert.equal(evidenceRequests,1);
    await page.locator('#query').fill('双时态样例口径');
    await page.locator('#search-time-options summary').click();
    await page.locator('#search-as-of').fill('2026-06-02');
    await page.locator('#search-known-at').fill('2026-07-02T12:00');
    const [historical]=await Promise.all([page.waitForResponse(response=>response.url().includes('known_at=') && response.ok()),
      page.locator('#search-submit').click()]);
    const asKnown=await historical.json();
    assert.equal(asKnown.hits[0].definition,'历史分母为成熟新增');
    assert.equal(asKnown.hits[0].revision_number,1);
    await page.locator('#results .recall-row').filter({hasText:'双时态样例口径'}).first().click();
    await page.locator('#detail[open]').getByRole('tab',{name:'正文',exact:true}).click();
    await page.locator('#detail-body').getByText('历史分母为成熟新增',{exact:true}).waitFor();
    await page.goto(origin+'/memories?workspace=%3Apersonal_knowledge');
    await page.locator('#query').fill('个人归档双时态验收');
    await page.locator('#search-time-options summary').click();
    await page.locator('#search-known-at').fill('2026-06-15T12:00');
    const [archiveResult]=await Promise.all([page.waitForResponse(response=>response.url().includes('known_at=') && response.ok()),
      page.locator('#search-submit').click()]);
    const raw=await archiveResult.json();
    assert.equal(raw.hits[0].historical_archive_only,true);
    assert.equal(raw.hits[0].definition,'');
    await page.locator('#results .recall-row').filter({hasText:'个人归档双时态验收'}).first().click();
    await page.locator('#detail[open] #detail-files').getByRole('link',{name:'source.md'}).waitFor();
    assert.equal(await page.locator('#detail-body').getByText('这是后来整理的摘要',{exact:true}).count(),0);
    await page.setViewportSize({width:390,height:844})
    await page.goto(origin+'/memory-settings#ai-description-review')
    await page.waitForURL('**/memory-reviews?kind=description')
    assert.equal(await page.locator('#review-kind').inputValue(),'description')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(errors,[])
    console.log('实际交付包验证通过：登录、搜索和记忆正文。')
  } finally {
    await browser?.close()
    await server?.stop()
  }
}

if (process.argv[2] === '--verify') {
  await verify(process.argv[3])
} else {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'nebula-package-'))
  try {
    const npm = process.env.npm_execpath
    assert.ok(npm,'请通过 npm run check:package-browser 运行')
    const [packed] = JSON.parse(execFileSync(process.execPath,[npm,'pack','--ignore-scripts','--json','--pack-destination',root],{encoding:'utf8'}))
    execFileSync('tar',['-xf',path.join(root,packed.filename),'-C',root])
    // 独立进程退出后 Windows 才会释放所有 SQLite 文件句柄。
    execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--verify',root],{stdio:'inherit',timeout:90000})
  } finally {
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
