// 设置页和功能链接共用同一份服务端策略。移动已有表单以保留事件和未提交的输入。
function setupAiControls({api,byId,text,report,bindWorkflowTabs,loadInspectionRuns}) {
  const labels={enhance:'知识描述增强',manual_description:'手动提取描述',capture_comparison:'入库比对',
    relations:'关系巡检',profiles:'画像推荐',project_upgrades:'项目升空间',personal_upgrades:'空间升个人',
    wiki_generate:'生成 Wiki',wiki_recall:'Wiki 辅助检索',wiki_inspect:'Wiki 巡检'};
  const reasons={paused:'已暂停',disabled:'已关闭',out_of_scope:'未授权',queue_disabled:'巡检未启动',
    wiki_disabled:'范围未启用',unconfigured:'未配置模型',recall_disabled:'通用召回未启用',budget:'额度不足'};
  const option=byId('ai-options'),container=byId('ai-options-body');
  const model=byId('ai-model-panel'),tasks=byId('inspection-task-options'),wiki=byId('ai-directories');
  const card=id=>byId(id).closest('section');
  byId('ai-summary-panel').prepend(card('model-usage-title'));
  model.prepend(card('inspection-model-title'));
  container.append(tasks,wiki);
  const policyControls=[];
  let state,sequence=0;
  function field(parent,key,label,number=false,feature=null) {
    const row=text('label','','toggle'),input=document.createElement('input');
    input.id='policy-'+(feature||key);
    input.type=number?'number':'checkbox';
    if(number){input.min=0;input.max=9999;input.required=true;}
    input.disabled=true;
    row.append(input,text('span',label));parent.append(row);
    policyControls.push({key,input,number,feature});
    input.onchange=async()=>{
      if(!input.reportValidity()){render();return;}
      input.disabled=true;
      const value=number?input.valueAsNumber:input.checked;
      const id=option.open?'ai-option-error':'ai-notice';
      report(id,'');
      try {
        const policy=feature?{limits:{[feature]:value}}:{[key]:value};
        await api('inspection-model-settings',{body:{policy}});
        await refresh();
      } catch(error){report(id,error.message,true);}
      finally{render();}
    };
  }
  field(byId('ai-policy'),'pause_all','暂停全部模型调用');
  field(byId('ai-policy'),'background','允许后台调用');
  field(byId('ai-policy'),'reserve','为主动请求预留每日次数',true);
  const limits=text('section','','card');
  limits.append(text('h2','每日功能限额'));
  for(const key of Object.keys(labels))if(key!=='enhance')field(limits,'limits',labels[key],true,key);
  model.append(limits);
  const description=text('section','','card');
  description.append(text('h2','知识描述增强'),text('p','本地规则先生成，人工修改优先。启用后，模型会收到授权范围内的标题和最多 3000 字正文或归档摘要。默认仅处理新内容，开启存量前请核对范围和用量。可核验的摘录、明示别名和保留完整标题的问法可自动采用。其余建议由管理员审核。','muted'));
  for(const [id,label] of Object.entries({enhance:'后台增强',enhance_memory:'正式记忆',enhance_profiles:'文本画像',
      enhance_archives:'归档摘要',enhance_backlog:'处理已有内容',enhance_feedback:'优先处理检索缺口'}))field(description,id,label);
  field(description,'enhance_limit','每日增强上限',true);
  container.append(description);
  const rows={};
  for(const [title,keys] of [['记忆收录',['capture_comparison','enhance','manual_description']],
      ['记忆巡检',['relations','profiles','project_upgrades','personal_upgrades']],
      ['AI Wiki',['wiki_generate','wiki_recall','wiki_inspect']]]){
    const group=text('section','','card');
    group.append(text('h2',title));
    for(const key of keys){
      const row=text('div','','ai-feature'),button=text('button','设置'),status=text('span','正在读取','muted');
      button.id='open-'+key;button.setAttribute('aria-label',labels[key]+'设置');
      button.onclick=()=>open(key);
      rows[key]=status;
      row.append(text('strong',labels[key]),status,button);group.append(row);
    }
    byId('ai-functions').append(group);
  }
  function open(key){
    if(!Object.hasOwn(labels,key))return;
    if(key==='manual_description'){byId('ai-model-tab').click();byId('policy-manual_description').focus();return;}
    byId('ai-option-name').textContent=labels[key]+'设置';
    report('ai-option-error','');
    wiki.hidden=!key.startsWith('wiki_');
    description.hidden=key!=='enhance';
    tasks.hidden=!wiki.hidden||!description.hidden;
    card('inspection-capture-title').hidden=key!=='capture_comparison';
    card('relation-maintenance-title').hidden=key==='capture_comparison';
    if(!wiki.hidden)byId('directory-'+key.slice(5)+'-tab').click();
    if(!tasks.hidden)byId(key==='relations'?'memory-rules-tab':'memory-model-tab').click();
    if(!option.open)option.showModal();
    option.scrollTop=0;
  }
  byId('ai-options-close').onclick=()=>option.close();
  option.addEventListener('close',()=>void refresh());
  function render(){
    if(!state)return;
    for(const {input,key,number,feature} of policyControls){
      if(input===document.activeElement&&!input.disabled)continue;
      input.disabled=key==='enhance'&&!state.model_configured;
      if(number)input.value=feature?state.policy.limits[feature]??0:state.policy[key];
      else input.checked=state.policy[key];
    }
    for(const [key,value] of Object.entries(state.features)){
      if(!rows[key])continue;
      rows[key].className=value.effective?'active':'muted';
      rows[key].textContent=(value.effective?'可用':reasons[value.reason]||'不可用')+' · 今日 '+(usage[key]||0)+' 次';
    }
  }
  let usage={};
  async function refresh(counts){
    const n=++sequence;
    if(counts)usage=counts;
    try{
      const value=await api('inspection-model-settings',{query:{features:true}});
      if(sequence===n){state=value;render();}
    }catch(error){report('ai-notice',error.message,true);}
  }
  bindWorkflowTabs('ai-tabs');
  // 将同一组记录控件在页签与原来的快捷抽屉之间切换。
  const drawer=byId('runs-drawer'),history=byId('ai-history-panel');
  function place(inTab){
    const dest=inTab?history:drawer;
    dest.append(...(inTab?drawer:history).children);
    byId('runs-close').hidden=inTab;
  }
  const showHistory=()=>{if(!history.hidden&&!drawer.open){place(true);void loadInspectionRuns();}};
  byId('ai-tabs').addEventListener('click',showHistory);
  byId('ai-tabs').addEventListener('keydown',showHistory);
  drawer.addEventListener('close',showHistory);
  return {open,refresh,moveRuns:()=>place(false)};
}
