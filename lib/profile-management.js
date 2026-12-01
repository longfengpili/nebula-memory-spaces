(() => {
  const byId = id => document.getElementById(id)
  const layer = byId('profile-layer'), workspace = byId('profile-workspace')
  const project = byId('profile-project'), context = byId('profile-context')
  const query = byId('profile-query'), list = byId('profile-list'), detail = byId('profile-detail')
  const add = byId('profile-new'), fromMemory = byId('profile-from-memory'), preview = byId('profile-preview')
  const status = byId('profile-status')
  const labels = {personal:'个人画像',workspace:'空间画像',project:'项目画像'}
  const start = new URLSearchParams(location.search)
  let entries = [], projects = [], actual, current, replacement, view = 'profiles', request = 0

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
  async function api(operation,args={},write=false) {
    const response = await fetch(nebulaMemoryRequest(operation,args,write),write?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),cache:'no-store'
    }:{cache:'no-store'})
    const data = await response.json()
    if (!response.ok) throw Error(data.error || '画像服务暂不可用')
    return data
  }
  function scope() {
    if (layer.value==='personal') return {}
    if (layer.value==='workspace') return {workspace_id:workspace.value}
    return {workspace_id:workspace.value,project_id:project.value,context_id:context.value}
  }
  function available() {
    return layer.value==='personal' || workspace.value &&
      (layer.value==='workspace' || project.value && context.value)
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
  const stateLabel = item => ({stale:'待复核',ineligible:'不可选用',conflict:'口径冲突'})[item.state] ??
    (item.selected?'已启用':item.authored?'未启用':'可选用')
  const title = item => item.title || item.path || '画像'
  function targetLabel(item) {
    return {all_projects:'全部项目',all_products:'全部产品'}[item.target_scope] ??
      (item.targets?.length ? item.targets.map(id=>projects.find(row=>row.project_id===id)?.name ?? id).join('、') : item.scope)
  }
  function show(item,readonly=false) {
    current=item
    detail.replaceChildren(element('h2',title(item)))
    const meta=[labels[item.profile_kind],readonly?'本次加载':stateLabel(item),
      item.authored?'独立画像':'引用记忆',targetLabel(item)].filter(Boolean).join(' · ')
    detail.append(element('p',meta,'muted'),textBody(item.definition))
    if (!item.authored && item.source?.id) {
      const link=element('a','打开来源原文')
      link.href='/memories?' + new URLSearchParams({memory:item.source.id})
      detail.append(link)
    }
    if(item.applicability?.reason) detail.append(element('p',item.applicability.reason,'muted'))
    if(item.source?.selection?.confirmation_ref) detail.append(element('p',item.source.selection.confirmation_ref,'muted'))
    if(readonly) return
    const buttons=element('div',null,'actions')
    if(item.authored){
      buttons.append(action('编辑',()=>editor(item)),action(item.selected?'停用':'启用',async event=>{
        await mutate(event.currentTarget,'update-authored-profile',{
          profile_id:item.id,enabled:!item.selected,expected_revision:item.source.revision,
        })
      }))
      const history=element('details'), summary=element('summary','修订记录'), revisions=element('div')
      history.append(summary,revisions)
      history.addEventListener('toggle',async()=>{
        if(!history.open || revisions.childElementCount) return
        try {
          const data=await api('authored-profile-revisions',{profile_id:item.id})
          for(const row of data.revisions){
            const section=element('section',null,'revision')
            section.append(element('h3',[row.current?'当前版本':'历史版本',row.title,
              row.at?new Date(row.at).toLocaleString('zh-CN'):''].filter(Boolean).join(' · ')),textBody(row.text))
            revisions.append(section)
          }
        }catch(error){revisions.replaceChildren(element('p',error.message,'warning'))}
      })
      detail.append(buttons,history)
      return
    }
    if(item.selected) {
      buttons.append(action('取消选用',event=>toggleReference(event.currentTarget,item,false)))
      buttons.append(action('更换来源',()=>{
        replacement=item
        view='sources'
        query.value=''
        render()
      }))
    }
    if(item.state==='eligible' && !item.selected || item.state==='stale' && item.source?.revision){
      const caption=replacement?'确认更换来源':item.selected?'重新确认':'选用画像'
      buttons.append(action(caption,event=>toggleReference(event.currentTarget,item,true)))
    }
    if(layer.value==='workspace' && !item.authored && !item.selected && !item.source?.id) buttons.hidden=true
    detail.append(buttons)
  }
  function render() {
    fromMemory.setAttribute('aria-pressed',String(view==='sources'))
    preview.setAttribute('aria-pressed',String(view==='actual'))
    add.disabled=!available() || view==='actual'
    fromMemory.disabled=preview.disabled=!available()
    list.replaceChildren()
    current=null
    const key=query.value.trim().toLocaleLowerCase()
    const append=(items,heading)=>{
      const filtered=items.filter(item=>!key || [item.title,item.definition].some(value=>value?.toLocaleLowerCase().includes(key)))
      if(heading && filtered.length) list.append(element('li',heading,'muted'))
      for(const item of filtered){
        const li=element('li')
        const button=action(title(item),()=>{
          for(const selected of list.querySelectorAll('[aria-current]')) selected.removeAttribute('aria-current')
          button.setAttribute('aria-current','true')
          show(item,view==='actual')
        })
        button.append(element('small',view==='actual'?(item.authored?'独立画像':'引用记忆'):stateLabel(item)))
        li.append(button)
        list.append(li)
      }
    }
    if(view==='actual'){
      for(const [kind,label] of Object.entries(labels)) append(actual?.[kind]??[],label)
      const summary=Object.entries(labels).map(([kind,label])=>label+' '+(actual?.[kind]?.length??0)+' 条').join(' · ')
      detail.replaceChildren(element('h2','实际加载'),element('p',summary,'muted'))
      for(const issue of actual?.conflicts??[]){
        detail.append(element('h3','口径冲突 · '+issue.concept_key,'warning'))
        for(const variant of issue.variants??[]) detail.append(element('p',title(variant)),textBody(variant.definition))
      }
    }else{
      append(entries.filter(item=>view==='sources'?!item.authored&&!item.selected:item.authored||item.selected))
      detail.replaceChildren(element('p',replacement?'选择新的来源，替换「'+title(replacement)+'」。':'选择画像查看详情，或新增画像。','muted'))
      if(replacement) detail.append(action('取消更换',()=>{replacement=null;view='profiles';render()}))
    }
    status.textContent=list.children.length?'':available()?'当前范围没有符合条件的条目。':'请选择画像范围。'
    if(view==='sources' && !list.children.length && layer.value==='workspace' && !key){
      const link=element('a','查看空间候选')
      link.href='/memory-reviews?' + new URLSearchParams({workspace:workspace.value,kind:'company'})
      detail.append(link)
    }
  }
  async function load() {
    const token=++request
    entries=[];actual=null
    if(!available()){render();return}
    status.textContent='正在读取…'
    try{
      if(view==='actual') {
        const data=await api('analysis-profile',scope())
        if(token!==request) return
        actual=data
      }else{
        const operation={personal:'personal-profile',workspace:'workspace-profile',project:'profile'}[layer.value]
        const data=await api(operation,{...scope(),manage:true})
        if(token!==request) return
        entries=data.entries??[]
      }
      render()
    }catch(error){if(token===request){render();status.textContent=error.message}}
  }
  async function selectScope(chosen={}) {
    const token=++request
    const kind=layer.value
    byId('space-choice').hidden=kind==='personal'
    byId('project-choice').hidden=kind!=='project'
    byId('context-choice').hidden=kind!=='project'
    fromMemory.hidden=kind==='personal'
    preview.hidden=kind!=='project'
    add.disabled=fromMemory.disabled=preview.disabled=true
    project.disabled=context.disabled=true
    entries=[]; actual=null; replacement=null; view='profiles'; query.value=''
    list.replaceChildren()
    detail.replaceChildren(element('p','选择画像查看详情，或新增画像。','muted'))
    projects=[]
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
        const data=await api('settings-directories',{workspace_id:workspace.value,project_id:project.value})
        if(token!==request) return
        directories=data.items.filter(item=>item.status==='local_valid')
      }
      setChoices(context,'选择目录上下文',directories,'context_id',chosen.context)
      context.disabled=!directories.length
      await load()
    }catch(error){if(token===request) status.textContent=error.message}
  }
  async function mutate(control,operation,payload) {
    const token=request
    control.disabled=true
    try {
      await api(operation,payload,true)
      if(token===request){replacement=null;view='profiles';await load()}
    }catch(error){if(token===request)status.textContent=error.message}
    finally{control.disabled=false}
  }
  function toggleReference(control,item,enabled) {
    const isProject=layer.value==='project'
    const payload={...scope(),enabled,confirmation_ref:'用户在画像管理中'+(enabled?'选用来源':'取消选用')}
    Object.assign(payload,isProject?{path:item.path}:{id:item.id})
    if(enabled) payload.expected_revision=item.source?.revision
    if(enabled && replacement) Object.assign(payload,isProject?{replace_path:replacement.path}:{replace_id:replacement.id})
    return mutate(control,isProject?'set-project-profile':'set-workspace-profile',payload)
  }
  function editor(item) {
    const atScope=scope(), atLayer=layer.value
    const form=byId('profile-editor').content.firstElementChild.cloneNode(true)
    const target=form.elements.namedItem('target_scope'), targets=form.elements.namedItem('targets')
    form.querySelector('h2').textContent=item?'编辑画像':'新增画像'
    form.elements.namedItem('title').value=item?.title??''
    form.elements.namedItem('text').value=item?.definition??''
    if(atLayer==='workspace'){
      form.querySelector('[data-target]').hidden=false
      target.value=item?.target_scope??'all_projects'
      for(const row of projects) targets.add(new Option(row.name,row.project_id,false,item?.targets?.includes(row.project_id)))
      const setTarget=()=>{form.querySelector('[data-projects]').hidden=target.value!=='selected_projects'}
      target.addEventListener('change',setTarget);setTarget()
    }
    form.querySelector('[data-cancel]').addEventListener('click',()=>item?show(item):render())
    form.addEventListener('submit',async event=>{
      event.preventDefault()
      const submit=event.submitter
      const payload={title:form.elements.namedItem('title').value,text:form.elements.namedItem('text').value,
        enabled:submit.value==='enable'||Boolean(item?.selected)}
      if(atLayer==='workspace') Object.assign(payload,{target_scope:target.value,targets:[...targets.selectedOptions].map(o=>o.value)})
      Object.assign(payload,item?{profile_id:item.id,expected_revision:item.source.revision}:{layer:atLayer,...atScope})
      submit.disabled=true
      try {
        await api(item?'update-authored-profile':'create-authored-profile',payload,true)
        if(form.isConnected){view='profiles'; await load()}
      }catch(error){form.querySelector('[data-error]').textContent=error.message}
      finally{submit.disabled=false}
    })
    detail.replaceChildren(form)
    form.elements.namedItem('title').focus()
  }
  layer.addEventListener('change',()=>selectScope({project:project.value,context:context.value}))
  workspace.addEventListener('change',()=>selectScope())
  project.addEventListener('change',()=>selectScope({project:project.value}))
  context.addEventListener('change',()=>{replacement=null;void load()})
  query.addEventListener('input',()=>render())
  fromMemory.addEventListener('click',()=>{view=view==='sources'?'profiles':'sources';replacement=null;query.value='';void load()})
  preview.addEventListener('click',()=>{view=view==='actual'?'profiles':'actual';query.value='';void load()})
  add.addEventListener('click',()=>editor())
  if(Object.hasOwn(labels,start.get('layer'))) layer.value=start.get('layer')
  api('workspaces').then(spaces=>{
    setChoices(workspace,'选择空间',spaces.filter(item=>item.storage==='native'),'workspace_id',start.get('workspace'))
    return selectScope({project:start.get('project'),context:start.get('context')})
  }).catch(error=>{status.textContent=error.message})
})()
