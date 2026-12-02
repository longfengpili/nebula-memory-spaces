(() => {
  const byId = id => document.getElementById(id)

  const layout=byId('profile-content'), back=layout.querySelector('.mobile-back')
  let listScroll=0,selectedRow
  function openMobileDetail(row) {
    if(!matchMedia('(max-width:650px)').matches) return
    listScroll=byId('profile-list').scrollTop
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
      target?.focus({preventScroll:true})
      byId('profile-list').scrollTop=listScroll
    }
  })
  const layer = byId('profile-layer'), workspace = byId('profile-workspace')
  const project = byId('profile-project'), context = byId('profile-context')
  const query = byId('profile-query'), list = byId('profile-list'), detail = byId('profile-detail')
  const status = byId('profile-status'), preview = byId('profile-preview')
  const recommend = byId('queue-profile-recommendations'), recommendationStatus = byId('profile-recommendation-status')
  let queuingRecommendation = false
  const views = [...byId('profile-views').querySelectorAll('[data-view]')]
  const labels = {personal:'个人画像',workspace:'空间画像',project:'项目画像'}
  const viewLabels = {profiles:'已有画像',text:'文本画像',sources:'记忆选用',actual:'实际加载'}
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
      (item.selected?'已启用':item.authored?'未启用':'可选用')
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
    let versions
    const historyUI=createMemoryRevisionView(body,async (_,args,signal)=>{
      if (!versions) {
        const {revisions}=await api('profile-revisions',{profile_id:item.id},false,signal)
        versions=revisions.map((row,index)=>({
          entry:item.id,track:'profile',version:revisions.length-index,
          kind:index===revisions.length-1?'published':'updated',changed_at:row.at,
          snapshot:{title:row.title,body:row.text,target_scope:row.target_scope,targets:row.targets}
        }))
      }
      if (args.version===undefined) return {supported:true,revisions:versions}
      const index=versions.findIndex(row=>row.version===args.version)
      return {revision:versions[index],previous:versions[index+1]}
    })
    historyUI.reset(item,controller.signal)
    history.addEventListener('toggle',()=>{if(history.open) void historyUI.load()})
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
      kind:'updated',
      snapshot:{title:item.title,body:item.definition,scope:item.scope,versions:item.source.versions,
        target_scope:item.target_scope,targets:item.targets,validity:item.validity}
    },{kind:'published',changed_at:saved.at,snapshot:saved}, {headings:['来源最新版','原选用版本']})
    history.open=true
  }
  function show(item,readonly=false) {
    clearDetail()
    const buttons=element('div',null,'actions')
    const feedback=element('p',null,'warning')
    feedback.setAttribute('role','alert')
    const referenceView=view==='sources' && item.source?.id
    const meta=[labels[item.profile_kind],readonly?'本次加载':stateLabel(item),
      item.authored?'独立画像':'引用记忆',targetLabel(item)].filter(Boolean).join(' · ')
    if (!referenceView) {
      detail.append(element('h2',title(item)),element('p',meta,'muted'))
      detail.append(textBody((item.state==='stale' || !item.selected) && item.selected_snapshot?.body !== undefined
        ? item.selected_snapshot.body : item.definition))
      if (!item.authored && item.source?.id) {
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
    if(item.authored){
      buttons.append(action('编辑',()=>editor(item)),action(item.selected?'停用':'启用',event=>
        mutate(event.currentTarget,'update-profile',{
          profile_id:item.id,enabled:!item.selected,expected_revision:item.source.revision
        },item.id,feedback)))
      detail.append(buttons,feedback)
      showAuthoredHistory(item)
      return
    }
    if(item.selected) buttons.append(action('取消选用',event=>toggleReference(event.currentTarget,item,false,feedback)))
    const canSelect=item.source?.revision && (item.state==='eligible' && !item.selected || item.state==='stale')
    if(canSelect) buttons.append(action(item.selected?'重新确认新版':'选用为画像',event=>
      toggleReference(event.currentTarget,item,true,feedback)))
    detail.append(buttons,feedback)
    showSelectedSnapshot(item)
    if (item.selected || item.selected_snapshot) {
      const {history,body}=comparisonPanel('选用记录')
      history.addEventListener('toggle',async ()=>{
        if (!history.open || body.childElementCount) return
        try {
          const {revisions}=await api('profile-revisions',{profile_id:item.profile_id})
          if (!history.isConnected) return
          for (const version of revisions) {
            body.append(element('h3',version.enabled?'已选用':'已取消选用'))
            if (version.at) body.append(element('p',formatNebulaTime(version.at,true),'muted'))
            if (version.text) body.append(textBody(version.text))
          }
        } catch(error) { if (history.isConnected) body.textContent=error.message }
      })
    }
    if(referenceView) void memoryDetail.open({...item,id:item.source.id})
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
    recommend.disabled=queuingRecommendation || !available()
    const writing=view==='text'
    byId('new-text-profile').hidden=!writing
    byId('new-text-profile').disabled=!available() || !entriesLoaded
    byId('list-title').textContent=viewLabels[view]
    list.setAttribute('aria-label',view==='sources'?'来源记忆':'画像条目')
    list.replaceChildren()
    status.textContent=''
    clearDetail()
    const key=query.value.trim().toLocaleLowerCase()
    let selectedButton
    const append=(items,heading)=>{
      const filtered=items.filter(item=>!key || [item.title,item.definition,item.selected_snapshot?.body]
        .some(value=>value?.toLocaleLowerCase().includes(key)))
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
        button.append(element('small',view==='actual'?(item.authored?'独立画像':'引用记忆'):stateLabel(item)))
        li.append(button)
        list.append(li)
      }
    }
    if(view==='actual'){
      for(const [kind,label] of Object.entries(labels)) append(actual?.[kind]??[],label)
      const summary=Object.entries(labels).map(([kind,label])=>label+' '+(actual?.[kind]?.length??0)+' 条').join(' · ')
      detail.append(element('h2','实际加载'),element('p',summary,'muted'))
      for(const issue of actual?.conflicts??[]){
        detail.append(element('h3','口径冲突 · '+issue.concept_key,'warning'))
        for(const variant of issue.variants??[]) detail.append(element('p',title(variant)),textBody(variant.definition))
      }
    }else{
      const sources=view==='sources'
      append(entries.filter(item=>writing?item.authored:sources?!item.authored&&Boolean(item.source?.id):item.authored||item.selected||item.selected_snapshot))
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
  }

  async function load(selectedId) {
    const token=++request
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
    }catch(error){if(token===request){render();status.textContent=error.message}}
  }
  async function selectScope(chosen={}) {
    const token=++request
    const kind=layer.value
    byId('space-choice').hidden=kind==='personal'
    byId('project-choice').hidden=kind!=='project'
    byId('context-choice').hidden=kind!=='project'
    preview.hidden=kind!=='project'
    recommend.hidden=false
    recommendationStatus.hidden=true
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
  context.addEventListener('change',()=>{recommendationStatus.hidden=true;void load()})
  query.addEventListener('input',()=>render())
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
  recommend.addEventListener('click',async()=>{
    const recommendationScope=()=>{
      const {context_id,...target}=scope()
      return {...target,scope:layer.value}
    }
    const selectedScope=recommendationScope()
    const contextKey=JSON.stringify(selectedScope)
    const current=()=>JSON.stringify(recommendationScope())===contextKey
    queuingRecommendation=true
    recommend.disabled=true
    recommendationStatus.hidden=false
    recommendationStatus.textContent='正在排队…'
    try {
      const {queued}=await api('create-inspection-run',{...selectedScope,task_type:'recommend_profile'},true)
      if (!current()) return
      recommendationStatus.textContent=queued ? '已排队 '+queued+' 项，等待巡检 Agent 处理。' : '当前范围没有新的推荐任务。'
      const link=element('a','查看画像推荐')
      const filter = new URLSearchParams({kind:'profile'})
      if (selectedScope.workspace_id) filter.set('workspace',selectedScope.workspace_id)
      if (selectedScope.project_id) filter.set('project',selectedScope.project_id)
      link.href='/memory-reviews?'+filter
      recommendationStatus.append(link)
    } catch(error) {
      if (current()) recommendationStatus.textContent=error.message
    } finally {
      queuingRecommendation=false
      recommend.disabled=!available()
    }
  })
  if(Object.hasOwn(labels,start.get('layer'))) layer.value=start.get('layer')
  api('workspaces').then(spaces=>{
    setChoices(workspace,'选择空间',spaces.filter(item=>item.storage==='native'),'workspace_id',start.get('workspace'))
    return selectScope({project:start.get('project'),context:start.get('context')})
  }).catch(error=>{status.textContent=error.message})
})()
