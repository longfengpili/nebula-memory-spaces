(() => {
  const byId = id => document.getElementById(id)

  const layout=byId('profile-content'), back=layout.querySelector('.mobile-back')
  let listScroll=0,pageScroll=0,selectedRow
  function openMobileDetail(row) {
    if(!matchMedia('(max-width:650px)').matches) return
    listScroll=byId('profile-list').scrollTop
    pageScroll=scrollY
    selectedRow=row
    if(!history.state?.detailPane) history.pushState({...history.state,detailPane:true},'')
    layout.classList.add('detail-open')
    back.focus()
  }
  byId('profile-list').addEventListener('click',event=>{
    const row=event.target.closest('button')
    if(row && event.isTrusted) openMobileDetail(row)
  })
  back.addEventListener('click',()=>history.back())
  addEventListener('popstate',()=>{
    layout.classList.toggle('detail-open',Boolean(history.state?.detailPane))
    if(history.state?.detailPane) back.focus()
    else {
      const target=selectedRow?.isConnected ? selectedRow : byId('profile-list').querySelector('[aria-current=true]')
      ;(target ?? byId('profile-query')).focus({preventScroll:true})
      byId('profile-list').scrollTop=listScroll
      scrollTo(0,pageScroll)
    }
  })
  const layer = byId('profile-layer'), workspace = byId('profile-workspace')
  const project = byId('profile-project'), context = byId('profile-context')
  const query = byId('profile-query'), list = byId('profile-list'), detail = byId('profile-detail')
  const status = byId('profile-status'), preview = byId('profile-preview')
  const aiState = byId('profile-ai-state')
  let modelSettings, settingsRequest=0,lastAiScope
  const aiScope=()=>layer.value==='personal'?{layer:'personal'}:scope()
  aiState.after(aiFeatureButton('profiles','推荐设置',aiScope,refreshAiSettings))
  const views = [...byId('profile-views').querySelectorAll('[data-view]')]
  const labels = {personal:'个人画像',workspace:'空间画像',project:'项目画像'}
  const viewLabels = {profiles:'已有画像',text:'文本画像',sources:'记忆选用',actual:'实际加载'}
  const filters=byId('profile-filter')
  let filter='current'
  const start = new URLSearchParams(location.search)
  let entries = [], projects = [], actual, view = 'profiles', request = 0, selectingScope = false
  let comparison, catalog, catalogRequest, entriesLoaded=false

  function element(tag,text,css) {
    const node = document.createElement(tag)
    if (text != null) node.textContent = text
    if (css) node.className = css
    return node
  }
  function action(label,run) {
    const node = element('button',label)
    node.type = 'button'
    node.addEventListener('click',run)
    return node
  }
  async function api(operation,args={},write=false,signal) {
    const response = await fetch(nebulaMemoryRequest(operation,args,write),write?{
      method:nebulaMemoryMethod(operation,true),headers:{'Content-Type':'application/json'},body:JSON.stringify(args),cache:'no-store'
    }:{cache:'no-store',signal})
    const data = await response.json()
    if (!response.ok) throw Error(data.error || '画像服务暂不可用')
    return data
  }
  const memoryDetail = createMemoryDetail({
    getCatalog:()=>catalog,
    refreshCatalog:()=>catalog ?? (catalogRequest ??= api('catalog').then(data=>catalog=data)
      .finally(()=>{catalogRequest=undefined}))
  })

  function scope() {
    if (layer.value==='personal') return {}
    if (layer.value==='workspace') return {workspace_id:workspace.value}
    return {workspace_id:workspace.value,project_id:project.value,...(context.value ? {context_id:context.value} : {})}
  }
  function available() {
    return !selectingScope && (layer.value==='personal' || Boolean(workspace.value &&
      (layer.value==='workspace' || project.value)))
  }
  function setChoices(select,placeholder,items,key,chosen) {
    select.replaceChildren(new Option(placeholder,''),...items.map(item=>new Option(item.name,item[key])))
    select.value = items.some(item=>item[key]===chosen)?chosen:items.length===1?items[0][key]:''
  }
  const textBody = value => {
    const body=element('div',null,'profile-body')
    renderMemoryMarkdown(body,{text:value??''})
    return body
  }
  const stateLabel = item => !item.selected && item.selected_snapshot ? '已取消选用'
    : ({stale:'待复核',ineligible:'不可选用',conflict:'口径冲突'})[item.state] ??
      (item.selected?'已启用':item.authored?'已停用':'可选用')
  const title = item => item.title || item.path || '画像'
  function targetLabel(item) {
    return {all_projects:'全部项目',all_products:'全部产品'}[item.target_scope] ??
      (item.targets?.length ? item.targets.map(id=>projects.find(row=>row.project_id===id)?.name ?? id).join('、') : item.scope)
  }
  function clearDetail(...children) {
    comparison?.abort()
    memoryDetail.close()
    detail.replaceChildren(...children)
  }

  function comparisonPanel(heading) {
    const history=element('details',null,'profile-version-history'), body=element('div')
    history.append(element('summary',heading),body)
    detail.append(history)
    return {history,body}
  }
  function showAuthoredHistory(item) {
    const {history,body}=comparisonPanel('修订记录')
    const controller=comparison=new AbortController()
    const historyUI=createMemoryRevisionView(body,(operation,args,signal)=>api(operation,args,false,signal))
    historyUI.reset(item,controller.signal)
    history.addEventListener('toggle',()=>{if(history.open) void historyUI.load()})
    return history
  }
  function showSelectedSnapshot(item) {
    const saved=item.selected_snapshot
    if (!saved) {
      if (item.state==='stale') detail.append(element('p','这条画像在旧版选用时没有保存来源快照。','muted'))
      return
    }
    const at=formatNebulaTime(saved.at,true)
    if (at) detail.append(element('p','上次选用 · '+at,'muted'))
    if (!item.source?.id || item.source.revision===saved.revision) return
    const {history,body}=comparisonPanel('查看来源变化')
    const historyUI=createMemoryRevisionView(body)
    comparison=new AbortController()
    historyUI.reset({id:item.source.id},comparison.signal)
    historyUI.show({
      kind:'updated',version:item.source.revision_number,
      snapshot:{title:item.title,body:item.definition,scope:item.scope,versions:item.source.versions,
        target_scope:item.target_scope,targets:item.targets,validity:item.validity}
    },{kind:'published',version:saved.revision_number,changed_at:saved.at,snapshot:saved}, {headings:['来源最新版','原选用版本']})
    history.open=true
  }
  function policyEditor(item,feedback) {
    const policy=item.usage_policy ?? {}
    const panel=element('details',null,'usage-policy')
    const modes={always:'始终适用',conditional:'条件适用',on_demand:'按需使用'}
    const mode=element('select')
    for(const [value,name] of Object.entries(modes)) mode.add(new Option(name,value))
    mode.value=policy.mode ?? 'always'
    panel.append(element('summary','使用策略 · '+modes[mode.value]))
    const field=(name,input)=>{
      const label=element('label',name)
      label.append(input)
      panel.append(label)
      return label
    }
    field('加载方式',mode)
    const domains=element('input')
    domains.value=(policy.domains??[]).join('，')
    domains.placeholder='例如 design，analysis'
    const group=field('领域标识（多个用逗号分隔）',domains)
    const toggle=()=>{group.hidden=mode.value!=='conditional'}
    mode.addEventListener('change',toggle)
    toggle()
    const key=element('input')
    key.value=policy.key??''
    key.placeholder='仅可覆盖的偏好填写，例如 report.layout'
    field('偏好键（可选）',key)
    panel.append(element('p','仅影响任务加载，保留原有版本、有效期和任务限制。权限和业务口径请勿设置偏好键。','muted'))
    const save=action('保存使用策略',()=>{
      const next={...policy,mode:mode.value}
      delete next.domains
      delete next.key
      if(key.value.trim())next.key=key.value.trim()
      if(mode.value==='conditional'){
        next.domains=domains.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)
        if(!next.domains.length){feedback.textContent='请填写至少一个领域标识';domains.focus();return}
      }
      return mutate(save,'update-profile',{profile_id:item.profile_id??item.id,
        expected_revision:item.revision??item.source.revision,usage_policy:next},item.id,feedback)
    })
    panel.append(save)
    return panel
  }

  function show(item,readonly=false) {
    clearDetail()
    const buttons=element('div',null,'actions')
    const feedback=element('p',null,'warning')
    feedback.setAttribute('role','alert')
    const referenceView=view==='sources' && item.source?.id
    const versionLabel=nebulaRevisionLabel(item.revision_number)
    let revisionsPanel
    const meta=[labels[item.profile_kind],readonly?'本次加载':stateLabel(item),
      item.authored?'独立画像':'引用记忆',targetLabel(item)].filter(Boolean).join(' · ')
    if (!referenceView) {
      const heading=element('div',null,'profile-detail-heading')
      heading.append(element('h2',title(item)))
      heading.append(readonly || !item.revision_number ? element('span',versionLabel,'profile-version-tag') :
        Object.assign(action(versionLabel,()=>{
          if (!revisionsPanel) return
          revisionsPanel.open=true
          revisionsPanel.querySelector('summary').focus()
        }),{className:'profile-version-tag'}))
      detail.append(heading,element('p',[meta,formatNebulaTime(item.revision_at,true)].filter(Boolean).join(' · '),'muted'))
      detail.append(textBody((item.state==='stale' || !item.selected) && item.selected_snapshot?.body !== undefined
        ? item.selected_snapshot.body : item.definition))
      if (!item.authored && item.source?.id) {
        const saved=item.selected_snapshot
        const sourceNumber=saved?.revision_number ?? (readonly || item.selected && item.state==='eligible' ? item.source.revision_number : undefined)
        if (item.selected || saved || readonly) {
          const source=[`已选用来源 · ${nebulaRevisionLabel(sourceNumber)}`]
          if (item.state==='stale') source.push('来源已更新 · 待重新确认 · 已暂停加载')
          detail.append(element('p',source.join(' · '),item.state==='stale'?'warning':'muted'))
        }
        const link=element('a','打开来源原文')
        link.href='/memories?' + new URLSearchParams({memory:item.source.id})
        detail.append(link)
      }
      if(item.applicability?.reason) detail.append(element('p',item.applicability.reason,'muted'))
      if(item.source?.selection?.confirmation_ref) detail.append(element('p',item.source.selection.confirmation_ref,'muted'))
      if(readonly) return
    } else {
      detail.append(element('p',meta,'muted'))
    }
    if(!readonly && (item.authored || item.selected && item.state==='eligible'))detail.append(policyEditor(item,feedback))
    if(item.authored){
      buttons.append(action('编辑',()=>editor(item)),action(item.selected?'停用':'启用',event=>
        mutate(event.currentTarget,'update-profile',{
          profile_id:item.id,enabled:!item.selected,expected_revision:item.source.revision
        },item.id,feedback)))
      const conversion=item.conversion
      const recorded=conversion && [conversion.source_revision,conversion.disabled_revision].includes(item.source.revision)
      if (!recorded) buttons.append(action('转为同层记忆',event=>{
        const range=[labels[item.profile_kind],targetLabel(item),item.context_id && '目录 '+item.context_id].filter(Boolean).join(' · ')
        if (!window.confirm('将「'+title(item)+'」的'+versionLabel+'转为同层记忆？\n'+range+'\n正式收录后停用本版画像，保留原修订。')) return
        void mutate(event.currentTarget,'convert-profile',{
          profile_id:item.id,expected_revision:item.source.revision,confirm:true
        },item.id,feedback)
      }))
      detail.append(buttons,feedback)
      if (conversion) showConversion(conversion,item.source.revision)
      revisionsPanel=showAuthoredHistory(item)
      return
    }
    if(item.selected) buttons.append(action('取消选用',event=>toggleReference(event.currentTarget,item,false,feedback)))
    const canSelect=item.source?.revision && (item.state==='eligible' && !item.selected || item.state==='stale')
    if(canSelect) buttons.append(action(item.selected?'重新确认新版':item.selected_snapshot && !referenceView?'重新选用':'选用为画像',event=>
      toggleReference(event.currentTarget,item,true,feedback)))
    detail.append(buttons,feedback)
    showSelectedSnapshot(item)
    if (item.selected || item.selected_snapshot) {
      const {history,body}=comparisonPanel('选用记录')
      revisionsPanel=history
      history.addEventListener('toggle',async ()=>{
        if (!history.open || body.childElementCount) return
        try {
          const {revisions}=await api('profile-revisions',{profile_id:item.profile_id})
          if (!history.isConnected) return
          const historyUI=createMemoryRevisionView(body)
          historyUI.reset({id:item.source?.id ?? item.id},comparison?.signal)
          const snapshot=version=>({version:version.revision_number,changed_at:version.at,
            reason:version.confirmation_ref,kind:'updated',snapshot:{title:version.title,body:version.text ?? '',enabled:version.enabled}})
          for (const [index,version] of revisions.entries()) {
            const row=element('details'),comparison=element('div')
            const label=[nebulaRevisionLabel(version.revision_number),version.enabled?'已选用':'已取消选用',
              version.source_revision_number&&'来源 · '+nebulaRevisionLabel(version.source_revision_number),formatNebulaTime(version.at,true)]
            row.append(element('summary',label.filter(Boolean).join(' · ')),comparison)
            row.addEventListener('toggle',()=>{
              if (row.open && !comparison.childElementCount) historyUI.show(snapshot(version),
                revisions[index+1] ? snapshot(revisions[index+1]) : null,{current:version.current,target:comparison})
            })
            body.append(row)
            row.open=index===0
          }
        } catch(error) { if (history.isConnected) body.textContent=error.message }
      })
    }
    if(referenceView) void memoryDetail.open({...item,id:item.source.id})
  }

  function showConversion(conversion,currentRevision) {
    const state={published:'已转为记忆',reused:'已关联现有记忆',pending:'待审核',rejected:'未收录',review_failed:'审核未通过'}[conversion.status]
    const row=element('p',[nebulaRevisionLabel(conversion.revision_number),state].filter(Boolean).join(' · '),'muted')
    if (conversion.profile_state==='changed' || conversion.status==='pending' && currentRevision!==conversion.source_revision) {
      row.append(document.createTextNode(' · 画像已有新修订，当前状态保留'))
    }
    if (conversion.memory_id || conversion.review_id) {
      const link=element('a',conversion.memory_id?'打开记忆':'查看审核')
      const values=conversion.memory_id ? {memory:conversion.memory_id} :
        {candidate:conversion.review_id,workspace:conversion.workspace_id,project:conversion.project_id,context:conversion.context_id}
      link.href=(conversion.memory_id?'/memories?':'/memory-reviews?')+new URLSearchParams(Object.entries(values).filter(([,value])=>value))
      row.append(document.createTextNode(' · '),link)
    }
    detail.append(row)
  }

  function render(selectedId) {
    for (const button of views) {
      const selected = button.dataset.view===view
      button.setAttribute('aria-selected',String(selected))
      button.tabIndex = selected || (view==='actual' && button.dataset.view==='profiles') ? 0 : -1
      button.disabled=selectingScope
    }
    layout.setAttribute('aria-labelledby',view==='actual' ? 'profile-preview' : 'tab-'+view)
    preview.setAttribute('aria-pressed',String(view==='actual'))
    preview.disabled=!available()
    if(available()&&lastAiScope!==JSON.stringify(aiScope()))void refreshAiSettings()
    updateAiState()
    const writing=view==='text'
    byId('new-text-profile').hidden=!writing
    byId('new-text-profile').disabled=!available() || !entriesLoaded
    byId('list-title').textContent=viewLabels[view]
    list.setAttribute('aria-label',view==='sources'?'来源记忆':'画像条目')
    list.replaceChildren()
    status.textContent=''
    clearDetail()
    const key=query.value.trim().toLocaleLowerCase()
    filters.hidden=view!=='profiles'
    const matches=item=>!key || [item.title,item.definition,item.selected_snapshot?.title,item.selected_snapshot?.body]
      .some(value=>value?.toLocaleLowerCase().includes(key))
    let selectedButton
    const append=(filtered,heading)=>{
      if(heading && filtered.length) list.append(element('li',heading,'muted'))
      for(const item of filtered){
        const li=element('li')
        const button=action(title(item),()=>{
          list.querySelector('[aria-current]')?.removeAttribute('aria-current')
          button.setAttribute('aria-current','true')
          show(item,view==='actual')
        })
        if(item.id===selectedId) selectedButton=button
        button.dataset.profileId=item.id
        button.title=title(item)
        const rowTitle=element('span',title(item),'profile-row-title')
        button.replaceChildren(rowTitle)
        const number=view==='sources'?item.source?.revision_number:item.revision_number
        const state=view==='actual'?(item.authored?'独立画像':'引用记忆'):stateLabel(item)
        const attention=item.selected && ['stale','conflict','ineligible'].includes(item.state)
        button.append(element('small',[number!==undefined&&nebulaRevisionLabel(number),state].filter(Boolean).join(' · '),attention?'warning':''))
        li.append(button)
        list.append(li)
      }
    }
    if(view==='actual'){
      for(const [kind,label] of Object.entries(labels)) append((actual?.[kind]??[]).filter(matches),label)
      const summary=Object.entries(labels).map(([kind,label])=>label+' '+(actual?.[kind]?.length??0)+' 条').join(' · ')
      detail.append(element('h2','实际加载'),element('p',summary,'muted'))
      for(const issue of actual?.conflicts??[]){
        detail.append(element('h3','口径冲突 · '+issue.concept_key,'warning'))
        for(const variant of issue.variants??[]) detail.append(element('p',title(variant)),textBody(variant.definition))
      }
    }else{
      const sources=view==='sources'
      if(view==='profiles'){
        const all=entries.filter(item=>(item.authored||item.selected||item.selected_snapshot)&&matches(item))
        const updated=item=>Date.parse(item.revision_at)||0
        all.sort((a,b)=>updated(b)-updated(a))
        const groups={all,current:all.filter(item=>item.selected),history:all.filter(item=>!item.selected)}
        for(const button of filters.children){
          const name=button.dataset.filter
          button.setAttribute('aria-pressed',String(name===filter))
          button.querySelector('span').textContent=groups[name].length
        }
        append(groups[filter])
      }else append(entries.filter(item=>writing?item.authored:!item.authored&&item.source?.id).filter(matches))
      detail.append(element('p',sources?'选择一条记忆查看详情。':'选择一条画像查看详情。','muted'))
      if(sources && !list.children.length && layer.value==='workspace' && !key && available()){
        const link=element('a','查看空间候选')
        link.href='/memory-reviews?' + new URLSearchParams({workspace:workspace.value,kind:'company'})
        detail.append(link)
      }
    }
    status.textContent=list.children.length?'':available()?'当前范围没有符合条件的条目。':'请选择画像范围。'
    if (writing && entriesLoaded && available()) {
      selectedButton ??= list.querySelector('button')
      if (!entries.some(item=>item.authored)) editor(undefined,false)
    }
    selectedButton?.click()
    if(selectedId && !selectedButton && view==='profiles' && layout.classList.contains('detail-open'))history.back()
  }

  async function load(selectedId) {
    const token=++request
    const scroll=list.scrollTop
    entries=[];actual=null;entriesLoaded=false
    if(!available()){render();return}
    render()
    status.textContent='正在读取…'
    try{
      if(view==='actual') {
        const data=await api('applicable-profiles',{scope:'project',...scope()})
        if(token!==request) return
        actual=data
      }else{
        const data=await api('list-profiles',{scope:layer.value,...scope()})
        if(token!==request) return
        entries=data.entries??[]
        entriesLoaded=true
      }
      render(selectedId)
      if(selectedId) list.scrollTop=scroll
    }catch(error){if(token===request){render();status.textContent=error.message}}
  }
  async function selectScope(chosen={}) {
    const token=++request
    const kind=layer.value
    byId('space-choice').hidden=kind==='personal'
    byId('project-choice').hidden=kind!=='project'
    byId('context-choice').hidden=kind!=='project'
    preview.hidden=kind!=='project'
    if (kind!=='project' && view==='actual') view='profiles'
    project.disabled=context.disabled=true
    selectingScope=true
    entries=[]; actual=null; query.value=''; projects=[]
    render()
    try{
      if(kind!=='personal' && workspace.value){
        const data=await api('settings-projects',{workspace_id:workspace.value})
        if(token!==request) return
        projects=data.items
      }
      setChoices(project,'选择项目',projects,'project_id',chosen.project)
      project.disabled=!projects.length
      let directories=[]
      if(kind==='project' && workspace.value && project.value){
        const data=await api('bindings',{workspace_id:workspace.value,project_id:project.value})
        if(token!==request) return
        directories=data.items.filter(item=>item.status==='local_valid')
      }
      setChoices(context,'整个项目',directories,'context_id',chosen.context)
      if (!chosen.context) context.value=''
      context.disabled=!directories.length
      selectingScope=false
      await load()
    }catch(error){
      if(token===request){
        selectingScope=false
        render()
        status.textContent=error.message
      }
    }
  }
  async function mutate(control,operation,payload,id,feedback) {
    const token=request
    control.disabled=true
    feedback.textContent=''
    try {
      await api(operation,payload,true)
      if(token===request) await load(id)
    }catch(error){if(token===request && feedback.isConnected)feedback.textContent=error.message}
    finally{control.disabled=false}
  }
  function toggleReference(control,item,enabled,feedback) {
    const updating=item.selected || item.selected_snapshot
    const change={enabled,confirmation_ref:'用户在画像管理中'+(enabled?'选用来源':'取消选用')}
    const payload=updating ? {...change,profile_id:item.profile_id,expected_revision:item.revision}
      : {...scope(),...change,layer:layer.value,source_type:'memory',source_id:item.id,expected_revision:item.source.revision}
    return mutate(control,updating?'update-profile':'create-profile',payload,item.id,feedback)
  }
  function editor(item,focus=true) {
    const atScope=scope(), atLayer=layer.value
    const form=byId('profile-editor').content.firstElementChild.cloneNode(true)
    const target=form.elements.namedItem('target_scope'), targets=form.elements.namedItem('targets')
    form.querySelector('h2').textContent=item?'编辑画像':'新建文本画像'
    form.elements.namedItem('title').value=item?.title??''
    form.elements.namedItem('text').value=item?.definition??''
    if(atLayer==='workspace'){
      form.querySelector('[data-target]').hidden=false
      target.value=item?.target_scope??'all_projects'
      for(const row of projects) targets.add(new Option(row.name,row.project_id,false,item?.targets?.includes(row.project_id)))
      const setTarget=()=>{form.querySelector('[data-projects]').hidden=target.value!=='selected_projects'}
      target.addEventListener('change',setTarget);setTarget()
    }
    form.querySelector('[data-cancel]').addEventListener('click',()=>{
      if(item) show(item)
      else {render(); if(layout.classList.contains('detail-open')) history.back()}
    })
    form.addEventListener('submit',async event=>{
      event.preventDefault()
      const submit=event.submitter
      const payload={title:form.elements.namedItem('title').value,text:form.elements.namedItem('text').value,
        enabled:submit.value==='enable'||Boolean(item?.selected)}
      if(atLayer==='workspace') Object.assign(payload,{target_scope:target.value,targets:[...targets.selectedOptions].map(o=>o.value)})
      Object.assign(payload,item?{profile_id:item.id,expected_revision:item.source.revision}:{source_type:'text',layer:atLayer,...atScope})
      submit.disabled=true
      try {
        const saved=await api(item?'update-profile':'create-profile',payload,true)
        if(form.isConnected){query.value=''; await load(saved.id)}
      }catch(error){form.querySelector('[data-error]').textContent=error.message}
      finally{submit.disabled=false}
    })
    clearDetail(form)
    if (focus) form.elements.namedItem('title').focus()
  }
  function switchView(next) {
    const selectedId=list.querySelector('[aria-current]')?.dataset.profileId
    view=next
    query.value=''
    void load(selectedId)
  }
  byId('new-text-profile').addEventListener('click',event=>{
    list.querySelector('[aria-current]')?.removeAttribute('aria-current')
    openMobileDetail(event.currentTarget)
    editor()
  })
  layer.addEventListener('change',()=>selectScope({project:project.value,context:context.value}))
  workspace.addEventListener('change',()=>selectScope())
  project.addEventListener('change',()=>selectScope({project:project.value}))
  context.addEventListener('change',()=>void load())
  query.addEventListener('input',()=>render())
  filters.addEventListener('click',event=>{
    const button=event.target.closest('button[data-filter]')
    if(!button || button.dataset.filter===filter)return
    filter=button.dataset.filter
    render(list.querySelector('[aria-current]')?.dataset.profileId)
    list.scrollTop=0
  })
  byId('profile-views').addEventListener('keydown',event=>{
    const tabs=views.filter(button=>!button.hidden)
    const index=tabs.indexOf(event.target)
    if(index<0) return
    const positions={ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}
    if(!Object.hasOwn(positions,event.key)) return
    event.preventDefault()
    const tab=tabs[positions[event.key]]
    tab.focus()
    tab.click()
  })
  for (const button of views) button.addEventListener('click',()=>{
    if(button.dataset.view!==view) switchView(button.dataset.view)
  })
  preview.addEventListener('click',()=>switchView(view==='actual'?'profiles':'actual'))
  function updateAiState() {
    let label, enabled=false
    if (modelSettings===undefined) label='AI 推荐状态读取中'
    else if (!modelSettings) label='AI 推荐状态未知'
    else if(modelSettings.features){
      enabled=available()&&modelSettings.features.profiles.effective
      label=!available()?'请选择画像范围':enabled?'AI 推荐已开启':modelSettings.features.profiles.enabled?'当前范围不可用':'AI 推荐已关闭'
    }
    else if (!modelSettings.enabled || !modelSettings.profiles) label='AI 推荐已关闭'
    else if (!available()) label='请选择画像范围'
    else {
      const {scopes}=modelSettings
      enabled=scopes.all || (layer.value==='personal' ? scopes.personal :
        scopes.workspaces.includes(workspace.value) || (layer.value==='project' &&
        scopes.projects.some(item=>item.workspace_id===workspace.value && item.project_id===project.value)))
      label=enabled?'AI 推荐已开启':'当前范围未启用'
    }
    aiState.toggleAttribute('data-enabled',enabled)
    if (aiState.textContent!==label) aiState.textContent=label
  }
  async function refreshAiSettings() {
    const token=++settingsRequest
    try {
      lastAiScope=JSON.stringify(aiScope())
      const settings=await api('inspection-model-settings',{features:true,...aiScope()})
      if (token===settingsRequest) modelSettings=settings
    } catch {
      if (token===settingsRequest) modelSettings=null
    }
    updateAiState()
  }
  void refreshAiSettings()
  window.addEventListener('focus',refreshAiSettings)
  if(Object.hasOwn(labels,start.get('layer'))) layer.value=start.get('layer')
  api('workspaces').then(spaces=>{
    setChoices(workspace,'选择空间',spaces.filter(item=>item.storage==='native'),'workspace_id',start.get('workspace'))
    return selectScope({project:start.get('project'),context:start.get('context')})
  }).catch(error=>{status.textContent=error.message})
})()
