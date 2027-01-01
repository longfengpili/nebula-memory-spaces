'use strict';

(() => {
  const byId = id => document.getElementById(id)
  const clients = { web:'星云网页', 'data-agent':'data-agent', mcp:'MCP', cli:'CLI', api:'本地 API' }
  const modes = { hybrid:'四路召回', lexical:'词法', mcp:'MCP 召回', local:'本地', dual:'双引擎' }
  const arms = { lexical:'词法匹配', time:'时间匹配', graph:'关系扩散', profile:'画像' }

  const text = (tag, value, className) => {
    const node = document.createElement(tag)
    node.textContent = value
    if (className) node.className = className
    return node
  }
  const clock = value => formatNebulaTime(value, true) || '—'
  const scopeLabel = scope => {
    if (!scope) return '检索范围未记录'
    if (scope.kind === 'all') return '全部记忆'
    if (scope.kind === 'personal') return '个人记忆 · 知识条目'
    if (scope.kind === 'ordinary') return [
      scope.workspace && scope.workspace !== '本地普通库' ? scope.workspace : '本地记忆库', scope.namespace
    ].filter(Boolean).join(' / ')
    return [scope.workspace ?? scope.workspace_id, scope.project ?? scope.project_id ?? '全部项目',
      scope.directory ?? scope.context_id].filter(Boolean).join(' / ')
  }
  const evidenceStates = {sufficient:'证据充分',partial:'部分支持',insufficient:'证据不足',incomplete:'未完成'}
  function historyTags(row) {
    const tags=text('span','','history-tags')
    const signals=row.signals
    if (!signals) return tags
    const labels={wiki:'Wiki 参与',sql:'SQL 原件核验',verify:'证据核验',recall:'四路召回',other:'其他检索'}
    tags.append(text('span',labels[signals.method]))
    if (signals.retry) tags.append(text('span','补查'))
    const status=row.evidence_status ?? row.evidence?.status
    if (status) tags.append(text('span',evidenceStates[status],status==='sufficient'?'':'attention'),
      text('span',signals.citations==null?'返回未记录':'引用 '+signals.citations+' 条'))
    return tags
  }
  function hitSummary(row) {
    const count=row.replay?.compact ? row.replay.returned?.hits.length ?? null :
      row.returned_count===undefined ? row.total ?? row.hits?.length : row.returned_count
    const result=count==null ? '返回数量未记录' : count===0 ? '返回 0 条' : '返回 '+count+' 条'
    return row.status==='partial' ? result+' · 部分来源不可读取' : result
  }
  const button = (name, click) => {
    const node = text('button', name)
    node.type = 'button'
    node.addEventListener('click', click)
    return node
  }
  const purposes={topic:'选择主题',subtopic:'选择子主题',source:'选择来源记忆',fallback:'选择同范围候选',
    judge:'判断证据',verify:'复核结论',revise:'修订结论',reverify:'再次复核'}
  const outcomes={selected:'已选中',skipped:'未选中',sufficient:'证据充分',insufficient:'证据不足',
    supported:'复核通过',revise_needed:'需修订',rejected:'复核未通过',failed:'执行失败',
    invalid_selection:'选项无效',invalid_citation:'引文无效',invalid_judgment:'判断格式无效',
    busy:'模型忙',paused:'已暂停',budget:'额度不足',out_of_scope:'范围未授权',disabled:'未启用'}
  const duration=ms=>ms>=1000?(ms/1000).toFixed(2)+' 秒':ms+' 毫秒'
  const badge=(label,ai=false)=>text('span',label,'processing-tag '+(ai?'processing-ai':'processing-local'))
  function processing(row,preview) {
    const trace=row.evidence?.trace
    const calls=trace?.model_calls
    const legacy=!Array.isArray(trace?.model_steps)
    const localRecall=preview || Boolean(row.recall) || ['hybrid','lexical','local'].includes(row.options?.mode)
    const confirmed=trace?.decisions?.some(step=>step.verification!=='archived_sql') || trace?.directory?.length
    if (calls>0) return {ai:!legacy || Boolean(confirmed),label:legacy && !confirmed?'AI 尝试':'AI 参与',
      count:(legacy?'模型尝试 ':'模型调用 ')+calls+' 次'}
    if (calls===0 || (!row.evidence && localRecall && (preview || row.replay?.trigger) &&
        !['requested','automatic','explicit','manual'].includes(row.replay?.trigger) &&
        row.options?.mode!=='dual'))
      return {label:'纯本地',count:'模型调用 0 次'}
    return {label:'调用情况未记录'}
  }
  function renderModelSteps(target,trace) {
    const steps=trace.model_steps
    if (!steps?.length) {
      if (trace.model_calls>0) target.append(text('p','旧记录仅保存尝试次数，未记录逐次耗时与结果。','muted'))
      return
    }
    const list=text('ol','','model-steps')
    for (const step of steps) {
      const li=text('li','','model-step')
      li.append(badge(step.sent?'AI':'未发出',step.sent),text('span',purposes[step.purpose] ?? '模型请求'),
        text('span',outcomes[step.result] ?? '未记录','model-outcome'),
        text('span',step.sent && Number.isFinite(step.elapsed_ms)?duration(step.elapsed_ms):'—','model-time'))
      if (step.usage) li.append(text('span','Token 输入 '+step.usage.input+' · 输出 '+step.usage.output,'muted'))
      list.append(li)
    }
    target.append(text('strong','模型调用明细'),list)
  }
  function renderEvidenceTrace(trace,sourceLink,inline) {
    if (!trace) return null
    const details=document.createElement(inline?'section':'details')
    if (!inline) details.append(text('summary','证据检索过程'))
    if (!inline && Number.isFinite(trace.elapsed_ms)) details.append(text('p','核验耗时 '+duration(trace.elapsed_ms),'muted'))
    renderModelSteps(details,trace)
    const ordered = (title, rows, item,kind) => {
      if (!rows?.length) return
      const list=document.createElement('ol')
      rows.forEach((row,index)=>{
        const entry=document.createElement('li')
        entry.append(item(row,index))
        list.append(entry)
      })
      const heading=text('strong',title)
      if (kind) heading.append(badge(kind,kind==='AI'))
      details.append(heading,list)
    }
    ordered('检索内容',trace.queries,(query,index)=>text('span',(index ? '关键词补查 · ' : '原问 · ')+query))
    const steps={topic:'主题',subtopic:'子主题',source:'原文',fallback:'同范围候选'}
    const ranges={project:'项目',workspace:'空间',personal:'个人'}
    ordered('Wiki 选页',trace.directory,row=>text('span',
      [ranges[row.range],steps[row.step],row.selection ?? '未选中'].filter(Boolean).join(' · ')),'AI')
    ordered('实际读取的原文',trace.reads,row=>sourceLink(row),'本地')
    ordered('证据判断',trace.decisions,row=>text('span',[
      row.revised ? '已用原文修订' : '',row.enough ? row.verification==='archived_sql' ? 'SQL 原件已核验' : '复核通过' :
        row.verification==='rejected' ? '复核未通过' : '证据不足',
      row.gap
    ].filter(Boolean).join(' · ')),trace.route==='archived_sql'?'本地':trace.model_calls?'AI':null)
    if (trace.citations_checked) {
      const verified=text('strong','按段号核对原文引用')
      verified.append(badge('本地'))
      details.append(verified)
    }
    return details
  }
  function renderEvidence(target,evidence,openCitation,{historical=false,traceTarget}={}) {
    function fileLink(source,label) {
      const {archive_id,index,name}=source.source_file
      const file=text('a',label ?? name)
      file.href=nebulaMemoryRequest('archive-file',{archive_id,file:index})
      return file
    }
    function sourceLink(source,prefix='') {
      if (source.route==='sql_archive' && source.source_file) return fileLink(source,prefix+source.source_file.name)
      const label=prefix+(source.title ?? source.path ?? '未知来源')
      if (historical && !source.id) return text('span',label+' · 来源标识缺失，无法回读原文','muted')
      if (historical && !source.revision_id) return text('span',label+' · 未记录修订编号，无法核对当时原文','muted')
      const link=button(label,()=>openCitation(source,link))
      link.disabled=!source.id
      return link
    }
    const failures = {model_unavailable:'模型未就绪',model_paused:'模型未就绪或已暂停',model_busy:'模型正在处理其他任务',
      model_out_of_scope:'当前范围未获模型调用授权',model_failed:'模型调用失败',
      response_budget:'响应长度受限',model_budget:'模型调用额度已用完',source_changed:'原文已变化，请重新搜索',
      directory_unavailable:'当前范围暂无可用的 Wiki 条目'}
    const status = [evidenceStates[evidence.status] ?? '未完成',failures[evidence.reason]].filter(Boolean).join(' · ')
    target.replaceChildren(text('p',status,'muted'))
    const traceInfo=evidence.trace
    if (traceInfo?.initiator) target.append(text('p',[
      traceInfo.initiator==='agent'?'Agent 申请':'显式核验',verificationLabels[traceInfo.reason],
      traceInfo.reused?'已复用 · 本次未调用模型':''].filter(Boolean).join(' · '),'muted'))
    if (evidence.claims?.length) {
      const list=text('ul','','wiki-evidence-list')
      const labels={verified:'已核实',missing:'缺证',conflict:'有冲突'}
      for(const claim of evidence.claims){
        const item=document.createElement('li')
        item.append(text('strong',(labels[claim.status]??'未完成')+' · '+claim.id+' '),
          claim.status==='verified'?claim.text:(claim.gap||'待补证'))
        if(claim.status==='verified') for(const ref of claim.cites){
          const source=evidence.citations?.find(row=>row.ref===ref)
          if(source)item.append(' ',sourceLink(source,'['+ref+'] '))
        }
        list.append(item)
      }
      const items=document.createElement('details')
      items.open=true
      const count=evidence.claims.filter(c=>c.status==='verified').length
      items.append(text('summary','逐项核验 · '+count+'/'+evidence.claims.length+' 项已核实'),list)
      target.append(items)
      if(evidence.status==='partial') target.append(text('p','仅可引用已核实项，整体尚未通过。','muted'))
    }
    const extra=traceInfo?.supplement
    if(extra){
      const stops={disabled_or_limited:'未开启或缺少具体线索',budget:'调用预算不足',no_version:'无适用版本',
        no_candidate:'无匹配来源',source_limit:'已达原文上限',model_call_limit:'调用已达上限',model_time_limit:'已达时限',model_budget:'额度已用完'}
      const methods={identifier:'字段精确匹配',relation:'关联记忆',recall:'四路召回',directory:'目录匹配'}
      const routes=[...new Set((extra.methods??[]).map(k=>methods[k]).filter(Boolean))]
      target.append(text('p',['缺口补查',extra.terms?.join('、'),routes.join('、'),'候选 '+extra.candidates+' 篇',
        '读取 '+extra.read+' 篇',stops[traceInfo.stop??extra.stop]].filter(Boolean).join(' · '),'muted'))
    }
    if (!evidence.claims?.length && evidence.answer) target.append(text('p',evidence.answer,'wiki-answer'))
    if (evidence.gap && evidence.status!=='sufficient') target.append(text('p',evidence.gap,'muted'))
    if (evidence.candidates?.length) {
      const candidates=text('ul','','wiki-evidence-list')
      for (const source of evidence.candidates) {
        const item=document.createElement('li')
        item.append(fileLink(source),' · '+source.field+' · 第 '+source.line_start+' 行')
        candidates.append(item)
      }
      target.append(text('p','候选 SQL 原件','muted'),candidates)
    }
    const processTrace=renderEvidenceTrace(evidence.trace,sourceLink,Boolean(traceTarget))
    if (traceTarget && processTrace) {
      traceTarget.append(processTrace)
    }
    const citations = evidence.citations ?? []
    if (traceTarget && !citations.length) return
    const hasCitations = citations.length > 0
    const sources = hasCitations ? citations : (evidence.trace?.reads ?? []).filter(source => source.id)
    if (!sources.length) {
      if (!traceTarget && processTrace) target.append(processTrace)
      return
    }
    if (!hasCitations) target.append(text('p','已核对原文','muted'))
    const list = text(hasCitations ? 'ol' : 'ul','','wiki-evidence-list')
    for (const source of sources) {
      const entry = document.createElement('li')
      entry.append(sourceLink(source,'查看原文 · '))
      if (source.route==='directory') entry.append(text('span',' · 通过 Wiki 定位','muted'))
      if (source.source_file && source.route!=='sql_archive') entry.append(' · ',fileLink(source,'下载 SQL 原件'))
      if (source.line_start) entry.append(text('span',' · 第 '+source.line_start+
        (source.line_end!==source.line_start ? '–'+source.line_end : '')+' 行','muted'))
      if (hasCitations) entry.append(text('p',source.quote,'muted'))
      list.append(entry)
    }
    target.append(list)
    if (!traceTarget && processTrace) target.append(processTrace)
  }
  function renderDecision(detail,row) {
    const reasons={
      ordinary:'普通查询，未请求核验',off:'本次请求关闭了核验',scope:'此范围不直接核验，请在项目内核对',
      disabled:'当时未启用项目 Wiki',condition:'查询条件不适用 Wiki 核验',channel:'当前接入方式不支持本次核验',
      compact:'网页精简查询不启动核验',explicit:'data-agent 请求核对原文',requested:'已提供核验入口',
      automatic:'网页自动核验',manual:row.evidence?'网页手动核验':'按需核验，未保存核验结果'
    }
    const trigger=row.replay?.trigger
    const note=[reasons[trigger] || '历史未记录触发原因',
      !row.evidence && ['automatic','explicit','requested'].includes(trigger) && '未保存核验结果',
      row.signals?.method==='sql' && '直接核验 SQL 归档原件'].filter(Boolean)
    if (!row.evidence) return note.join(' · ')
    detail.append(text('p',note.join(' · '),'muted'))
    if(!row.wiki_sources) return
    const sources=row.wiki_sources
    const count=state=>sources.filter(item=>item.state===state).length
    detail.append(text('p',['Wiki 选中并读取 '+sources.length+' 份原文','与召回重合 '+count('overlap')+' 份',
      '补充 '+count('added')+' 份',row.replay?.compact && !row.replay.returned?'最终引用未记录':'最终引用 '+sources.filter(item=>item.cited).length+' 份',
      count('unknown') && '无法比对 '+count('unknown')+' 份'].filter(Boolean).join(' · '),'wiki-counts'))
    for(const item of sources) detail.append(text('p',[
      {overlap:'已命中',added:'新增来源',unknown:'无法比对'}[item.state],
      item.cited?'最终引用':row.replay?.compact && !row.replay.returned?'返回未记录':'未引用',item.title].join(' · '),'muted'))
  }

  // 旧快照以中点分隔各项依据。只拆已知字段，未识别的说明照原样展示。
  function appendReasons(card,reason) {
    const line=(label,value)=>{
      const row=text('div','','arm-reason')
      row.append(text('span',label),typeof value==='string'?text('span',value):value)
      card.append(row)
    }
    for (const part of (reason || '未记录命中依据').split(' · ')) {
      const terms=/^(标题多词匹配|正文或范围多词匹配|原件文件名匹配|概念标识或条目别名)：(.+)$/.exec(part)
      if (terms) {
        line('匹配位置',terms[1].replace(/多词匹配$|匹配$/,''))
        const tags=text('span','','arm-terms')
        for (const word of terms[2].split('、')) tags.append(text('span',word))
        line('命中词',tags)
      } else if (part==='BM25F') line('匹配算法',part)
      else if (part.startsWith('最近收录：')) {
        const value=part.slice('最近收录：'.length)
        line('匹配原因','最近收录')
        line('收录时间',formatNebulaTime(value,true) || value)
      } else {
        const field=/^(关联表达|适用版本|业务时点|生效区间|依据|关系关联|来源精确匹配)：(.+)$/.exec(part)
        if (field) line(field[1],field[2])
        else line('命中依据',part)
      }
    }
  }

  function renderDetail(detail, row, { getItem, openHit, actions = [], preview = false }) {
    detail.replaceChildren()
    function sourceButton(hit) {
      const item=getItem(hit.id) ?? hit
      const selected=hit.historical_archive_only
        ? {...item,historical_archive_only:true,source_request:{archive_original:'true'}}
        : !preview && hit.revision_id
        ? {...item,title:hit.title ?? item.title,history_revision_id:hit.revision_id,revision_number:hit.revision_number}
        : getItem(hit.id)
      const name = button(hit.title || item.title || hit.path || hit.id || '未知条目', () => openHit(selected,name))
      name.disabled = !hit.id
      if (hit.id) name.title = hit.id
      return name
    }
    const compact=row.replay?.compact
    const returned=row.replay?.returned
    const trace=row.evidence?.trace
    const method=row.signals?.method
    const citations=compact ? returned?.citations : row.evidence?.citations?.length
    const processingInfo=processing(row,preview)
    const summaryLine=text('p','','flow-result')
    summaryLine.append(badge(processingInfo.label,processingInfo.ai),text('span',[
      hitSummary(row),method==='wiki' && 'Wiki 参与',Number.isInteger(citations) && '最终引用 '+citations+' 条',
      processingInfo.count,Number.isFinite(trace?.elapsed_ms) && '核验耗时 '+duration(trace.elapsed_ms)
    ].filter(Boolean).join(' · ')))
    detail.append(text('h3',row.query),text('p',[clock(row.at),preview?'首页试跑':clients[row.client],
      scopeLabel(row.scope)].filter(Boolean).join(' · '),'muted'),summaryLine)
    if (actions.length) {
      const toolbar=text('div','','history-actions')
      toolbar.append(...actions)
      detail.append(toolbar)
    }
    function stage(title,hint='',open=false,kind='本地规则') {
      const block=text('details','','history-stage')
      block.open=open
      const summary=text('summary',title)
      if (kind) summary.append(badge(kind,kind==='AI + 本地'))
      if (hint) summary.append(text('span',hint,'muted'))
      block.append(summary)
      detail.append(block)
      return block
    }
    const conditions=stage('01 检索条件与问题理解','',false,row.analysis || row.recall?'本地规则':null)
    if (row.applicable_profiles?.length || NebulaApplicableProfiles.choicesFrom(row).length) {
      conditions.append(button('查看项目适用画像',()=>NebulaApplicableProfiles.open(row,{historical:!preview})))
    }
    if (row.query_truncated) conditions.append(text('p','这条检索词已截断。','muted'))
    const options = row.options ?? {}
    const flags = [
      options.mode && (modes[options.mode] ?? options.mode),
      options.top_k && '上限 ' + options.top_k + ' 条',
      options.version && '适用版本 ' + options.version,
      options.as_of && '业务时点 ' + options.as_of,
      options.known_at && '截至已知 ' + clock(options.known_at),
      options.recent && '优先最近收录',
      options.include_personal && '包含个人方法',
      options.compare_directories && '对比业务目录',
      options.budget_chars && '字符预算 ' + options.budget_chars
    ].filter(Boolean)
    if (flags.length) conditions.append(text('h4','实际检索条件'), text('p', flags.join(' · '), 'muted'))
    if (row.analysis) {
      const kind = { definition:'业务口径', method:'方法或说明', source:'原件或证据' }[row.analysis.intent]
      const signals = [row.analysis.task??kind,row.analysis.original_query?'原问「'+row.analysis.original_query+'」 · 沿用 '+row.analysis.subject:'', ...(row.analysis.aliases ?? []).map(item => item.from + ' → ' + item.to),
        ...(row.analysis.rewrites ?? [])].filter(Boolean)
      if (signals.length) conditions.append(text('h4','检索识别'), text('p', signals.join(' · '), 'muted'))
    }
    if (!flags.length && !row.analysis) conditions.append(text('p','未记录更多检索条件。','muted'))
    const counts=row.recall ? Object.entries(arms).map(([arm,label])=>label+' '+(row.recall[arm]?.length ?? 0)).join(' · ') : '未记录分路明细'
    const recall=stage('02 四路召回明细',counts,false,row.recall?'本地规则':null)
    if (!row.recall) recall.append(text('p','此检索入口未返回分路明细。','muted'))
    else {
      const hits = new Map(row.hits.filter(hit=>hit.id).map(hit=>[hit.id,hit]))
      for (const [arm, label] of Object.entries(arms)) {
        const block = document.createElement('section')
        block.className='history-arm arm-'+arm
        const signal = row.recall[arm] ?? []
        const heading=text('strong',label)
        heading.append(text('span',signal.length+' 条'))
        block.append(heading)
        for (const entry of signal) {
          const hit=hits.get(entry.id)
          const source=entry.revision_id || !hit ? entry : hit
          const card=text('div','','arm-hit')
          card.append(sourceButton(source))
          appendReasons(card,entry.reason)
          block.append(card)
        }
        recall.append(block)
      }
    }
    const count=row.replay?.candidate_count
    const ranking=stage('03 合并与排序',[
      Number.isInteger(count)?'截断前 '+count+' 条候选':'截断前数量未记录',
      (row.recall?'四路合并后保留 ':'保留 ')+(row.total ?? row.hits.length)+' 条'
    ].join(' · '),false,row.recall || Number.isInteger(count)?'本地规则':null)
    const retry=row.analysis?.weak_retry ?? row.recall_run?.lexical?.retry
    if(retry) ranking.append(text('p',['补查词 '+(retry.queries ?? [retry.query]).filter(Boolean).join('、'),
      Number.isInteger(retry.returned) && '命中 '+retry.returned+' 条',
      Number.isInteger(retry.added) && '新增 '+retry.added+' 条'].filter(Boolean).join(' · '),'muted'))
    if (row.total>row.hits.length) ranking.append(text('p','仅保存前 '+row.hits.length+' 条快照','muted'))
    for (const [i,hit] of row.hits.entries()) {
      const score=hit.scoring?.final ?? hit.score
      const paths=Object.entries(arms).filter(([arm])=>hit.id && row.recall?.[arm]?.some(entry=>entry.id===hit.id))
      const rank=text('details','','history-rank')
      const heading=text('summary',(i+1)+'. '+(hit.title || hit.path || hit.id || '未知条目'))
      for (const [arm,label] of paths) heading.append(text('span',label,'arm-'+arm))
      if (Number.isFinite(score)) heading.append(text('span','排序分 '+score.toFixed(4),'muted'))
      rank.append(heading)
      if (hit.id || hit.path) rank.append(text('code',hit.id ?? hit.path,'history-key'))
      const labels={base:'基础分',usage:'使用',time:'时间',manual:'手动',adjustment:'调整',final:'最终分'}
      for (const values of [hit.scoring,hit.ranking]) {
        const facts=Object.entries(values ?? {}).filter(([,value])=>Number.isFinite(value))
          .map(([key,value])=>(labels[key] ?? key)+' '+value.toFixed(4))
        if (facts.length) rank.append(text('p',facts.join(' · '),'muted'))
      }
      rank.append(text('p',hit.reason || '未记录更多排序依据。','muted'))
      ranking.append(rank)
    }
    if (row.verification) detail.append(verificationNote(row.verification))
    if (row.wiki_shadow) {
      const reasons={operation:'操作类请求',strong:'已有可靠匹配',disabled:'未开启评估',protected:'精确查询或范围受限',
        unknown_quality:'未提供匹配等级',no_directory:'无可用目录',low_overlap:'匹配不足',duplicate:'首选已命中',
        too_short:'关键词不足',weak:'弱命中且有新来源',zero:'零命中且有新来源',unavailable:'评估不可用'}
      detail.append(text('p','Wiki 兜底评估 · '+(reasons[row.wiki_shadow.reason] ?? '未判定')+' · 未调用模型','muted'))
    }
    if (row.navigation?.length) {
      const navigation=stage('Wiki 目录与来源','已返回',false,'本地')
      if(row.navigation_stats?.navigation_truncated)
        navigation.append(text('p','仅显示最近 50 条导航明细。','muted'))
      const names={index:'目录主题',reuse:'复用已校验目录',tree:'关系树主题',topic:'展开主题返回来源',source:'读取正文'}
      for (const event of row.navigation) navigation.append(text('p',
        new Date(event.at).toLocaleTimeString()+' · '+names[event.action]+(event.action==='reuse'?'':' '+event.count+' 条'),'muted'))
    }
    let check
    if (row.evidence) {
      check=stage(method==='sql'?'04 SQL 原件核验':method==='verify'?'04 证据核验':'04 Wiki 辅助核验',
        evidenceStates[row.evidence.status],true,processingInfo.ai?'AI + 本地':trace?.model_calls===0?'本地':null)
      renderDecision(check,row)
    } else {
      const reason=preview?'首页试跑未核验':renderDecision(null,row)
      detail.append(text('p','04 Wiki 辅助核验 · '+reason,'muted history-skipped'))
    }
    const finalTitle=text('h4','05 最终返回结果','history-final')
    const usesModel=processingInfo.ai && (compact ? returned?.answer || returned?.citations : row.evidence?.answer || citations)
    if ((!compact || returned) && (usesModel || !row.evidence || trace?.model_calls===0 || processingInfo.ai))
      finalTitle.append(badge(usesModel?'AI + 本地':'本地整理',usesModel))
    detail.append(finalTitle)
    if (compact) detail.append(text('p',returned ? hitSummary(row)+(returned.truncated?' · 精简响应已裁剪':' · 精简响应未裁剪') :
      '未记录精简响应，召回候选仅在合并与排序中展示。','muted'))
    const ordered = document.createElement('ol')
    const snapshot=compact ? (returned?.hits ?? []).map(item=>row.hits.find(hit=>item.id ? hit.id===item.id : hit.path===item.path) ?? item) : row.hits
    for (const hit of snapshot) {
      const li = document.createElement('li')
      const item = getItem(hit.id) ?? hit
      const category = item.level === 'ordinary' && row.scope?.workspace === '个人画像'
        ? 'profile' : NebulaGalaxy.memoryCategory(item)
      const name=sourceButton(hit)
      const metadata = [NebulaGalaxy.categoryLabels[category] ?? (hit.level === 'hindsight' ? 'Hindsight' : ''),
        !preview && nebulaRevisionLabel(hit.revision_number)].filter(Boolean).join(' · ')
      li.append(name,text('span',metadata,'muted'))
      const facts=[hit.versions?.length && '适用版本 '+hit.versions.join('、'),
        hit.validity?.from && '生效 '+hit.validity.from+' 至 '+(hit.validity.to || '持续有效')].filter(Boolean)
      if(facts.length) li.append(text('p',facts.join(' · '),'muted'))
      ordered.append(li)
    }
    const reports=row.input_reports??[]
    if (row.usage_trace) {
      const u=row.usage_trace
      const count=(n,unit='条')=>n==null?'未回报':n+' '+unit
      const flow=text('section','','usage-flow')
      const line=(label,parts)=>{
        const p=text('p','')
        const values=text('span','','muted')
        for(const part of parts.filter(Boolean))values.append(text('span',part))
        p.append(text('strong',label),values)
        flow.append(p)
      }
      line('已召回',['返回记忆 '+count(u.returned),row.evidence && 'Wiki 引用 '+count(u.returned_citations)])
      const reads=u.source_reads==null?'客户端读取未回报':
        '客户端读取原文 '+(u.source_reads_lower_bound?'至少 ':'')+count(u.source_reads,'次')
      line('已阅读',[reads,u.source_reads_lower_bound && '旧记录的导航明细可能已截断，无法确认完整阅读次数',row.evidence &&
        (trace?.reused?'Wiki 复用核验结果':'Wiki 读取 '+count(u.wiki_reads,'次'))])
      line('已输入',[row.evidence && '核验模型收到原文 '+count(u.model_documents,'份'),
        reports.length?'客户端声明 '+reports.length+' 次调用':'客户端未回报',
        reports.length && '命中 '+count(u.client_input?.length),
        reports.length && row.evidence && 'Wiki 引用 '+count(u.client_citations?.length)])
      line('已采用',[u.task_match_count==null?'暂无可核对的任务采用回执':
        '与任务正式采用重合 '+count(u.task_match_count)+'（按记忆去重）',
        Number.isInteger(row.task_adopted_count) && '整个任务采用 '+count(row.task_adopted_count)])
      detail.append(flow)
    }
    if(reports.length){
      const log=text('details','')
      log.append(text('summary','查看输入回执'))
      for(const report of reports){
        const items=[...report.positions.map(i=>'命中第 '+i+' 条'),
          ...(report.citation_positions??[]).map(i=>'Wiki 引用第 '+i+' 条')]
        log.append(text('p',report.call_id+' · '+(items.join('、')||'未使用返回条目')))
      }
      detail.append(log)
    }
    if (snapshot.length) detail.append(ordered)
    else if (!compact || returned) detail.append(text('p','未返回记忆。','muted'))
    if (!compact && row.total>snapshot.length) detail.append(text('p','仅保留前 '+snapshot.length+' 条快照','muted'))
    if (row.evidence) {
      const evidence = document.createElement('section')
      const result=compact ? {...row.evidence,claims:undefined,status:returned?.status,reason:returned?.reason,
        answer:returned?.answer ? row.evidence.answer : '',gap:returned?.gap ? row.evidence.gap : '',
        candidates:row.evidence.candidates?.slice(0,returned?.candidate_files ?? 0),
        citations:(returned?.citation_positions ?? []).map(position=>row.evidence.citations?.[position-1]).filter(Boolean)} : row.evidence
      renderEvidence(evidence,result,(citation,node)=>
        openHit({...getItem(citation.id),id:citation.id,title:citation.title ?? citation.path,
          ...(citation.source_request ? {source_request:citation.source_request} : {}),
          ...(!preview ? {history_revision_id:citation.revision_id,revision_number:citation.revision_number} : {})
        },node),{historical:!preview,traceTarget:check})
      if (!compact || returned?.status) detail.append(evidence)
    }
    if (row.unavailable?.length) detail.append(text('p','当时不可读取：' + row.unavailable.join('、'),'warning'))
    if (row.conflicts?.length) {
      detail.append(text('h4','口径冲突'))
      for (const conflict of row.conflicts) {
        detail.append(text('strong', conflict.concept_key))
        for (const variant of conflict.variants) {
          detail.append(text('p', [variant.title ?? variant.path, variant.scope,
            variant.versions?.join('、')].filter(Boolean).join(' · '), 'muted'))
        }
      }
    }

  }

  const verificationLabels={conflict:'口径冲突',requested:'要求核对原文',insufficient:'证据不足',
    cross_source:'跨来源核对',version:'版本差异',decision:'关键决策',missing_subject:'主题不明确',
    historical:'时间或版本受限',identifier:'精确标识',strong:'强命中',unknown:'未记录匹配强度',
    weak:'弱命中',empty:'未命中',operation:'操作指令',checked:'已有核验记录'}
  function verificationNote(info) {
    const actions={verify:'建议独立核验',browse_wiki:'先浏览 Wiki',read_sources:'查看原文',
      clarify:'请补充主题',use_results:'优先使用现有结果'}
    const labels={none:'无需核验',recommended:'建议核验',required:'必须核验',disputed:'待治理冲突'}
    const reason={cross_source:'需要综合多份来源',checking:'差异已进入关系巡检',unavailable:'治理状态暂不可用'}[info.reason] ?? verificationLabels[info.reason]
    const note=text('p',[labels[info.level] ?? '本地建议',info.message ?? reason,actions[info.next_action],
      info.adoption_allowed===false && !info.message && '暂不可直接采用'].filter(Boolean).join(' · '),'muted')
    if(info.requirement_id && !info.receipt_id){
      const manual=text('button','人工核验')
      manual.type='button'
      const form=text('span','')
      manual.onclick=async()=>{
        if(form.childNodes.length){form.replaceChildren();return}
        const args={requirement_id:info.requirement_id}
        try{
          const result=await fetch(nebulaMemoryRequest('manual-targets',args),{cache:'no-store'})
          const {items}=await result.json()
          if(!items?.length){form.textContent='当前没有可核对的已发布来源。';return}
          const select=text('select','')
          select.setAttribute('aria-label','核验来源')
          for(const item of items) select.add(new Option(item.title,item.id))
          const quote=text('textarea',''),claim=text('textarea',''),submit=text('button','确认原文支持该结论')
          submit.type='button'
          quote.placeholder='粘贴选中记忆中的连续原文'
          claim.placeholder='填写实际核验的结论'
          const feedback=text('span','')
          submit.onclick=async()=>{
            submit.disabled=true
            try{
              const target=items[select.selectedIndex]
              const r=await fetch(nebulaMemoryRequest('manual-proof',args,true),{method:'POST',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({memory_id:target.id,
                  revision:target.revision,quote:quote.value,claim:claim.value})})
              const saved=await r.json()
              if(!r.ok) throw Error(saved.error)
              note.replaceWith(verificationNote({...info,...saved,status:'verified',adoption_allowed:true,reason:'checked',next_action:'read_sources'}))
            }catch(e){feedback.textContent=e.message}
            finally{submit.disabled=false}
          }
          form.append(select,quote,claim,submit,feedback)
        }catch{form.textContent='无法读取核验来源。'}
      }
      note.append(' ',manual,form)
    }
    if(info.receipt_id){
      const inspect=text('button','查看核验回执')
      inspect.type='button'
      const body=text('span','')
      inspect.onclick=async()=>{
        if(body.textContent){body.replaceChildren();return}
        inspect.disabled=true
        try{
          const response=await fetch(nebulaMemoryRequest('verification-receipt',{...info.scope,receipt_id:info.receipt_id}),{cache:'no-store'})
          if(!response.ok) throw Error()
          const proof=await response.json()
          const status={verified:'核验通过',disputed:'存在争议',stale:'回执已失效'}[proof.status]
          const method={wiki_ai:'Wiki AI',sql_rule:'SQL 原件',manual:'管理员核验'}[proof.method]
          body.style.whiteSpace='pre-wrap'
          body.style.overflowWrap='anywhere'
          body.textContent=['',status+' · '+method+' · '+new Date(proof.at).toLocaleString(),proof.claim,
            ...proof.citations.map(c=>'「'+c.quote+'」 '+(c.source_file?.name??c.ref??'')),proof.receipt_id].join('\n')
        }catch{body.textContent='无法读取回执，请核对当前权限。'}
        finally{inspect.disabled=false}
      }
      note.append(' ',inspect,body)
    }
    for (const item of info.governance?.reviews ?? []) {
      const link=text('a',item.status==='confirmed'?' 查看已确认差异':' 查看待审核差异')
      link.href='/memory-reviews?'+new URLSearchParams({candidate:item.review_id})
      note.append(link)
    }
    return note
  }
  globalThis.NebulaSearchHistory = Object.freeze({ renderDetail, renderEvidence, verificationNote })

  const dialog = byId('history-dialog')
  if (!dialog) return
  const opener = byId('open-search-history')
  const filters = byId('history-filters')
  const list = byId('history-rows')
  const listScroll = byId('history-list-scroll')
  const detail = byId('history-detail')
  const backToList = byId('history-back-list')
  const backToHistory = byId('detail-back-history')
  const menu = byId('history-menu')
  const status = byId('history-status')
  const previous = byId('history-previous')
  const next = byId('history-next')
  const clear = byId('history-clear')
  const narrow = matchMedia('(max-width:860px)')
  let page = 1, request = 0, detailRequest = 0
  let selectedRow, listPosition = 0, historyHit, detailPosition = 0

  async function ask(operation, values, mutation = false) {
    const response = await fetch(nebulaMemoryRequest(operation, values, mutation), mutation
      ? { method:nebulaMemoryMethod(operation,true), headers:{'content-type':'application/json'}, body:JSON.stringify(values) } : { cache:'no-store' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '检索历史暂不可读')
    return data
  }

  function dateBoundary(value, end) {
    if (!value) return undefined
    const date = new Date(value + 'T00:00:00')
    if (end) date.setDate(date.getDate() + 1)
    return date.toISOString()
  }

  function fillOptions(select, choices, label, selected) {
    select.replaceChildren(new Option(label, ''), ...choices.map(({ id, name }) => new Option(name, id)))
    select.value = choices.some(item => item.id === selected) ? selected : ''
  }

  async function load(openId) {
    const run = ++request
    ++detailRequest
    selectedRow = undefined
    dialog.dataset.view = 'list'
    listPosition = 0
    listScroll.scrollTop = 0
    previous.disabled = next.disabled = true
    byId('history-page').textContent = ''
    detail.replaceChildren(text('p', '选择一条检索记录查看详情。', 'muted'))
    list.replaceChildren(text('p', '正在读取检索历史…', 'muted'))
    const values = Object.fromEntries(new FormData(filters))
    const { start, end, ...query } = values
    try {
      const args = { ...query, page }
      const from = dateBoundary(start, false), to = dateBoundary(end, true)
      if (from) args.from = from
      if (to) args.to = to
      const result = await ask('search-history', args)
      if (run !== request) return
      fillOptions(filters.elements.workspace_id, result.workspaces, '所有空间', values.workspace_id)
      fillOptions(filters.elements.project_id, result.projects, '所有项目', values.project_id)
      const advancedCount = ['start', 'end', 'client', 'workspace_id', 'project_id','method','verdict','zero','retry']
        .filter(name => values[name]).length
      byId('history-filter-count').textContent = advancedCount ? '（' + advancedCount + '）' : ''
      previous.disabled = page === 1
      next.disabled = page * result.pageSize >= result.total
      byId('history-page').textContent = '第 ' + page + ' 页 · ' + result.total + ' 条'
      list.replaceChildren(...result.items.map(row => {
        const open = button('', () => loadDetail(row.id, open))
        open.className = 'history-row'
        open.dataset.historyId = row.id
        open.append(text('strong', row.query), text('span',
          [clock(row.at), clients[row.client], scopeLabel(row.scope), hitSummary(row)].join(' · '), 'muted'),historyTags(row))
        return open
      }))
      if (openId) {
        const rowButton = [...list.children].find(node => node.dataset.historyId === openId)
        await loadDetail(openId, rowButton)
      }
      if (!result.items.length) {
        list.append(text('p','没有符合条件的检索历史。','muted'))
        if (!openId) detail.replaceChildren()
      }
    } catch (error) {
      if (run === request) list.replaceChildren(text('p', error.message, 'warning'))
    }
  }

  function details(row) {
    const run = button('再次检索', async () => {
      run.disabled = true
      status.textContent = '正在按原条件再次检索…'
      try {
        await ask('search-history-rerun', { id:row.id }, true)
        filters.reset()
        page = 1
        await load()
        status.textContent = '检索已执行，可在列表顶部查看本次结果。'
      } catch (error) { status.textContent = error.message }
      finally { run.disabled = Boolean(row.query_truncated) }
    })
    run.disabled = Boolean(row.query_truncated)
    const remove = button('删除这条历史', async () => {
      remove.disabled = true
      try {
        await ask('search-history-remove', { id:row.id }, true)
        page = 1
        await load()
        status.textContent = '已删除这条检索历史。'
      } catch (error) { status.textContent = error.message; remove.disabled = false }
    })
    renderDetail(detail, row, {
      actions:[run,remove,...(!row.evidence?.trace?.conditions && !row.replay?.compact &&
        row.evidence?.claims?.some(c=>c.status==='missing'&&c.required)?
        [button('标记待补证',async()=>{
          try{
            const result=await ask('search-history-gap',{id:row.id},true)
            status.textContent=result.marked?'已标记待补证，按 Wiki 巡检设置处理。':'没有可定位的当前版本缺口。'
          }catch(error){status.textContent=error.message}
        })]:[])], getItem:id => byKey.get(id),
      openHit(item, node) {
        if (!item) {
          status.textContent = '这条记忆当前不在可打开的目录中，当时返回的标题仍可查看。'
          return
        }
        historyHit = node
        detailPosition = detail.scrollTop
        if (!narrow.matches) listPosition = listScroll.scrollTop
        backToHistory.hidden = false
        dialog.close()
        openItem(item)
      }
    })
  }

  async function loadDetail(id, rowButton) {
    const run = ++detailRequest
    listPosition = listScroll.scrollTop
    selectedRow?.removeAttribute('aria-current')
    selectedRow = rowButton
    selectedRow?.setAttribute('aria-current', 'true')
    dialog.dataset.view = 'detail'
    detail.replaceChildren(text('p','正在读取记录…','muted'))
    detail.scrollTop = 0
    status.textContent = ''
    if (narrow.matches) detail.focus({ preventScroll:true })
    try {
      const row = await ask('search-history-entry', { id })
      if (run === detailRequest) details(row)
    } catch (error) {
      if (run === detailRequest) detail.replaceChildren(text('p', error.message, 'warning'))
    }
  }

  backToList.addEventListener('click', () => {
    dialog.dataset.view = 'list'
    listScroll.scrollTop = listPosition
    selectedRow?.focus({ preventScroll:true })
  })
  backToHistory.addEventListener('click', () => {
    if (!canLeaveMemory()) return
    byId('detail').close()
    opener.focus({ preventScroll:true })
    dialog.showModal()
    if (!narrow.matches || dialog.dataset.view === 'list') listScroll.scrollTop = listPosition
    detail.scrollTop = detailPosition
    historyHit?.focus({ preventScroll:true })
  })
  byId('detail').addEventListener('close', () => {
    if (byId('detail').open) return
    backToHistory.hidden = true
    historyHit = undefined
  })
  dialog.addEventListener('close', () => { menu.open = false })
  opener.addEventListener('click', () => {
    if (!dialog.open) dialog.showModal()
    status.textContent = ''
    load()
  })
  filters.addEventListener('submit', event => {
    event.preventDefault()
    page = 1
    status.textContent = ''
    load()
  })
  const fromHomepage = new URLSearchParams(location.search).get('history')
  if (fromHomepage) {
    dialog.showModal()
    load(fromHomepage === '1' ? undefined : fromHomepage)
  }
  previous.addEventListener('click', () => { page--; load() })
  next.addEventListener('click', () => { page++; load() })
  clear.addEventListener('click', async () => {
    if (!confirm('清空所有检索历史？')) return
    menu.open = false
    menu.querySelector('summary').focus()
    clear.disabled = true
    try {
      const { removed } = await ask('search-history-clear', { confirm:true }, true)
      page = 1
      await load()
      status.textContent = '已清空 ' + removed + ' 条检索历史。'
    } catch (error) { status.textContent = error.message }
    finally { clear.disabled = false }
  })
})()
