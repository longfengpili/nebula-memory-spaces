function aiFeatureButton(key,label,scope=()=>({}),onClose=()=>{}){
  const node=(tag,value)=>Object.assign(document.createElement(tag),{textContent:value})
  const button=node('button',label)
  button.type='button'
  button.setAttribute('aria-haspopup','dialog')
  button.onclick=()=>{
    const panel=document.createElement('dialog')
    panel.className='feature-config'
    const close=node('button','关闭'),message=node('p','正在读取…')
    const more=node('a','打开 AI 设置')
    more.target='_blank';more.rel='noopener';more.href='/memory-settings#ai-'+key
    panel.setAttribute('aria-label',label)
    close.onclick=()=>panel.close()
    panel.onclose=()=>{panel.remove();onClose()}
    message.setAttribute('role','status')
    const content=document.createElement('div')
    panel.append(close,node('h2',label),message,content,more)
    document.body.append(panel)
    panel.showModal()
    const selected=scope()
    const args={features:true}
    if(selected.layer==='personal')args.layer='personal'
    else if(selected.workspace_id&&selected.workspace_id!=='*'){
      args.workspace_id=selected.workspace_id
      if(selected.project_id)args.project_id=selected.project_id
    }
    async function request(body){
      const op='inspection-model-settings'
      const response=await fetch(nebulaMemoryRequest(op,body||args,!!body),body?{
        method:nebulaMemoryMethod(op,true),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
      }:{cache:'no-store'})
      const data=await response.json()
      if(!response.ok)throw Error(data.error||'无权查看设置')
      return data.result??data
    }
    async function load(){
      try{
        const {features,policy}=await request()
        const state=features[key]
        const reasons={disabled:'已关闭',unconfigured:'模型未配置',paused:'已暂停',budget:'额度不足',
          out_of_scope:'当前范围未授权',queue_disabled:'后台巡检未开启',wiki_disabled:'当前范围未启用 Wiki',recall_disabled:'通用召回未启用'}
        message.textContent=(args.project_id?'当前项目':args.workspace_id?'当前空间':args.layer?'个人':'全局')+' · '+(state.effective?'可用':reasons[state.reason]||'不可用')
        content.replaceChildren()
        if(!state.effective)return
        const input=document.createElement('input')
        Object.assign(input,{type:'number',required:true,min:0,max:9999,value:key==='enhance'?policy.enhance_limit:policy.limits[key]??0})
        const limit=node('label','此功能的全局每日上限（0 跟随总额度）')
        limit.append(input)
        content.append(limit,node('p','调整会影响所有授权范围。范围授权只能在模型设置中修改。'))
        input.onchange=async()=>{
          if(!input.reportValidity())return
          input.disabled=true
          try{await request({policy:key==='enhance'?{enhance_limit:input.valueAsNumber}:{limits:{[key]:input.valueAsNumber}}});await load()}
          catch(e){input.disabled=false;message.textContent=e.message}
        }
      }catch(e){message.textContent=e.message}
    }
    void load()
  }
  return button
}
