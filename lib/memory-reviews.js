(() => {
  const byId=id=>document.getElementById(id)
  const workspace=byId('review-workspace'), project=byId('review-project'), state=byId('review-state'), kind=byId('review-kind')
  const queue=byId('review-queue'), detail=byId('review-detail'), status=byId('review-status')
  const dialog=byId('review-confirm'), decision=byId('review-decision')
  const initial=new URLSearchParams(location.search)
  const states={pending:'待处理',review_failed:'审核未通过',confirmed:'已收录',rejected:'未收录',superseded:'已替代'}
  const reviewChannels={web:'网页手动审核',api:'API 审核'}
  const kinds={project:'项目候选',conflict:'口径冲突',company:'空间候选'}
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
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),cache:'no-store'
    }:{cache:'no-store'})
    const value=await response.json()
    if (!response.ok) throw Error(value.error ?? '星域暂不可用')
    return value
  }
  const itemKind=item=>item.level==='company'?'company':
    item.requires_conflict_review || item.conflict_decision ? 'conflict':'project'
  function statusLabel(item) {
    if(item.review_state!=='pending') return states[item.review_state]
    if(item.level!=='company') return item.requires_conflict_review ? '待处理冲突':'待确认收录'
    const last=item.reviews?.at(-1)?.decision
    return last==='PASS' ? '审核通过，待发布' : '待审核'
  }
  const title=item=>item.title || item.concept_key
  function summarize(item) {
    return [kinds[itemKind(item)], statusLabel(item), item.workspace_name, item.project_name ?? item.project_id,item.directory_name ?? item.context_id]
      .filter(Boolean).join(' · ')
  }
  function select(item) {
    selected=item
    for(const choice of queue.querySelectorAll('button[data-id]')) choice.setAttribute('aria-current',String(choice.dataset.id===item.id))
    showDetail(item)
  }

  function renderQueue() {
    const visible=items.filter(item=>!kind.value || itemKind(item)===kind.value)
    const list=node('ol')
    for (const item of visible) {
      const row=node('li')
      const choice=button(title(item),()=>select(item))
      choice.dataset.id=item.id
      choice.append(node('small',summarize(item)))
      row.append(choice)
      list.append(row)
    }
    queue.replaceChildren(visible.length ? list : node('p','当前筛选下暂无审核记录。','muted'))
    status.textContent=visible.length ? visible.length+' 条记录' : ''
    const next=visible.find(item=>item.id===selected?.id && item.workspace_id===selected.workspace_id) ?? visible[0]
    if(next) select(next)
    else {
      selected=null
      detail.replaceChildren(node('p','选择一条记忆查看审核详情。','muted'))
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
      const {files}=await api('memory-review-source',{workspace_id:item.workspace_id,id:item.id})
      if(item!==selected) return
      if(!files.length) { container.replaceChildren(node('p','此条审核记录没有归档原件。','muted')); return }
      const list=node('ul',null,'review-originals')
      for (const [index,file] of files.entries()) {
        const row=node('li')
        const download=node('a',file.name)
        download.href=nebulaMemoryRequest('archive-file',{workspace_id:item.workspace_id,review_id:item.id,file:index})
        row.append(download)
        list.append(row)
      }
      container.replaceChildren(list)
    } catch(error) { if(item===selected) container.replaceChildren(node('p',error.message,'warning')) }
  }

  function showDetail(item) {
    detail.replaceChildren(node('h2',title(item)),node('p',summarize(item),'muted'))
    const when=date(stamp(item))
    if(when) detail.append(node('p',when,'muted'))
    if(item.scope) detail.append(node('p','适用范围 · '+item.scope,'muted'))
    if(item.level==='company') {
      if(item.proposer) detail.append(node('p','提交人 · '+item.proposer,'muted'))
      const target={all_projects:'全部项目（含以后新增的产品和场景）',
        all_products:'全部产品（含以后新增的产品）'}[item.target_scope] ?? item.target_project_names?.join('、')
      if(target) detail.append(node('p','适用项目 · '+target,'muted'))
    }
    detail.append(node('h3','正文'),markdown(item.definition,'review-body'))
    if(item.requires_conflict_review && item.review_state==='pending'){
      detail.append(node('h3','口径对照'))
      const compare=node('div',null,'comparison'), prior=node('section'), ours=node('section')
      prior.append(node('h3','现行口径'))
      for(const record of item.conflicts ?? []) prior.append(node('strong',title(record)),
        markdown(record.definition),node('p',[record.scope,record.directory_name ?? record.context_id].filter(Boolean).join(' · '),'muted'))
      if(!item.conflicts?.length) prior.append(node('p','当前无相冲突的现行口径。','muted'))
      ours.append(node('h3','拟入库口径'),markdown(item.definition))
      if(item.conflicts?.length && !item.replace_available) ours.append(node('p','冲突涉及其他目录，可选择并存或不收录。','warning'))
      compare.append(prior,ours)
      detail.append(compare)
    }
    const evidence=[item.review_ref,...(item.evidence_refs ?? []),item.confirmation_ref].filter(Boolean)
    detail.append(node('h3','原件与依据'))
    if(evidence.length) detail.append(node('p',[...new Set(evidence)].join(' · '),'muted'))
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
        review.decision==='PASS'?'审核通过':'审核未通过',reviewChannels[review.channel] ?? '历史审核',review.evidence_ref,date(review.at)
      ].filter(Boolean).join(' · ')))
      detail.append(node('h3','审核记录'),log)
    }
    if(item.conflict_decision) detail.append(node('p','冲突处理 · '+{coexist:'并存入库',replace:'替代当前口径',reject:'不收录'}[item.conflict_decision],'muted'))
    if(item.review_state==='review_failed') detail.append(node('p','修订后重新送审，新版本会出现在待处理队列。','muted'))
    if(item.review_state!=='pending') return
    const actions=node('div',null,'actions')
    if(item.level==='company') {
      actions.append(button('通过并发布',event=>publish(item,event.currentTarget),'primary'),
        button('审核不通过',()=>openDecision(item,'reject-company')))
    } else if(item.requires_conflict_review) actions.append(button('处理冲突',()=>openDecision(item,'conflict'),'primary'))
    else actions.append(button('确认收录',()=>openDecision(item,'confirm'),'primary'),button('不收录',()=>openDecision(item,'reject')))
    detail.append(actions)
  }

  async function publish(item,control) {
    control.disabled=true
    status.textContent='正在发布…'
    try {
      await api('memory-review-decision',{workspace_id:item.workspace_id,id:item.id,decision:'PASS'},true)
      await loadQueue()
      status.textContent='空间记忆已发布。'
    } catch(error) { status.textContent=error.message }
    finally { control.disabled=false }
  }

  function resetTitle() {
    const hidden=action.type==='reject-company'||action.type==='reject'||decision.value==='reject'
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
    const operation=rejectCompany?'memory-review-decision':type==='conflict'?'resolve-conflict':'confirm'
    const payload={workspace_id:item.workspace_id,id:item.id}
    const evidence=byId('review-evidence').value.trim()
    if(rejectCompany) Object.assign(payload,{decision:'FAIL',evidence_ref:evidence})
    else Object.assign(payload,{project_id:item.project_id,context_id:item.context_id,
      title:byId('review-title-input').value,confirmation_ref:evidence})
    if(type==='reject') payload.decision='reject'
    if(type==='conflict') Object.assign(payload,{decision:decision.value,expected_conflict_ids:(item.conflicts ?? []).map(prior=>prior.id)})
    const submit=byId('review-submit'), errorBox=byId('review-error')
    submit.disabled=true
    errorBox.hidden=true
    try {
      await api(operation,payload,true)
      dialog.close()
      await loadQueue()
      status.textContent=rejectCompany?'已移至「审核未通过」。':'已保存审核结果。'
    } catch(error) {
      errorBox.textContent=error.message
      errorBox.hidden=false
    } finally {submit.disabled=false}
  })

  async function loadQueue() {
    const run=++generation
    status.textContent='正在读取审核记录…'
    try {
      const data=await api('memory-review-queue',{workspace_id:workspace.value||undefined,project_id:project.value||undefined,status:state.value})
      if(run!==generation) return
      items=data.items
      renderQueue()
    } catch(error) {
      if(run!==generation) return
      items=[]
      renderQueue()
      status.textContent=error.message
    }
  }

  async function changeWorkspace(projectId='') {
    generation++
    const run=++workspaceRequest
    project.replaceChildren(new Option('全部项目',''))
    selected=null
    items=[]
    renderQueue()
    project.disabled=true
    if(!workspace.value) return loadQueue()
    try {
      const {items:projects}=await api('settings-projects',{workspace_id:workspace.value})
      if(run!==workspaceRequest) return
      projects.forEach(item=>project.add(new Option(item.name,item.project_id)))
      if(projects.some(item=>item.project_id===projectId)) project.value=projectId
      project.disabled=!projects.length
      await loadQueue()
    } catch(error){if(run===workspaceRequest) status.textContent=error.message}
  }

  workspace.addEventListener('change',()=>changeWorkspace())
  for(const filter of [project,state]) filter.addEventListener('change',()=>{
    items=[]
    selected=null
    renderQueue()
    void loadQueue()
  })
  kind.addEventListener('change',renderQueue)
  byId('review-refresh').addEventListener('click',loadQueue)
  api('workspaces').then(spaces=>{
    const eligible=spaces.filter(item=>item.storage==='native')
    eligible.forEach(item=>workspace.add(new Option(item.name,item.workspace_id)))
    workspace.disabled=!eligible.length
    if(!eligible.length){status.textContent='暂无可审核的空间。';return}
    const requestedKind=initial.get('kind')
    if (Object.hasOwn(kinds,requestedKind)) kind.value=requestedKind
    const wanted=initial.get('workspace')
    workspace.value=eligible.find(item=>item.workspace_id===wanted)?.workspace_id ?? ''
    return changeWorkspace(initial.get('project'))
  }).catch(error=>{status.textContent=error.message})
})()
