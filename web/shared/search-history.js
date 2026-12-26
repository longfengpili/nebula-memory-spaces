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
      text('span','引用 '+signals.citations+' 条'))
    return tags
  }
  const hitSummary = row => row.status === 'partial' ? '返回 ' + row.total + ' 条 · 部分来源不可读取'
    : row.status === 'miss' ? '无命中' : '返回 ' + row.total + ' 条'
  const button = (name, click) => {
    const node = text('button', name)
    node.type = 'button'
    node.addEventListener('click', click)
    return node
  }
  function renderEvidenceTrace(trace,sourceLink) {
    if (!trace) return null
    const details=document.createElement('details')
    details.append(text('summary','证据检索过程'))
    const usage=[Number.isFinite(trace.elapsed_ms) ? '证据处理 '+trace.elapsed_ms+' 毫秒' : '',
      Number.isInteger(trace.model_calls) ? '模型尝试 '+trace.model_calls+' 次' : ''].filter(Boolean)
    if (usage.length) details.append(text('p',usage.join(' · '),'muted'))
    const ordered = (title, rows, item) => {
      if (!rows?.length) return
      const list=document.createElement('ol')
      rows.forEach((row,index)=>{
        const entry=document.createElement('li')
        entry.append(item(row,index))
        list.append(entry)
      })
      details.append(text('strong',title),list)
    }
    ordered('检索内容',trace.queries,(query,index)=>text('span',(index ? '关键词补查 · ' : '原问 · ')+query))
    const steps={topic:'主题',subtopic:'子主题',source:'原文',fallback:'同范围候选'}
    const ranges={project:'项目',workspace:'空间',personal:'个人'}
    ordered('Wiki 选页',trace.directory,row=>text('span',
      [ranges[row.range],steps[row.step],row.selection ?? '未选中'].filter(Boolean).join(' · ')))
    ordered('实际读取的原文',trace.reads,row=>sourceLink(row))
    ordered('证据判断',trace.decisions,row=>text('span',[
      row.revised ? '已用原文修订' : '',row.enough ? row.verification==='archived_sql' ? 'SQL 原件已核验' : '复核通过' :
        row.verification==='rejected' ? '复核未通过' : '证据不足',
      row.gap
    ].filter(Boolean).join(' · ')))
    return details
  }
  function renderEvidence(target,evidence,openCitation,{historical=false}={}) {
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
      model_budget:'模型调用额度已用完',source_changed:'原文已变化，请重新搜索',
      directory_unavailable:'当前范围暂无可用的 Wiki 条目'}
    const status = [evidenceStates[evidence.status] ?? '未完成',failures[evidence.reason]].filter(Boolean).join(' · ')
    target.replaceChildren(text('p',status,'muted'))
    if (evidence.answer) target.append(text('p',evidence.answer,'wiki-answer'))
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
    const processTrace=renderEvidenceTrace(evidence.trace,sourceLink)
    const citations = evidence.citations ?? []
    const hasCitations = citations.length > 0
    const sources = hasCitations ? citations : (evidence.trace?.reads ?? []).filter(source => source.id)
    if (!sources.length) {
      if (processTrace) target.append(processTrace)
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
    if (processTrace) target.append(processTrace)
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
    detail.append(text('h4','核验方式'),text('p',note.join(' · '),'muted'))
    if(!row.wiki_sources) return
    const sources=row.wiki_sources
    const count=state=>sources.filter(item=>item.state===state).length
    detail.append(text('p',['Wiki 定位 '+sources.length+' 份原文','与召回重合 '+count('overlap')+' 份',
      '新增 '+count('added')+' 份','新增且引用 '+sources.filter(item=>item.state==='added' && item.cited).length+' 份',
      count('unknown') && '无法比对 '+count('unknown')+' 份'].filter(Boolean).join(' · ')))
    for(const item of sources) detail.append(text('p',[
      {overlap:'已命中',added:'新增来源',unknown:'无法比对'}[item.state],
      item.cited?'已引用':'未引用',item.title].join(' · '),'muted'))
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

  function renderDetail(detail, row, { getItem, openHit, actions = [], expandRecall = false, preview = false }) {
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
    const header = text('h3', row.query)
    const toolbar = document.createElement('div')
    toolbar.className = 'history-actions'
    toolbar.append(...actions)
    if (row.applicable_profiles?.length || NebulaApplicableProfiles.choicesFrom(row).length) {
      toolbar.append(button('查看项目适用画像',()=>NebulaApplicableProfiles.open(row,{historical:!preview})))
    }
    detail.append(header, text('p',[clock(row.at), preview ? '首页试跑' : clients[row.client],
      scopeLabel(row.scope), hitSummary(row)].filter(Boolean).join(' · '), 'muted'))
    if (toolbar.childElementCount) detail.append(toolbar)
    if (row.query_truncated) detail.append(text('p','这条检索词已截断。','muted'))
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
    if (flags.length) detail.append(text('h4','实际检索条件'), text('p', flags.join(' · '), 'muted'))
    if (row.analysis) {
      const kind = { definition:'业务口径', method:'方法或说明', source:'原件或证据' }[row.analysis.intent]
      const signals = [row.analysis.task??kind,row.analysis.original_query?'原问「'+row.analysis.original_query+'」 · 沿用 '+row.analysis.subject:'', ...(row.analysis.aliases ?? []).map(item => item.from + ' → ' + item.to),
        ...(row.analysis.rewrites ?? [])].filter(Boolean)
      if (signals.length) detail.append(text('h4','检索识别'), text('p', signals.join(' · '), 'muted'))
    }
    const recall = document.createElement('details')
    recall.open = expandRecall
    recall.append(text('summary','四路召回明细'))
    const retry=row.analysis?.weak_retry ?? row.recall_run?.lexical?.retry
    if(retry) recall.append(text('p',['补查词 '+(retry.queries ?? [retry.query]).filter(Boolean).join('、'),
      Number.isInteger(retry.returned) && '命中 '+retry.returned+' 条',
      Number.isInteger(retry.added) && '新增 '+retry.added+' 条'].filter(Boolean).join(' · '),'muted'))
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
    detail.append(recall)
    if (!preview) renderDecision(detail,row)
    detail.append(text('h4','当时返回的记忆'))
    const compact=row.replay?.compact
    const returned=row.replay?.returned
    if (compact) {
      const message=returned ? [
        '精简返回 '+returned.hits.length+' 条',returned.truncated?'已裁剪':'未裁剪',
        returned.status && evidenceStates[returned.status],returned.status && '返回引用 '+returned.citations+' 条',
        returned.citation_positions?.length && '对应下方引文序号 '+returned.citation_positions.join('、'),
        returned.status && (returned.answer?'含核验结论':'未返回结论')
      ].filter(Boolean).join(' · ') : '未记录精简响应，以下仅为召回候选'
      detail.append(text('p',message,'muted'))
    }
    if(row.total>row.hits.length) detail.append(text('p','仅保留前 '+row.hits.length+' 条快照','muted'))
    const ordered = document.createElement('ol')
    const snapshot=returned ? returned.hits.map(item=>row.hits.find(hit=>item.id ? hit.id===item.id : hit.path===item.path) ?? item) : row.hits
    for (const hit of snapshot) {
      const li = document.createElement('li')
      const item = getItem(hit.id) ?? hit
      const category = item.level === 'ordinary' && row.scope?.workspace === '个人画像'
        ? 'profile' : NebulaGalaxy.memoryCategory(item)
      const name=sourceButton(hit)
      const metadata = [NebulaGalaxy.categoryLabels[category] ?? (hit.level === 'hindsight' ? 'Hindsight' : ''),
        !preview && nebulaRevisionLabel(hit.revision_number)].filter(Boolean).join(' · ')
      li.append(name,text('span',metadata,'muted'))
      if (hit.id || hit.path) li.append(text('code', hit.id ?? hit.path, 'history-key'))
      const score=hit.scoring?.final ?? hit.score
      const facts=[Number.isFinite(score) && '排序分 '+score.toFixed(4),
        hit.versions?.length && '适用版本 '+hit.versions.join('、'),
        hit.validity?.from && '生效 '+hit.validity.from+' 至 '+(hit.validity.to || '持续有效')].filter(Boolean)
      if(facts.length) li.append(text('p',facts.join(' · '),'muted'))
      if(hit.ranking)li.append(text('p',Object.entries(hit.ranking).filter(([,v])=>v).map(([k,v])=>k+' '+v.toFixed(3)).join(' · '),'muted'))
      if (hit.reason) li.append(text('p',hit.reason,'muted'))
      ordered.append(li)
    }
    detail.append(ordered.childElementCount ? ordered : text('p','无命中。','muted'))
    if (row.evidence) {
      detail.append(text('h4',row.signals?.method==='sql'?'SQL 原件核验':row.signals?.method==='wiki'?'Wiki 核验':'AI 证据'))

      if (returned?.truncated) detail.append(text('p','以下为完整核验记录，精简响应以当时返回为准。','muted'))
      if(row.signals?.method==='wiki') detail.append(text('p','通过 Wiki 定位的引用 '+row.signals.wiki_citations+' 条','muted'))
      const evidence = document.createElement('section')
      renderEvidence(evidence,row.evidence,(citation,node)=>
        openHit({...getItem(citation.id),id:citation.id,title:citation.title ?? citation.path,
          ...(citation.source_request ? {source_request:citation.source_request} : {}),
          ...(!preview ? {history_revision_id:citation.revision_id,revision_number:citation.revision_number} : {})
        },node),{historical:!preview})
      detail.append(evidence)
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

  globalThis.NebulaSearchHistory = Object.freeze({ renderDetail, renderEvidence })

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
        await loadDetail(openId, rowButton, true)
      }
      if (!result.items.length) {
        list.append(text('p','没有符合条件的检索历史。','muted'))
        if (!openId) detail.replaceChildren()
      }
    } catch (error) {
      if (run === request) list.replaceChildren(text('p', error.message, 'warning'))
    }
  }

  function details(row, expandRecall) {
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
      actions:[run,remove], expandRecall, getItem:id => byKey.get(id),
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

  async function loadDetail(id, rowButton, expandRecall = false) {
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
      if (run === detailRequest) details(row, expandRecall)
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
