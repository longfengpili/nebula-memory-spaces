document.addEventListener('DOMContentLoaded',()=>{
  const scope=()=>({workspace_id:document.getElementById('review-workspace').value,project_id:document.getElementById('review-project').value})
  document.getElementById('review-refresh').after(aiFeatureButton('relations','巡检设置',scope),aiFeatureButton('capture_comparison','入库比对设置',scope))
});
(() => {
  const byId=id=>document.getElementById(id)

  const layout=byId('review-memory-records'), back=layout.querySelector('.mobile-back')
  let listScroll=0,pageScroll=0,selectedRow
  byId('review-queue').addEventListener('click',event=>{
    const row=event.target.closest('button')
    if(!row || !event.isTrusted || !matchMedia('(max-width:650px)').matches) return
    listScroll=byId('review-queue').scrollTop
    pageScroll=scrollY
    selectedRow=row
    if(!history.state?.detailPane) history.pushState({...history.state,detailPane:true},'')
    layout.classList.add('detail-open')
    back.focus()
  })
  back.addEventListener('click',()=>history.back())
  addEventListener('popstate',()=>{
    layout.classList.toggle('detail-open',Boolean(history.state?.detailPane))
    if(history.state?.detailPane) back.focus()
    else {
      const target=selectedRow?.isConnected ? selectedRow : byId('review-queue').querySelector('[aria-current=true]')
      ;(target ?? byId('review-query')).focus({preventScroll:true})
      byId('review-queue').scrollTop=listScroll
      scrollTo(0,pageScroll)
    }
  })
  const workspace=byId('review-workspace'), project=byId('review-project'), state=byId('review-state'), kind=byId('review-kind')
  const queue=byId('review-queue'), detail=byId('review-detail'), status=byId('review-status')
  const dialog=byId('review-confirm'), decision=byId('review-decision')
  const initial=new URLSearchParams(location.search)
  const states={pending:'待处理',review_failed:'审核未通过',confirmed:'已收录',rejected:'未收录',superseded:'已替代'}
  const reviewDecisions={PASS:'审核通过',FAIL:'审核未通过',confirm:'确认收录',coexist:'并存入库',reject:'不收录'}
  const reviewChannels={web:'网页手动审核',api:'API 审核'}
  const kinds={personal:'个人候选',project:'项目候选',conflict:'口径冲突',company:'空间候选',profile:'画像推荐',promotion:'记忆升级',wiki:'Wiki 主题调整',description:'描述增强'}
  const maintenanceKinds=['wiki','description']
  const linkedKinds=['profile','promotion',...maintenanceKinds]
  const pageSize=50
  let page=0, queueErrors=[]
  const stamp=item=>item.conflict_resolved_at ?? item.review_decided_at ?? item.superseded_at ?? item.confirmed_at ?? item.created_at
  const date=value=>Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN') : ''
  let generation=0, workspaceRequest=0, items=[], selected, action

  function node(tag,text,css) {
    const element=document.createElement(tag)
    if (text!=null) element.textContent=text
    if (css) element.className=css
    return element
  }
  function button(label,run,css) {
    const element=node('button',label,css)
    element.type='button'
    element.addEventListener('click',run)
    return element
  }
  async function api(operation,args={},write=false) {
    const response=await fetch(nebulaMemoryRequest(operation,args,write),write?{
      method:nebulaMemoryMethod(operation,true),headers:{'Content-Type':'application/json'},body:JSON.stringify(args),cache:'no-store'
    }:{cache:'no-store'})
    const value=await response.json()
    if (!response.ok) throw Error(value.error ?? '星域暂不可用')
    return value
  }

  const relationNames={issues:'未解决问题',candidates:'待确认候选'}
  const relationGroup=byId('review-relation-group')
  const relationUpdates=typeof BroadcastChannel==='function' ? new BroadcastChannel('nebula-relation-maintenance') : null
  const relationGroups=Object.keys(relationNames)
  let relationItems={}, selectedRelation

  function relationScope() {
    const query={workspace_id:workspace.value||undefined,project_id:project.value||undefined}
    const label=workspace.value ? [workspace.selectedOptions[0]?.text,project.value && project.selectedOptions[0]?.text]
      .filter(Boolean).join(' / ') : '全局（含无归属）'
    return {query,label}
  }

  const queueState=()=>kind.value==='relations'?'pending':state.value
  let loadedState=null

  function visibleRelationGroups() {
    if(kind.value==='relations' && relationGroup.value==='definitions') return ['candidates']
    if(kind.value==='relations') return relationGroup.value ? [relationGroup.value] : relationGroups
    return kind.value==='' && state.value==='pending' ? relationGroups : []
  }

  function configureReviewView() {
    const onlyRelations=kind.value==='relations'
    byId('review-relation-group-label').hidden=!onlyRelations
    state.closest('label').hidden=onlyRelations
    workspace.options[0].text=onlyRelations ? '全局（含无归属）' : '全部空间'
  }

  function reflectReviewLocation() {
    const url=new URL(location.href)
    if(kind.value==='relations') {
      url.searchParams.set('kind','relations')
      for(const [name,selection] of [
        ['relation',relationGroup.value],['workspace',workspace.value],['project',project.value]
      ]) {
        if(selection) url.searchParams.set(name,selection)
        else url.searchParams.delete(name)
      }
    } else if(linkedKinds.includes(kind.value)) {
      url.searchParams.set('kind',kind.value)
      for(const [name,selection] of [['workspace',workspace.value],['project',project.value]]) {
        if(selection) url.searchParams.set(name,selection)
        else url.searchParams.delete(name)
      }
      url.searchParams.delete('relation')
    } else if(['relations',...linkedKinds].includes(url.searchParams.get('kind'))) {
      url.searchParams.delete('kind')
      url.searchParams.delete('relation')
    }
    if(url.href!==location.href) history.replaceState(history.state,'',url)
  }

  function relationRow(group,item) {
    const issue=group==='issues'
    const label=issue ? relationIssueNames[item.kind] || '巡检问题' : relationTypeNames[item.type] || item.type
    const caption=issue ? item.evidence : item.titles.map(title=>title||'无标题记忆').join(' / ')
    const row=node('li')
    const choice=button('',()=>selectRelation(group,item,true))
    choice.dataset.reviewKey=reviewKey(group,item)
    choice.setAttribute('aria-controls','review-detail')
    choice.title=[caption,label,relationNames[group]].filter(Boolean).join(' · ')
    choice.append(node('span',caption || label,'review-row-title'),node('small',item.finding==='conflict'?'待治理冲突':'关系巡检'))
    row.append(choice)
    return row
  }

  async function relationReviewChanged(notice) {
    relationUpdates?.postMessage('changed')
    await loadQueue(notice)
  }

  function refreshRelationsInQueue() {
    if(queueState()==='pending') void loadQueue()
  }

  relationUpdates?.addEventListener('message',refreshRelationsInQueue)
  addEventListener('pageshow',event=>{if(event.persisted) refreshRelationsInQueue()})

  function reportRelation(view,message,error=false) {
    view.status.textContent=message
    view.status.classList.toggle('error',error)
  }

  const relationTypeNames = { same:'同概念', difference:'差异', related:'相关', update:'更新', reference:'引用' }
  const relationAiTasks = { review_existing:'已有关系复核', discover_existing:'存量关系发现', match_new:'新增知识匹配' }
  const relationIssueNames = {
    'edge-dangling':'关系断链', 'edge-inaccessible':'端点不可访问', 'edge-duplicate':'重复关系',
    'original-missing':'原件缺失', 'original-hash':'原件校验不符', 'superseded-cycle':'替代链成环'
  }
  const isRelationCurrent=view=>selectedRelation===view

  function relationMemoryLink(id, title = '查看记忆') {
    const link = node('a', title || '无标题记忆', 'memory-entry')
    link.href = '/memories?' + new URLSearchParams({memory:id}) + '#search-form'
    link.target = '_blank'
    link.rel = 'noopener'
    return link
  }

  function showRelationIssue(view, issue) {
    view.body.append(node('p', issue.evidence),
      node('p', '首次发现 ' + date(issue.first_seen) +
        ' · 最近发现 ' + date(issue.last_seen), 'muted'),
      node('p', '问题编号 ' + issue.id, 'muted'))
    if (issue.references.length) {
      const links = node('div', '', 'actions')
      for (const target of issue.references) links.append(relationMemoryLink(target.id,target.title))
      view.body.append(links)
    }
    if (issue.unavailable_count) {
      view.body.append(node('p', '有 ' + issue.unavailable_count + ' 个引用当前无法定位。', 'muted'))
    }
    const actions=node('div',null,'actions')
    actions.append(button('复查当前范围',event=>rescanRelationScope(view,event.currentTarget),'primary'))
    view.body.append(actions)
  }

  async function loadRelationCandidate(view, item) {
    const query={review_id:item.review_id}
    reportRelation(view,'正在读取候选…')
    try {
      const candidate=await api('review-detail',query)
      if(isRelationCurrent(view)) renderRelationCandidate(view,query,candidate)
    } catch(error) {
      if(isRelationCurrent(view)) reportRelation(view,error.message,true)
    }
  }


  function renderResolution(view,query,candidate) {
    const ordered=[candidate.from,candidate.to].map(id=>candidate.endpoints.find(e=>e.id===id))
    const box=node('fieldset','','relation-review-controls')
    box.append(node('legend','口径冲突裁定'))
    const select=node('select')
    select.setAttribute('aria-label','处理方式')
    const choices={use_left:'以左侧为准',use_right:'以右侧为准',different_scope:'区分适用范围',
      replace_version:'新版本替代',edit:'手动修订',merge_definitions:'合并为一条',
      false_positive:'判定为误报',postpone:'暂缓处理',recheck:'复检已修订的口径'}
    for(const [key,label] of Object.entries(choices)) select.add(new Option(label,key))
    const area=node('div'),preview=node('div','','comparison')
    const basis=node('textarea')
    basis.placeholder='填写裁定依据，注明原件、版本或适用条件'
    basis.setAttribute('aria-label','裁定依据')
    basis.maxLength=600
    const apply=button('确认裁定',async()=>{
      if(!pending || box.disabled) return
      box.disabled=true
      try{
        const result=await api('review-decision',pending,true)
        await relationReviewChanged(result.resolution.closed?'已裁定并复检。':'已保存，复检通过前仍限制采用。')
      }catch(error){reportRelation(view,error.message,true)}
      finally{box.disabled=false}
    },'primary')
    let pending
    const invalidate=()=>{pending=null;apply.disabled=true;preview.replaceChildren()}
    const field=(label,value='',tag='textarea')=>{
      const control=node(tag)
      control.value=value
      control.setAttribute('aria-label',label)
      const wrap=node('label',label)
      wrap.append(control)
      area.append(wrap)
      return control
    }
    function render(){
      invalidate()
      area.replaceChildren()
      const mode=select.value
      const inputs=ordered.map((e,i)=>{
        const side=i?'右侧':'左侧'
        if(mode==='edit') return field(side+'正文',e.body)
        if(mode==='different_scope') return field(side+'适用范围',e.scope||'')
        if(mode==='replace_version'){
          const v=field(side+'版本',e.versions?.join('、')||'','input')
          v.readOnly=Boolean(e.versions?.length)
          return v
        }
      })
      const merged=mode==='merge_definitions' && field('合并后正文（保留左侧入口）',ordered[0].body)
      let older,start,end
      if(mode==='replace_version'){
        older=field('旧版本所在位置','','select')
        older.add(new Option('左侧','0'));older.add(new Option('右侧','1'))
        start=field('旧版生效日','','input');end=field('新版生效日','','input')
        start.type=end.type='date'
      }
      if(mode==='recheck') area.append(node('p','请对照两侧原文。确认裁定即表示已核实差异不再影响采用。'))
      area.append(button('预览变更',()=>{
        invalidate()
        if(!basis.value.trim()) return reportRelation(view,'请填写裁定依据。',true)
        const changes=inputs.map(c=>c?{[mode==='edit'?'body':mode==='different_scope'?'scope':'version']:c.value}:{})
        pending={...query,decision:mode,expected:candidate.resolution_pin,reason:basis.value.trim(),changes,
          ...(merged?{merged_body:merged.value}:{}),...(older?{old_index:Number(older.value),old_from:start.value,new_from:end.value}:{}),
          ...(mode==='recheck'?{confirmed:true}:{})}
        ordered.forEach((e,i)=>{
          const card=node('section')
          const body=mode==='use_left'?ordered[0].body:mode==='use_right'?ordered[1].body:merged?merged.value:changes[i].body??e.body
          card.append(node('h3',e.title),node('p',changes[i].scope??e.scope??''))
          if(older) card.append(node('p',changes[i].version+' · '+(i===Number(older.value)?start.value+' 至 '+end.value+' 前（历史）':end.value+' 起')))
          card.append(merged&&i?node('p','保留历史，合并至左侧'):markdown(body,'relation-queue-content'))
          preview.append(card)
        })
        reportRelation(view,'请核对下方预览后确认「'+choices[mode]+'」。')
        apply.disabled=false
      }))
    }
    box.addEventListener('input',invalidate)
    select.addEventListener('change',render)
    box.append(select,basis,area,preview,apply)
    view.body.append(box)
    render()
    reportRelation(view,candidate.resolution?.reason||'争议未解除前，不可直接采用。')
  }

  function renderRelationCandidate(view, query, candidate) {
    appendAudit(view.body,candidate.review_events)
    const type = relationTypeNames[candidate.type] || candidate.type
    const ai = candidate.ai
    const keep = ai?.action==='keep'
    const remove = ai?.action==='remove'
    const stillReviewable = candidate.permissions.decide && candidate.endpoints.length === 2
    const summary = node('div', '', 'relation-summary')
    view.body.append(summary)
    if (candidate.existing) {
      const existing = relationTypeNames[candidate.existing.type] || candidate.existing.type
      const suggestion = keep ? '建议保留' : remove ? '建议撤销' : '建议关系 ' + type
      summary.append(node('p', '已有关系 ' + existing + ' → ' + suggestion))
      if (candidate.existing.reason) {
        view.body.append(node('p', '已有关系依据 ' + candidate.existing.reason, 'muted'))
      }
    } else summary.append(node('p', '建议关系 ' + type))
    if (!ai || candidate.rule) view.body.append(node('p', candidate.evidence, 'muted'))
    if (ai) {
      const advice = node('section', null, 'relation-ai-advice')
      advice.append(node('h3', 'AI 建议 · ' + relationAiTasks[ai.task]), node('p', ai.reason))
      const findings={equivalent:'等价内容，可合并',scope:'适用范围不同，可并存',version:'版本差异，请核对生效时间',
        insufficient:'依据不足，请补充原文',conflict:'待治理冲突。确认仅登记差异，修正来源后才可采用。误报请驳回。'}
      if (findings[ai.finding]) advice.append(node('p',findings[ai.finding]))
      view.body.append(advice)
    }
    const comparison = node('div', '', 'comparison')
    for (const endpoint of (candidate.type === 'update' && ai?.finding!=='conflict' ? [...candidate.endpoints].sort((a,b)=>Number(b.id===candidate.from)-Number(a.id===candidate.from)) : candidate.endpoints)) {
      const card = node('section')
      if (candidate.cross_project && endpoint.project_name) {
        const direction = candidate.type==='reference' ? (endpoint.id===candidate.from ? '引用方 · ' : '被引用方 · ') : ''
        card.append(node('p',direction+endpoint.project_name,'muted'))
      }
      if (candidate.type === 'update') {
        card.append(node('p', endpoint.id === candidate.from ? '旧条目' : '新条目', 'muted'))
      }
      card.append(node('h3', endpoint.title || '无标题记忆'))
      if (Array.isArray(endpoint.versions) && endpoint.versions.length) {
        card.append(node('p', '版本 ' + endpoint.versions.join('、'), 'muted'))
      }
      if (endpoint.scope) {
        const scope = typeof endpoint.scope === 'string' ? endpoint.scope : JSON.stringify(endpoint.scope)
        card.append(node('p', '适用范围 ' + scope, 'muted'))
      }
      const content=endpoint.body ? markdown(endpoint.body,'relation-queue-content') : node('p','暂无正文','muted')
      card.append(content)
      if (ai) {
        const quote = ai.quotes[endpoint.id===candidate.from ? 'from' : 'to']
        const excerpt = node('blockquote',null,'relation-ai-quote')
        excerpt.append(node('p','AI 引用原文','muted'),node('p',quote))
        card.append(excerpt)
      }
      card.append(relationMemoryLink(endpoint.id))
      comparison.append(card)
    }
    if(candidate.endpoints.length===2 && candidate.endpoints[0].body!==candidate.endpoints[1].body) {
      markReviewMarkdownChanges(comparison)
    }
    view.body.append(comparison)
    if(ai?.finding==='conflict' && candidate.resolution_pin) {
      renderResolution(view,query,candidate)
      return
    }
    if(candidate.resolution?.closed){
      reportRelation(view,'已裁定 · '+candidate.resolution.reason)
      return
    }
    if (!stillReviewable) {
      reportRelation(view, candidate.status==='confirmed' ? '已确认差异，请核对并修正有关记忆。' : '候选状态或证据已变化，请刷新清单。')
      return
    }
    reportRelation(view, '')
    const form = document.createElement('form')
    const controls = node('fieldset', '', 'relation-review-controls')
    const reasonLabel = node('label', '处理依据（选填）')
    const reason = document.createElement('textarea')
    reason.maxLength = 1000
    reason.rows = 2
    reasonLabel.append(reason)
    reasonLabel.hidden = true
    reasonLabel.id = 'relation-decision-reason'
    const replace = document.createElement('input')
    replace.type = 'checkbox'
    if (candidate.existing && !keep) {
      const replacement = node('label', '', 'toggle')
      replacement.append(replace,node('span',remove ? '确认撤销已有关系' : '确认用建议关系替换已有关系'))
      controls.append(replacement)
    }
    const actions = node('div', '', 'actions')
    const decisions = { confirm:'通过', reject:'拒绝', defer:'暂缓' }
    for (const [value,label] of Object.entries(decisions)) {
      if (!candidate.allowed_actions.includes(value)) continue
      const button = node('button', label, value === 'confirm' ? 'primary' : '')
      button.type = 'submit'
      button.value = value
      actions.append(button)
    }
    const toggle = node('button', '填写依据', 'relation-reason-toggle')
    toggle.type = 'button'
    toggle.setAttribute('aria-controls',reasonLabel.id)
    toggle.setAttribute('aria-expanded','false')
    toggle.addEventListener('click',()=>{
      reasonLabel.hidden = !reasonLabel.hidden
      toggle.setAttribute('aria-expanded',String(!reasonLabel.hidden))
      toggle.textContent = reasonLabel.hidden ? (reason.value.trim() ? '已填依据' : '填写依据') : '收起依据'
      if (!reasonLabel.hidden) reason.focus()
    })
    actions.append(toggle)
    controls.append(actions,reasonLabel)
    form.append(controls)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      const decision = event.submitter?.value
      if (!Object.hasOwn(decisions,decision) || controls.disabled) return
      const changeExisting = decision === 'confirm' && Boolean(candidate.existing) && !keep
      if (changeExisting && !replace.checked) {
        reportRelation(view, remove ? '请先核对并勾选撤销已有关系。' : '请先核对并勾选替换已有关系。', true)
        replace.focus()
        return
      }
      controls.disabled = true
      reportRelation(view, '正在保存审核…')
      try {
        const basis=reason.value.trim()
        const result = await api('review-decision',{
          ...query,decision,reviewer:reviewChannels.web,...(basis ? {reason:basis} : {}),
          ...(changeExisting ? { [remove ? 'remove_existing' : 'replace_existing']:true } : {})
        },true)
        if (isRelationCurrent(view)) reportRelation(view,'')
        await relationReviewChanged(result.status === 'stale' ? '候选已过期，已刷新清单。' : '已' + decisions[decision] + '候选。')
      } catch (error) {
        if (isRelationCurrent(view)) reportRelation(view,error.message,true)
      } finally {
        controls.disabled = false
      }
    })
    summary.append(form)
  }

  function selectRelation(group,item,focus=false) {
    const key=reviewKey(group,item)
    const {query,label}=relationScope()
    selected=null
    markReviewSelection(key)
    const revision=JSON.stringify([item,query])
    if(selectedRelation?.key===key && selectedRelation.revision===revision) {
      if (focus && matchMedia('(max-width:650px)').matches) detail.querySelector('h2')?.focus()
      return
    }
    const heading=node('h2',group==='issues' ? relationIssueNames[item.kind] || '巡检问题' : '候选关系详情')
    heading.tabIndex=-1
    const body=node('div')
    const feedback=node('p',null,'relation-detail-status muted')
    feedback.setAttribute('role','status')
    const view={key,revision,query,body,status:feedback}
    selectedRelation=view
    detail.replaceChildren(heading,node('p','巡检范围 · '+label,'muted'),feedback,body)
    if(focus && matchMedia('(max-width:650px)').matches) heading.focus()
    if(group==='issues') showRelationIssue(view,item)
    else void loadRelationCandidate(view,item)
  }

  async function rescanRelationScope(view,control) {
    control.disabled=true
    reportRelation(view,'正在复查当前范围…')
    try {
      await api('create-inspection-run',{...view.query,task_type:'relation_audit'},true)
      if(isRelationCurrent(view)) reportRelation(view,'')
      await relationReviewChanged('复查完成。')
    } catch(error) {
      if(isRelationCurrent(view)) reportRelation(view,error.message,true)
    } finally {
      control.disabled=false
    }
  }

  const itemKind=item=>maintenanceKinds.includes(item.review_type)?item.review_type:item.review_type==='personal'?'personal':item.review_type==='promotion'?'promotion':item.kind==='profile'?'profile':item.level==='company'?'company':
    item.requires_conflict_review || item.conflict_decision ? 'conflict':'project'
  function statusLabel(item) {
    if (maintenanceKinds.includes(item.review_type)) {
      return ({pending:'待审核',confirmed:'已采纳',rejected:'已驳回',superseded:'来源已变化'})[item.review_state]
    }
    if (item.review_type==='promotion') return ({pending:'待审核',confirmed:'已发布',rejected:'已驳回',superseded:'来源已变化'})[item.review_state] ?? states[item.review_state]
    if (item.kind==='profile') return ({pending:'待确认启用',confirmed:'已确认启用',rejected:'已驳回',superseded:'已失效'})[item.review_state];
    if(item.review_state!=='pending') return states[item.review_state]
    if(item.level!=='company') return item.requires_conflict_review ? '待处理冲突':'待确认收录'
    const last=item.reviews?.at(-1)?.decision
    return last==='PASS' ? '审核通过，待发布' : '待审核'
  }
  const title=item=>item.title || item.concept_key
  const profileLabels = {personal:'个人画像',workspace:'空间画像',project:'项目画像'}
  function summarize(item) {
    return [item.kind==='profile' ? profileLabels[item.profile_layer ?? item.level] : kinds[itemKind(item)], statusLabel(item), item.workspace_name, item.project_name ?? item.project_id,item.directory_name ?? item.context_id]
      .filter(Boolean).join(' · ')
  }
  const reviewKey=(group,item)=>JSON.stringify([group,item.review_id ?? [item.workspace_id,item.id]])

  function markReviewSelection(key) {
    for(const choice of queue.querySelectorAll('button[data-review-key]')) {
      choice.setAttribute('aria-current',String(choice.dataset.reviewKey===key))
    }
  }

  function select(item) {
    selected=item
    selectedRelation=null
    markReviewSelection(reviewKey('memory',item))
    showDetail(item)
  }

  function renderQueue(previousIndex=-1) {
    const term=byId('review-query').value.trim().toLocaleLowerCase()
    const matches=values=>!term || values.some(value=>String(value ?? '').toLocaleLowerCase().includes(term))
    // 类型数量按范围、状态和搜索词计算，类型和巡检分类只筛选列表。
    const matched=items.filter(item=>
      matches([title(item),item.definition,item.reason,item.quote,item.from,item.to,item.description_review?.review.quote,
        ...Object.values(item.description_review?.review.suggestions ?? {}).flat(),summarize(item)]))
    const relations=relationGroups.flatMap(group=>(relationItems[group] ?? []).filter(item=>matches([...(item.titles ?? []),item.evidence,relationIssueNames[item.kind],relationTypeNames[item.type],relationNames[group],'关系巡检'])).map(item=>({group,item})))
    const counts=new Map([['relations',relations.length]])
    for(const item of matched) {
      const type=itemKind(item)
      counts.set(type,(counts.get(type) ?? 0)+1)
    }
    const groups=visibleRelationGroups()
    const visible=matched.filter(item=>!kind.value || itemKind(item)===kind.value)
    const records=[...visible.map(item=>({group:'memory',item})),...relations.filter(({group,item})=>
      groups.includes(group) && (kind.value!=='relations'||relationGroup.value!=='definitions'||item.finding==='conflict'))]
    const count=records.length
    for(const option of kind.options) {
      option.dataset.label??=option.textContent
      const type=option.value
      const available=type && loadedState && !queueErrors.length
      option.textContent=available ? option.dataset.label+'（'+(counts.get(type) ?? 0)+'）' : option.dataset.label
    }
    const pages=Math.max(1,Math.ceil(count/pageSize))
    page=Math.min(page,pages-1)
    const current=records.slice(page*pageSize,(page+1)*pageSize)
    const list=node('ol')
    for(const {group,item} of current) {
      if(group!=='memory') {list.append(relationRow(group,item));continue}
      const row=node('li')
      const choice=button('',()=>select(item))
      choice.dataset.id=item.id
      choice.dataset.reviewKey=reviewKey(group,item)
      choice.setAttribute('aria-controls','review-detail')
      choice.title=title(item)+' · '+summarize(item)
      choice.append(node('span',title(item),'review-row-title'),node('small',kinds[itemKind(item)] || '审核记录'))
      row.append(choice)
      list.append(row)
    }
    const empty=term ? '没有符合搜索条件的审核记录。' : kind.value==='relations' && relationGroup.value
      ? '当前范围没有'+relationNames[relationGroup.value]+'。' : '当前筛选下暂无审核记录。'
    queue.replaceChildren(count ? list : node('p',queueErrors[0] ? '审核队列未完整加载。' : empty,'muted'))
    byId('review-pagination').hidden=pages<=1
    byId('review-page').textContent=(page+1)+' / '+pages
    byId('review-previous').disabled=page===0
    byId('review-next').disabled=page+1>=pages
    status.textContent=[(queueErrors.length?'已读取 ':'')+count+' 条记录',...queueErrors].join('；')
    const matching=current.find(({group,item})=>group!=='memory' && reviewKey(group,item)===selectedRelation?.key)
    const next=current.find(({group,item})=>group==='memory' && item.review_id===selected?.review_id)?.item
    if(matching) selectRelation(matching.group,matching.item)
    else if(next) select(next)
    else if(count) {
      const index=Number.isInteger(previousIndex) ? Math.max(0,Math.min(previousIndex,current.length-1)) : 0
      const {group,item}=current[index]
      if(group==='memory') select(item)
      else selectRelation(group,item)
    }
    else {
      selected=null
      selectedRelation=null
      detail.replaceChildren(node('p','选择一条审核记录查看详情。','muted'))
    }
  }

  function markdown(text,css) {
    const body=node('div',null,css)
    renderMemoryMarkdown(body,{text})
    return body
  }

  async function browseSources(item,container) {
    container.replaceChildren(node('p','正在读取原件…','muted'))
    try {
      const {archive_id,files}=await api('review-source',{review_id:item.review_id})
      if(item!==selected) return
      if(!files.length) { container.replaceChildren(node('p','此条审核记录没有归档原件。','muted')); return }
      const list=node('ul',null,'review-originals')
      for (const [index,file] of files.entries()) {
        const row=node('li')
        const download=node('a',file.name)
        download.href=nebulaMemoryRequest('archive-file',{archive_id,workspace_id:item.workspace_id,review_id:item.id,file:index})
        row.append(download)
        list.append(row)
      }
      container.replaceChildren(list)
    } catch(error) { if(item===selected) container.replaceChildren(node('p',error.message,'warning')) }
  }

  function showProfileRecommendation(item) {
    if (item.review_state==='superseded') {
      detail.append(node('p','来源已变化或已经选用。可在画像页重新排队检查当前版本。','warning'))
      return
    }
    if (item.reason) detail.append(node('h3','推荐理由'),node('p',item.reason),
      node('h3','来源摘录'),node('blockquote',item.quote))
    if (item.definition !== undefined) detail.append(node('h3','来源正文'),markdown(item.definition,'review-body'))
    if (item.source_id) {
      const link=relationMemoryLink(item.source_id,'打开来源记忆')
      detail.append(link)
      if (item.source_date) detail.append(node('p','来源确认时间 · '+date(item.source_date),'muted'))
    }
    if (!item.permissions.decide) return
    const controls=node('div',null,'actions')
    const decide=async(decision,control)=>{
      for (const action of controls.querySelectorAll('button')) action.disabled=true
      try{
        await api('review-decision',{review_id:item.review_id,decision},true)
        await loadQueue(decision==='PASS'?'已启用为'+profileLabels[item.profile_layer ?? item.level]+'。':'已驳回这条推荐。')
      }catch(error){
        if (decision==='PASS' && /来源已变化/.test(error.message)) await loadQueue(error.message)
        else status.textContent=error.message
      }finally{
        control.disabled=false
        for (const action of controls.querySelectorAll('button')) action.disabled=false
      }
    }
    controls.append(button('确认并启用',event=>decide('PASS',event.currentTarget),'primary'),
      button('驳回推荐',event=>decide('FAIL',event.currentTarget)))
    detail.append(controls)
  }

  function showPromotion(item) {
    const personal=item.target_layer==='personal'
    detail.append(node('p',personal?'空间记忆 → 个人记忆':'项目记忆 → 空间记忆','muted'))
    const compare=node('div',null,'comparison')
    const sources=node('section'), draft=node('section')
    sources.append(node('h3','来源记忆'))
    for (const source of item.sources ?? []) {
      sources.append(relationMemoryLink(source.memory_id,source.title || '打开来源记忆'))
      if(source.scope) sources.append(node('p','适用范围 · '+source.scope,'muted'))
      if(source.body) sources.append(markdown(source.body,'review-body'))
      if(source.body_truncated) sources.append(node('small','此处仅显示来源摘录，上方链接可查看完整记忆。','muted'))
      if(source.quote) sources.append(node('blockquote',source.quote))
    }
    const preview=markdown(item.definition || '','review-body')
    draft.append(node('h3',item.review_state==='confirmed'?'已发布正文':'拟发布正文'),preview)
    compare.append(sources,draft)
    const sourceBodies = [...sources.querySelectorAll('.review-body')].map(el=>[el,el.cloneNode(true)])
    function refreshPreview(text) {
      for (const [el,original] of sourceBodies) el.replaceChildren(...original.cloneNode(true).childNodes)
      renderMemoryMarkdown(preview,{text})
      markReviewMarkdownChanges(compare,'.review-body')
    }
    refreshPreview(item.definition || '')
    detail.append(compare)
    if(item.reason) detail.append(node('h3','推广依据'),markdown(item.reason,'review-body'))
    if(item.authority_quote) detail.append(node('h3','跨项目适用依据'),node('blockquote',item.authority_quote))
    if(item.differences) detail.append(node('h3','来源差异与适用限制'),markdown(item.differences,'review-body'))
    const targets=item.targets ?? []
    const projectNames=new Map((item.projects ?? []).map(project=>[project.id,project.name]))
    if(!personal) detail.append(node('h3','可检索的项目'),node('p',targets.map(id=>projectNames.get(id) || id).join('、') || '尚未选择项目'))
    if(item.existing_target) {
      const target=item.existing_target
      detail.append(node('h3','已有上层记忆'),relationMemoryLink(target.memory_id,target.title || '打开现有记忆'))
      if(target.body) detail.append(markdown(target.body,'review-body'))
    }
    if(!item.permissions?.decide) return
    const form=node('form'), fields=node('fieldset',null,'promotion-fields')
    const mode=node('select')
    if (item.existing_target) {
      const label=node('label','已有记忆处理方式')
      mode.add(new Option('仅补充来源','link'))
      if (!item.existing_target.read_only) mode.add(new Option('修订已有记忆','revise'))
      label.append(mode)
      fields.append(label)
    }
    const linking=()=>Boolean(item.existing_target && mode.value==='link')
    const editor=node('details')
    editor.append(node('summary','编辑发布稿'))
    const editFields=node('div',null,'promotion-fields')
    function inputField(label,key,multiline=false) {
      const wrapper=node('label',label), input=node(multiline?'textarea':'input')
      input.name=key
      input.value=item[key] || ''
      wrapper.append(input)
      editFields.append(wrapper)
      return input
    }
    const name=inputField('标题','title'), scope=inputField('适用范围','scope'), body=inputField('发布正文','definition',true)
    body.addEventListener('input',()=>refreshPreview(body.value))
    const targetChoices=[]
    if(!personal && projectNames.size) {
      const choices=node('div',null,'promotion-checks')
      for(const [id,display] of projectNames) {
        const label=node('label'), check=node('input')
        check.type='checkbox'; check.value=id; check.checked=targets.includes(id)
        label.append(check,document.createTextNode(display))
        choices.append(label)
        targetChoices.push(check)
      }
      editFields.append(node('strong','适用项目'),choices)
    }
    editor.append(editFields)
    fields.append(editor)
    const consent=node('input')
    consent.type='checkbox'
    if(personal) {
      const label=node('label',null,'promotion-consent')
      label.append(consent,document.createTextNode('我已核对最终发布正文，允许跨公司保留到个人知识库。'))
      fields.append(label)
    }
    const controls=node('div',null,'actions'), feedback=node('p',null,'status')
    const pass=button('通过并发布',()=>decide(true),'primary')
    const fail=button('驳回建议',()=>decide(false))
    const canPass=item.allowed_actions?.includes('PASS')
    pass.disabled=!canPass || personal
    fail.disabled=!item.allowed_actions?.includes('FAIL')
    function showMode() {
      editor.hidden=linking()
      if (item.existing_target) {
        draft.querySelector('h3').textContent=linking()?'补充来源后保留的正文':'拟发布正文'
        refreshPreview(linking()?item.existing_target.body:body.value)
      }
      if (personal) { consent.checked=false; pass.disabled=true }
    }
    mode.addEventListener('change',showMode)
    showMode()
    consent.addEventListener('change',()=>{pass.disabled=!canPass || !consent.checked})
    editFields.addEventListener('input',()=>{if(personal){consent.checked=false;pass.disabled=true}})
    async function decide(publish) {
      if(fields.disabled || (publish && (pass.disabled || (personal && !consent.checked)))) return
      const payload={review_id:item.review_id,decision:publish?'PASS':'FAIL'}
      if(publish && item.existing_target) payload.update_mode=mode.value
      if(publish && personal) payload.portable=consent.checked
      if(publish && !linking()) {
        const draftValues={title:name.value.trim(),definition:body.value.trim(),scope:scope.value.trim()}
        if(Object.values(draftValues).some(value=>!value)) {
          feedback.textContent='请补全标题、适用范围和发布正文。'
          editor.open=true
          return
        }
        for(const [key,value] of Object.entries(draftValues)) if(value!==item[key]) payload[key]=value
        if(!personal && targetChoices.length) {
          const checked=targetChoices.filter(check=>check.checked).map(check=>check.value)
          if(!checked.length){feedback.textContent='请至少选择一个适用项目。';editor.open=true;return}
          if(checked.length!==targets.length || checked.some(id=>!targets.includes(id))) payload.targets=checked
        }
      }
      fields.disabled=true
      try {
        await api('review-decision',payload,true)
        await loadQueue(publish?'升级已发布。':'升级建议已驳回。')
      } catch(error) { feedback.textContent=error.message }
      finally {fields.disabled=false}
    }
    controls.append(pass,fail)
    fields.append(controls,feedback)
    form.addEventListener('submit',event=>event.preventDefault())
    form.append(fields)
    detail.append(form)
  }

  function appendAudit(container,events) {
    for(const event of events ?? []) container.append(node('p',[event.actor_name,reviewChannels[event.review_channel],({accept:'采纳',PASS:'通过',FAIL:'不通过',confirm:'确认',reject:'驳回',defer:'暂缓',coexist:'并存',replace:'替代'})[event.revision] ?? event.revision,date(event.at)].filter(Boolean).join(' · '),'muted'))
  }

  function showMaintenanceReview(item) {
    let target
    if (item.review_type==='wiki') {
      const actions={classify:'新增归类',move:'调整归属',merge:'合并主题',split:'拆分主题',link:'关联其他主题'}
      detail.append(node('p',actions[item.kind]),node('h3','当前主题与拟议调整'),
        node('p',[item.from,item.to].filter(Boolean).join(' → ')),node('p',item.reason))
      if (item.moves?.length) {
        const moves=node('ul')
        for(const move of item.moves) moves.append(node('li',move.title ?? move.id))
        detail.append(node('h3','受影响条目'),moves)
      }
      detail.append(node('h3','来源摘录'))
      for(const source of item.sources) detail.append(node('strong',source.title),node('blockquote',source.quote),
        node('p',[source.topic,source.version].filter(Boolean).join(' · '),'muted'))
      if (item.permissions.decide && item.options?.length>1) {
        const label=node('label','归入主题')
        target=node('select')
        for(const option of item.options) target.add(new Option(option,option))
        target.value=item.to
        label.append(target)
        detail.append(label)
      }
    } else {
      const review=item.description_review
      const labels={entities:'实体',expressions:'检索表达',synonyms:'同义词',questions:'常见问法',conditions:'适用限制'}
      const fields=review.applied ? review.review.suggestions : {...review.auto,...review.review.suggestions}
      detail.append(node('h3','来源摘录'),node('blockquote',review.review.quote),node('h3','描述建议'))
      const list=node('dl')
      for (const [key,values] of Object.entries(fields)) list.append(node('dt',labels[key] ?? key),node('dd',values.join('、')))
      detail.append(list)
      if (review.applied && Object.keys(review.applied).length) {
        const adopted=node('details')
        adopted.append(node('summary','已自动采用'))
        for (const [key,values] of Object.entries(review.applied)) adopted.append(node('p',(labels[key] ?? key)+' · '+values.join('、')))
        detail.append(adopted)
      }
    }
    if (!item.permissions.decide) {
      if (item.decision || item.reviewer) detail.append(node('p',[item.decision,item.reviewer].filter(Boolean).join(' · '),'muted'))
      return
    }
    const controls=node('div',null,'actions')
    const feedback=node('p',null,'warning')
    feedback.setAttribute('role','status')
    const submit=async decision=>{
      for(const control of controls.children) control.disabled=true
      try {
        await api('review-decision',{review_id:item.review_id,decision,target_topic:target?.value},true)
        await loadQueue(decision==='accept'?'已采纳建议。':'已驳回建议。')
      } catch(error) {
        await loadQueue(error.message)
        if(selected?.review_id===item.review_id) {
          const message=detail.querySelector('[data-review-feedback]')
          if(message) message.textContent=error.message
        }
      }
    }
    feedback.dataset.reviewFeedback=''
    controls.append(button('采纳建议',()=>submit('accept')),button('驳回建议',()=>submit('reject')))
    detail.append(controls,feedback)
  }

  function showDetail(item) {
    detail.replaceChildren(node('h2',title(item)),node('p',summarize(item),'muted'))
    const audit=node('div')
    detail.append(audit)
    void api('review-detail',{review_id:item.review_id}).then(row=>appendAudit(audit,row.review_events)).catch(error=>{
      if (selected===item && maintenanceKinds.includes(item.review_type)) audit.append(node('p',error.message,'warning'))
    })
    const when=date(stamp(item))
    if(when) detail.append(node('p',when,'muted'))
    if(item.scope) detail.append(node('p','适用范围 · '+item.scope,'muted'))
    if(maintenanceKinds.includes(item.review_type)){showMaintenanceReview(item);return}
    if(item.review_type==='promotion'){showPromotion(item);return}
    if(item.kind==='profile'){showProfileRecommendation(item);return}
    if(item.level==='company') {
      if(item.proposer) detail.append(node('p','提交人 · '+item.proposer,'muted'))
      const target={all_projects:'全部项目（含以后新增的产品和场景）',
        all_products:'全部产品（含以后新增的产品）'}[item.target_scope] ?? item.target_project_names?.join('、')
      if(target) detail.append(node('p','适用项目 · '+target,'muted'))
    }
    if(item.requires_conflict_review && item.review_state==='pending'){
      detail.append(node('h3','口径对照'))
      const compare=node('div',null,'comparison'), prior=node('section'), ours=node('section')
      prior.append(node('h3','现行口径'))
      for(const record of item.conflicts ?? []) prior.append(node('strong',title(record)),
        markdown(record.definition,'review-body'),node('p',[record.scope,record.directory_name ?? record.context_id].filter(Boolean).join(' · '),'muted'))
      if(!item.conflicts?.length) prior.append(node('p','当前无相冲突的现行口径。','muted'))
      ours.append(node('h3','拟入库口径'),node('strong',title(item)),markdown(item.definition,'review-body'),
        node('p',[item.scope,item.directory_name ?? item.context_id].filter(Boolean).join(' · '),'muted'))
      if(item.manual_revision_review) ours.append(node('p','修订原因 · '+item.manual_revision.reason,'muted'),
        ...(item.manual_revision.evidence?[node('p','补充证据 · '+item.manual_revision.evidence,'muted')]:[]))
      if(item.profile_conversion) ours.append(node('p','画像转换支持并存入库或不收录。','warning'))
      else if(!item.manual_revision_review && item.conflicts?.length && !item.replace_available) ours.append(node('p','冲突涉及其他目录，可选择并存或不收录。','warning'))
      compare.append(prior,ours)
      markReviewMarkdownChanges(compare,'.review-body')
      detail.append(compare)
    } else detail.append(node('h3','正文'),markdown(item.definition,'review-body'))
    if (item.review_type==='personal' && item.matches?.length) {
      detail.append(node('h3','待对照的个人记忆'))
      for(const match of item.matches) detail.append(node('p',[match.title,match.definition||match.text].filter(Boolean).join(' · ')))
    }
    const evidence=[item.review_ref,...(item.evidence_refs ?? []),item.confirmation_ref].filter(Boolean)
    detail.append(node('h3','原件与依据'))
    if(evidence.length) detail.append(node('p',[...new Set(evidence)].join(' · '),'muted'))
    if (item.source_profile) {
      const {title,profile_id,revision_number}=item.source_profile
      const reference=node('p','来源画像 · ')
      const link=node('a',title+' · 第 '+revision_number+' 版')
      link.href='/memories?'+new URLSearchParams({memory:profile_id,profile_revision:revision_number})
      reference.append(link)
      detail.append(reference)
    }
    for(const source of item.source_memories ?? []) {
      const link=node('a',source.title)
      link.href='/memories?' + new URLSearchParams({memory:source.id})
      link.target='_blank'
      link.rel='noopener'
      const reference=node('p','来源记忆 · ')
      reference.append(link)
      detail.append(reference)
    }
    const files=node('div')
    detail.append(files)
    void browseSources(item,files)
    if(item.reviews?.length) {
      const log=node('ol',null,'review-log')
      for(const review of item.reviews) log.append(node('li',[
        reviewDecisions[review.decision] ?? review.decision,reviewChannels[review.channel] ?? '历史审核',review.evidence_ref,date(review.at)
      ].filter(Boolean).join(' · ')))
      detail.append(node('h3','审核记录'),log)
    }
    if(item.conflict_decision) detail.append(node('p','冲突处理 · '+{merge:'合并并保留来源',coexist:'并存入库',replace:'替代当前口径',reject:'不收录'}[item.conflict_decision],'muted'))
    if(item.review_state==='review_failed') detail.append(node('p','修订后重新送审，新版本会出现在待处理队列。','muted'))
    if(!item.permissions.decide) return
    const actions=node('div',null,'actions')
    if(item.level==='company') {
      actions.append(button('通过并发布',event=>publish(item,event.currentTarget),'primary'),
        button('审核不通过',()=>openDecision(item,'reject-company')))
    } else if(item.requires_conflict_review) actions.append(button(item.merge_source?'审核合并':'处理冲突',()=>openDecision(item,'conflict'),'primary'))
    else actions.append(button('确认收录',()=>openDecision(item,'confirm'),'primary'),button('不收录',()=>openDecision(item,'reject')))
    detail.append(actions)
  }

  async function publish(item,control) {
    control.disabled=true
    status.textContent='正在发布…'
    try {
      await api('review-decision',{review_id:item.review_id,decision:'PASS'},true)
      await loadQueue('空间记忆已发布。')
    } catch(error) { status.textContent=error.message }
    finally { control.disabled=false }
  }

  function resetTitle() {
    const hidden=action.item.profile_conversion||action.item.manual_revision_review||action.type==='reject-company'||action.type==='reject'||decision.value==='reject'
    byId('review-title-label').hidden=hidden
    byId('review-title-input').disabled=hidden
  }
  function openDecision(item,type) {
    action={item,type}
    const rejectCompany=type==='reject-company'
    byId('review-confirm-title').textContent={'reject-company':'审核不通过',
      conflict:'处理口径冲突',confirm:'确认收录',reject:'确认不收录'}[type]
    byId('review-confirm-context').textContent=title(item)
    byId('review-evidence-label').textContent=rejectCompany?'不通过原因':'处理依据'
    byId('review-submit').textContent=rejectCompany?'提交审核结果':'确认'
    byId('review-title-input').value=title(item)
    decision.value=''
    decision.disabled=type!=='conflict'
    decision.required=type==='conflict'
    decision.options[1].value=item.merge_source?'merge':'coexist'
    decision.options[1].textContent=item.merge_source?'合并并保留来源':item.manual_revision_review?'发布修订，保留其他口径':'并存入库'
    decision.options[2].disabled=!item.replace_available
    byId('review-decision-label').hidden=type!=='conflict'
    byId('review-evidence').value=''
    byId('review-error').hidden=true
    resetTitle()
    dialog.showModal()
  }
  decision.addEventListener('change',resetTitle)
  byId('review-cancel').addEventListener('click',()=>dialog.close())
  byId('review-confirm-form').addEventListener('submit',async event=>{
    event.preventDefault()
    const {item,type}=action
    const rejectCompany=type==='reject-company'
    const payload={review_id:item.review_id}
    const evidence=byId('review-evidence').value.trim()
    if(rejectCompany) Object.assign(payload,{decision:'FAIL',evidence_ref:evidence})
    else Object.assign(payload,{project_id:item.project_id,context_id:item.context_id,
      title:byId('review-title-input').value,confirmation_ref:evidence})
    if(type==='confirm' || type==='reject') payload.decision=type
    if(type==='conflict') Object.assign(payload,{decision:decision.value,expected_conflict_ids:(item.conflicts ?? []).map(prior=>prior.id)})
    if(type==='conflict' && item.profile_conversion && payload.decision==='coexist') {
      payload.expected_conflict_revision=item.conflict_revision
    }
    const submit=byId('review-submit'), errorBox=byId('review-error')
    submit.disabled=true
    errorBox.hidden=true
    try {
      await api('review-decision',payload,true)
      dialog.close()
      await loadQueue(rejectCompany?'已移至「审核未通过」。':'已保存审核结果。')
    } catch(error) {
      errorBox.textContent=error.message
      errorBox.hidden=false
    } finally {submit.disabled=false}
  })

  async function loadQueue(notice='') {
    configureReviewView()
    reflectReviewLocation()
    const run=++generation
    const {query}=relationScope()
    const requestedState=queueState()
    const requests=[['reviews',api('reviews',{...query,status:requestedState})]]
    if(requestedState==='pending') requests.push(['issues',api('inspection-findings',{...query,kind:'issues'})])
    status.textContent='正在读取审核记录…'
    const results=await Promise.allSettled(requests.map(([,request])=>request))
    if(run!==generation) return
    items=[]
    relationItems={}
    loadedState=requestedState
    queueErrors=[]
    for(const [index,result] of results.entries()) {
      const [group]=requests[index]
      if(result.status==='rejected') {
        queueErrors.push((relationNames[group] ?? '审核记录')+'：'+result.reason.message)
      } else if(group==='reviews') {
        for(const [type,message] of Object.entries(result.value.errors ?? {})) queueErrors.push(kinds[type]+' · '+message)
        items=result.value.items.filter(item=>item.review_type!=='relation')
        relationItems.candidates=result.value.items.filter(item=>item.review_type==='relation')
      }
      else relationItems[group]=result.value.items
    }
    const previous=queue.querySelector('[aria-current=true]')
    const previousIndex=[...queue.querySelectorAll('button')].indexOf(previous)
    const scroll=queue.scrollTop
    renderQueue(notice ? previousIndex : -1)
    queue.scrollTop=scroll
    const next=queue.querySelector('[aria-current=true]')
    if(notice) {
      status.textContent=notice+' '+status.textContent
      if(previous && previous.dataset.reviewKey!==next?.dataset.reviewKey) {
        if(layout.classList.contains('detail-open') && history.state?.detailPane) history.back()
        else (next ?? byId('review-query')).focus()
      }
    }
  }

  async function changeWorkspace(projectId='') {
    generation++
    loadedState=null
    const run=++workspaceRequest
    project.replaceChildren(new Option('全部项目',''))
    selected=null
    items=[]
    relationItems={}
    renderQueue()
    project.disabled=true
    if(!workspace.value) return loadQueue()
    try {
      const {items:projects}=await api('settings-projects',{workspace_id:workspace.value})
      if(run!==workspaceRequest) return
      projects.forEach(item=>project.add(new Option(item.name,item.project_id)))
      if(projects.some(item=>item.project_id===projectId)) project.value=projectId
      project.disabled=!projects.length
      if(kind.value==='relations' && projectId && !project.value) {
        configureReviewView()
        status.textContent='指定的项目已不可用，请选择巡检范围。'
        return
      }
      await loadQueue()
    } catch(error){if(run===workspaceRequest) status.textContent=error.message}
  }

  workspace.addEventListener('change',()=>{page=0;void changeWorkspace()})
  for(const filter of [project,state,kind,relationGroup]) filter.addEventListener('change',()=>{
    page=0
    selected=null
    selectedRelation=null
    if((filter===kind || filter===relationGroup) && loadedState===queueState() && !queueErrors.length) {
      configureReviewView()
      reflectReviewLocation()
      renderQueue()
      return
    }
    loadedState=null
    items=[]
    relationItems={}
    renderQueue()
    void loadQueue()
  })
  byId('review-query').addEventListener('input',()=>{page=0;renderQueue()})
  for (const [id,step] of [['review-previous',-1],['review-next',1]]) {
    byId(id).addEventListener('click',()=>{page+=step;queue.scrollTop=0;renderQueue()})
  }
  byId('review-refresh').addEventListener('click',()=>loadQueue())
  api('workspaces').then(async spaces=>{
    const eligible=spaces.filter(item=>item.storage==='native')
    eligible.forEach(item=>workspace.add(new Option(item.name,item.workspace_id)))
    workspace.disabled=!eligible.length
    const requestedKind=initial.get('kind')
    if (requestedKind==='relations' || Object.hasOwn(kinds,requestedKind)) kind.value=requestedKind
    const requestedGroup=initial.get('relation')
    if (requestedGroup==='definitions'||Object.hasOwn(relationNames,requestedGroup)) relationGroup.value=requestedGroup
    const wanted=initial.get('workspace')
    workspace.value=eligible.find(item=>item.workspace_id===wanted)?.workspace_id ?? ''
    if(requestedKind==='relations' && !workspace.value && (wanted || initial.get('project'))) {
      configureReviewView()
      status.textContent=wanted ? '指定的空间已不可用，请选择巡检范围。' : '查看指定项目前，请先选择所属空间。'
      return
    }
    const reviewId=initial.get('candidate')
    if (reviewId) {
      const row=await api('review-detail',{review_id:reviewId})
      if (row.review_type==='relation') {
        kind.value='relations'
        relationGroup.value='candidates'
        workspace.value=row.workspace_id || ''
        await changeWorkspace(row.project_id)
        const current=relationItems.candidates?.find(item=>item.review_id===reviewId)
        selectRelation('candidates',current ?? row)
        return
      }
      if (row.workspace_id!==wanted || row.project_id!==initial.get('project') || row.context_id!==initial.get('context'))
        throw Error('审核条目与任务范围不符')
      state.value=row.review_state
      await changeWorkspace(row.project_id)
      const exact=items.find(item=>item.review_id===reviewId)
      if (exact) {
        page=Math.floor(items.filter(item=>!kind.value || itemKind(item)===kind.value).indexOf(exact)/pageSize)
        renderQueue()
        select(exact)
      }
      else {
        selected=null
        detail.replaceChildren(node('p','指定审核条目当前不可用。','muted'))
      }
      return
    }
    return changeWorkspace(initial.get('project'))
  }).catch(error=>{status.textContent=error.message})
})()
