'use strict';

function formatNebulaTime(value, includeYear = false) {
  if (value == null || value === '') return '';
  // 日期字段没有时分，直接保留原有精度，避免时区换算改变日期。
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return includeYear || Number(value.slice(0, 4)) !== new Date().getFullYear() ? value : value.slice(5);
  }
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return '';
  const year = time.getFullYear();
  const prefix = includeYear || year !== new Date().getFullYear() ? year + '-' : '';
  const twoDigits = part => String(part).padStart(2, '0');
  return prefix + twoDigits(time.getMonth() + 1) + '-' + twoDigits(time.getDate()) +
    ' ' + twoDigits(time.getHours()) + ':' + twoDigits(time.getMinutes());
}

function renderArchiveFiles(target, data, fallbackId) {
  target.replaceChildren();
  const id = data.archive_id ?? fallbackId;
  if (!id || !data.files?.length) return;
  const heading = document.createElement('h3');
  heading.textContent = data.source_kind === 'chat_summary' ? '原始对话与截图（下载）' : '已保存的原始文件';
  const list = document.createElement('ul');
  for (const file of data.files) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = archiveFileUrl(id, file.index);
    link.textContent = file.name;
    link.download = file.name.split('/').at(-1);
    row.append(link);
    list.append(row);
  }
  target.append(heading, list);
}

function describeMemoryItem(item) {
  const category = NebulaGalaxy.categoryLabels[NebulaGalaxy.memoryCategory(item)] ?? '记忆';
  const subtype = { chat_summary:'聊天总结', published_wiki:'知识条目' }[item.source_kind] ??
    (item.level === 'personal' ? '个人方法' : undefined);
  const pending = item.source_status === 'pending' ? '旧库待处理' : undefined;
  return [...new Set([category, subtype, item.workspace, item.project_name, pending].filter(Boolean))].join(' · ');
}

const memoryPublicationLabels = {
  automatic_delivery: ['交付核验后自动收录', '通过交付授权和证据核验后，星域自动发布了这条记忆。'],
  conflict_review: ['用户确认冲突后收录', '用户在记忆审核中处理口径冲突，选择并存或替代后发布。'],
  profile_conversion: ['由同层画像转入', '发布时保留来源画像及当时的修订。']
};
const memoryReviewLabels = {
  self_checked: ['已自检，未独立审核', '原分析 Agent 已自检，当前结果版本尚无独立复核通过记录。'],
  independent_reviewed: ['独立复核通过', '独立审核者已复核对应版本的结果并给出通过结论。']
};

function memoryStatusTag(kind, title, [label, description]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'memory-status-tag';
  button.dataset.kind = kind;
  button.textContent = label;
  button.setAttribute('aria-label', title + '：' + label);

  const tip = document.createElement('span');
  tip.id = 'memory-status-tip-' + kind;
  tip.className = 'memory-status-tip';
  tip.popover = 'auto';
  tip.setAttribute('role', 'tooltip');
  tip.textContent = title + '。' + description;
  button.setAttribute('aria-describedby', tip.id);

  let dismissTimer;
  const keepOpen = () => clearTimeout(dismissTimer);
  function show() {
    keepOpen();
    if (!tip.matches(':popover-open')) tip.showPopover({source:button});
    const anchor = button.getBoundingClientRect();
    tip.style.left = Math.max(12, Math.min(anchor.left, document.documentElement.clientWidth - tip.offsetWidth - 12)) + 'px';
    tip.style.top = (anchor.bottom + tip.offsetHeight + 18 <= window.innerHeight
      ? anchor.bottom + 6 : Math.max(12, anchor.top - tip.offsetHeight - 6)) + 'px';
  }
  function dismissWhenUnfocused() {
    keepOpen();
    dismissTimer = setTimeout(() => {
      if (!button.matches(':hover,:focus-visible') && !tip.matches(':hover')) tip.hidePopover();
    }, 150);
  }
  button.addEventListener('click', show);
  button.addEventListener('focus', () => { if (button.matches(':focus-visible')) show(); });
  button.addEventListener('blur', dismissWhenUnfocused);
  button.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') show(); });
  button.addEventListener('pointerleave', dismissWhenUnfocused);
  tip.addEventListener('pointerenter', keepOpen);
  tip.addEventListener('pointerleave', dismissWhenUnfocused);
  const tag = document.createDocumentFragment();
  tag.append(button, tip);
  return tag;
}

const knowledgeLabels={domains:'领域',knowledge_types:'用途',entities:'实体',expressions:'检索表达',synonyms:'同义表达',questions:'常见问法',conditions:'适用限制'}
function knowledgeFields(payload,{onlyFilled=false}={}){
  const list=document.createElement('dl')
  list.className='knowledge-fields'
  for(const [key,name] of Object.entries(knowledgeLabels)){
    if(onlyFilled&&!payload[key]?.length)continue
    const term=document.createElement('dt'),value=document.createElement('dd')
    term.textContent=name
    value.textContent=(payload[key]??[]).join('、') || '—'
    value.title=value.textContent
    list.append(term,value)
  }
  return list
}

function createMemoryDetail({ getCatalog, refreshCatalog, onOpen, onClose }) {
  const byId = id => document.getElementById(id);
  const detailDialog = byId('detail');
  const inline = detailDialog.hasAttribute('data-inline');
  byId('memory-manual').hidden = inline;
  let request, editTarget, editDraft;
  const editDialog = byId('memory-edit');
  const editForm = byId('memory-edit-form');
  const editPreview = byId('memory-edit-preview');
  const editConfirm = byId('memory-edit-confirm');
  const editStatus = byId('memory-edit-status');
  const editReview = byId('memory-edit-review-link');
  const publishButton = byId('memory-edit-publish');
  const closeEditor = byId('memory-edit-close');
  const previewRevision = createMemoryRevisionView(editPreview);
  let proposed;

  function editStage(stage) {
    editForm.hidden = stage!=='form';
    editPreview.hidden = editConfirm.hidden = stage!=='preview';
    editReview.hidden = stage!=='pending';
    editStatus.textContent = '';
  }

  byId('edit-memory').addEventListener('click',()=>{
    if (!editDraft) return;
    editForm.reset();
    for (const key of ['title','scope','body']) editForm.elements[key].value=editDraft.snapshot[key] ?? '';
    previewRevision.reset(editTarget,request.signal);
    editStage('form');
    editDialog.showModal();
    editForm.elements.title.focus();
  });

  closeEditor.addEventListener('click',()=>editDialog.close());
  editDialog.addEventListener('cancel',event=>{ if(publishButton.disabled) event.preventDefault(); });
  byId('memory-edit-back').addEventListener('click',()=>{ editStage('form'); editForm.elements.title.focus(); });
  editForm.addEventListener('submit',event=>{
    event.preventDefault();
    const fields = Object.fromEntries([...new FormData(editForm)].map(([key,value])=>[key,value.trim()]));
    if (!fields.title || !fields.scope || !fields.body || !fields.reason) {
      editStatus.textContent='请填写标题、适用范围、正文和修订原因。';
      return;
    }
    const previous = editDraft.snapshot;
    if (['title','scope','body'].every(key=>previous[key]===fields[key])) {
      editStatus.textContent='请先修改记忆内容。';
      return;
    }
    proposed = {id:editTarget.id,expected_revision:editDraft.expected_revision,...fields};
    previewRevision.show({snapshot:{...previous,...fields,manual_revision:{evidence:fields.evidence}},kind:'updated',reason:fields.reason},
      {snapshot:previous,kind:'published'},{headings:['拟发布版本','当前版本']});
    editStage('preview');
    publishButton.focus();
  });
  publishButton.addEventListener('click',async ()=>{
    publishButton.disabled=closeEditor.disabled=byId('memory-edit-back').disabled=true;
    try {
      const response = await fetch(nebulaMemoryRequest('publish-memory-revision',proposed,true),{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(proposed)
      });
      const result=await response.json();
      if (!response.ok) throw new Error(result.error || '修订提交失败');
      if (result.status==='pending') {
        editStage('pending');
        editStatus.textContent='发现其他现行口径与本次修订冲突。当前版本继续生效，修订已送「记忆审核」。';
        return;
      }
      const next={...editTarget,title:proposed.title};
      editDialog.close();
      await openItem(next);
      void refreshCatalog().catch(()=>{});
    } catch (error) {
      editStatus.textContent=error.message;
    } finally {
      publishButton.disabled=closeEditor.disabled=byId('memory-edit-back').disabled=false;
    }
  });


  async function api(operation, args, signal) {
    const response = await fetch(nebulaMemoryRequest(operation, args), { cache:'no-store', signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || '记忆暂不可用');
    return body;
  }

  function showMergeOptions(item,signal) {
    const panel=document.createElement('details');
    const title=document.createElement('summary');
    title.textContent='合并等价记忆';
    const status=document.createElement('p');
    status.setAttribute('role','status');
    panel.append(title,status);
    panel.addEventListener('toggle',async ()=>{
      if (!panel.open) return;
      try {
        const {items}=await api('memory-merge',{id:item.id},signal);
        if (!items.length) { status.textContent='当前范围没有可合并的等价记忆。'; return; }
        const select=document.createElement('select');
        select.setAttribute('aria-label','选择要合并的记忆');
        for (const {id,title,context_id} of items) select.add(new Option(context_id ? `${title} · ${context_id}` : title,id));
        const submit=document.createElement('button');
        submit.type='button'; submit.textContent='提交合并审核';
        submit.addEventListener('click',async ()=>{
          submit.disabled=true;
          try {
            const response=await fetch(nebulaMemoryRequest('memory-merge',{id:item.id},true),{
              method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source_id:select.value}),signal});
            const result=await response.json();
            if (!response.ok) throw new Error(result.error);
            const link=document.createElement('a');
            link.href='/memory-reviews'; link.textContent='打开记忆审核';
            status.replaceChildren('已提交合并候选。',link);
          } catch (error) {
            if (!signal.aborted) status.textContent=error.message;
          } finally { submit.disabled=false; }
        });
        panel.append(select,submit);
      } catch (error) {
        if (!signal.aborted) status.textContent=error.message;
      }
    },{once:true});
    byId('detail-ref').append(panel);
  }

  function showDescription(item,state,signal,panel=byId('detail-description')){
    const standalone=panel.id==='description-edit-content'
    const header=document.createElement('header')
    const heading=document.createElement('h3')
    const toggle=document.createElement('button')
    toggle.type='button'
    const summary=document.createElement('div')
    const editor=document.createElement('div')
    editor.id=standalone?'description-edit-fields':'knowledge-editor'
    toggle.setAttribute('aria-controls',editor.id)
    function setEditing(editing){
      toggle.setAttribute('aria-expanded',String(editing))
      toggle.textContent=editing?'收起编辑':'编辑描述'
      editor.hidden=!editing
      summary.hidden=editing
    }
    toggle.onclick=()=>setEditing(editor.hidden)
    setEditing(false)
    const status=document.createElement('p')
    status.setAttribute('role','status')
    header.append(heading,aiFeatureButton('enhance','增强设置',()=>item),toggle)
    panel.replaceChildren(header,summary,editor,status)
    panel.hidden=false
    const inputs={},locks={}
    const versions=document.createElement('details')
    panel.append(versions)
    editor.append('多个值用顿号「、」分隔。')
    for(const [key,name] of Object.entries(knowledgeLabels)){
      const label=document.createElement('label')
      const field=document.createElement('textarea')
      field.rows=key==='domains'||key==='knowledge_types'?1:2
      inputs[key]=field
      const pin=document.createElement('input')
      pin.type='checkbox'
      pin.setAttribute('aria-label','锁定'+name)
      locks[key]=pin
      field.oninput=()=>{pin.checked=true}
      label.append(name,field)
      const pinLabel=document.createElement('label')
      pinLabel.append(pin,' 人工锁定')
      editor.append(label,pinLabel)
    }
    const render=()=>{
      heading.textContent='知识描述 · '+({manual:'人工维护',ai:'AI 增强',rules:'本地生成'}[state.current.origin])
      summary.replaceChildren(knowledgeFields(state.current.payload))
      for(const [key,field] of Object.entries(inputs)){
        field.value=(state.current.payload[key]??[]).join('、')
        locks[key].checked=Object.hasOwn(state.layers?.locks??{},key)
      }
      const caption=document.createElement('summary')
      caption.textContent='描述来源与最近修订'
      versions.replaceChildren(caption)
      const held=state.layers?.held??{}
      if(Object.keys(held).length){
        const note=document.createElement('p')
        note.textContent='来源已修订，旧人工字段待复核，未参与检索。'
        summary.prepend(note)
        versions.append('待复核',knowledgeFields(held))
        const restore=document.createElement('button')
        restore.type='button'
        restore.textContent='将待复核字段填入编辑区'
        restore.onclick=()=>{
          for(const [key,values] of Object.entries(held)){
            inputs[key].value=values.join('、')
            locks[key].checked=true
          }
          setEditing(true)
          status.textContent='请核对新来源，保存后才会采用'
        }
        versions.append(restore)
      }
      if(state.layers){
        versions.append('本地规则',knowledgeFields(state.layers.base))
        if(Object.keys(state.layers.ai).length)versions.append('AI 增强',knowledgeFields(state.layers.ai))
        const names=Object.keys(state.layers.locks).map(key=>knowledgeLabels[key])
        if(names.length)versions.append('人工锁定 · '+names.join('、'))
      }
      for(const item of state.history??[]){
        const version=document.createElement('details'),title=document.createElement('summary')
        title.textContent=formatNebulaTime(item.created,true)+' · '+({manual:'人工',ai:'AI',rules:'规则'}[item.origin])+(item.stale?' · 旧来源':'')
        version.append(title,knowledgeFields(item.payload));versions.append(version)
      }
    }
    render()
    const buttons=[]
    for(const [caption,reset] of [['保存描述',false],['恢复自动描述',true]]){
      const button=document.createElement('button')
      button.type='button'
      button.textContent=caption
      buttons.push(button)
      button.onclick=async()=>{
        const payload=Object.fromEntries(Object.entries(inputs).map(([k,v])=>{
          const saved=state.current.payload[k]??[]
          return [k,v.value===saved.join('、')?saved:v.value.split('、').map(s=>s.trim()).filter(Boolean)]
        }))
        buttons.forEach(b=>b.disabled=true)
        try{
          const edit={payload,reset,lock:Object.keys(locks).filter(k=>locks[k].checked),
            unlock:Object.keys(locks).filter(k=>!locks[k].checked&&Object.hasOwn(state.layers?.locks??{},k)),
            revision:state.current.revision,fingerprint:state.fingerprint}
          const operation=standalone?'settings-recall':'memory-description'
          const response=await fetch(nebulaMemoryRequest(operation,standalone?{}:{id:item.id},true),{
            method:'PATCH',headers:{'Content-Type':'application/json'},signal,
            body:JSON.stringify(standalone?{description_edit:{...edit,id:state.id}}:edit)})
          const result=await response.json()
          if(!response.ok)throw new Error(result.error)
          state=result
          render()
          setEditing(false)
          toggle.focus({preventScroll:true})
          panel.dispatchEvent(new CustomEvent('description-updated',{bubbles:true}))
          status.textContent='已更新描述，正文和版本保持不变'
        }catch(error){status.textContent=error.message}
        finally{buttons.forEach(b=>b.disabled=false)}
      }
      editor.append(button)
    }
    if(state.ai){
      const suggest=document.createElement('button')
      suggest.type='button'
      suggest.textContent='AI 提取建议'
      suggest.onclick=async()=>{
        if(!confirm('向已配置的模型发送标题和正文前 3000 字，提取实体和检索表达？'))return
        buttons.forEach(b=>b.disabled=true)
        try{
          const response=await fetch(nebulaMemoryRequest('memory-description',{id:item.id},true),{
            method:'PATCH',headers:{'Content-Type':'application/json'},signal,
            body:JSON.stringify({suggest:true,revision:state.current.revision,fingerprint:state.fingerprint})})
          const data=await response.json()
          if(!response.ok)throw new Error(data.error)
          for(const key of ['entities','expressions'])if(!locks[key].checked){inputs[key].value=data[key].join('、');locks[key].checked=true}
          status.textContent='建议已填入，确认后请保存描述'
        }catch(error){status.textContent=error.message}
        finally{buttons.forEach(b=>b.disabled=false)}
      }
      buttons.push(suggest)
      editor.append(suggest)
    }
  }

  function showRanking(item,ranking,signal) {
    const score=item.scoring ?? ranking?.latest?.scoring;
    const percent=value=>new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1,signDisplay:'exceptZero'}).format(value);
    const container=document.createElement('section');
    const heading=document.createElement('h3');
    heading.textContent='召回评分';
    container.append(heading);
    const summary=document.createElement('p');
    summary.textContent=score ? ['基础分 '+score.base.toFixed(3),'使用 '+percent(score.usage),
      '时间 '+percent(score.time),'手动 '+percent(score.manual),'最终 '+score.final.toFixed(3)].join(' · ') : '暂无已保存的召回评分。';
    container.append(summary);
    if (!item.scoring && ranking?.latest) {
      const context=document.createElement('p');
      context.className='muted';
      context.textContent='上次命中 · '+ranking.latest.query+' · '+new Date(ranking.latest.at).toLocaleString();
      const history=document.createElement('a');
      history.href='/memories?'+new URLSearchParams({history:ranking.latest.id});
      history.textContent='查看这次检索';
      container.append(context,history);
    }
    if (ranking) {
      const label=document.createElement('label');
      label.textContent='当前手动权重 (%) ';
      const field=document.createElement('input');
      Object.assign(field,{type:'number',min:-5,max:5,step:.1,value:ranking.manual*100,required:true});
      label.append(field);
      const reason=document.createElement('input');
      reason.maxLength=500;
      reason.placeholder='调整理由（可选）';
      reason.setAttribute('aria-label','调整理由');
      const save=document.createElement('button');
      save.type='button'; save.textContent='保存权重';
      const helpful=document.createElement('button');
      helpful.type='button';
      const status=document.createElement('p');
      status.setAttribute('role','status');
      let state=ranking;
      const setLabel=()=>{ helpful.textContent=state.helpful?'取消有用标记':'标记有用'; };
      setLabel();
      const update=async payload=>{
        save.disabled=helpful.disabled=true;
        try {
          const response=await fetch(nebulaMemoryRequest('memory-ranking',{id:item.id},true),{
            method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal});
          const data=await response.json();
          if (!response.ok) throw new Error(data.error || '权重保存失败');
          state=data;
          field.value=data.manual*100;
          setLabel();
          status.textContent='已保存，下次召回生效。';
        } catch (error) {
          if (!signal.aborted) status.textContent=error.message;
        } finally { save.disabled=helpful.disabled=false; }
      };
      save.addEventListener('click',()=>{ if(field.reportValidity()) void update({manual:Number(field.value)/100,reason:reason.value}); });
      helpful.addEventListener('click',()=>void update({helpful:!state.helpful}));
      container.append(label,reason,save,helpful,status);
    }
    byId('detail-ref').append(container);
  }

  function resultButton(item) {
    if (inline) {
      const link = document.createElement('a');
      link.href = '/memories?' + new URLSearchParams({memory:item.id});
      link.textContent = item.title;
      return link;
    }
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = item.title;
    button.addEventListener('click', () => openItem(item));
    return button;
  }

  const relationNames = { reference:'引用', source:'来源', same:'同一口径', related:'相关',
    update:'更新', difference:'口径差异' };
  const relationTarget = (edge, id) => edge.from === id ? edge.to : edge.from;

  function relationSelect(value) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', '关联类型');
    for (const [type, label] of Object.entries(relationNames)) select.add(new Option(label, type));
    select.value = value;
    return select;
  }

  function reasonField(value = '') {
    const field = document.createElement('label');
    field.className = 'relation-reason-field';
    const input = document.createElement('textarea');
    input.rows = 2;
    input.maxLength = 1000;
    input.value = input.dataset.initial = value;
    field.append('关联理由（选填）', input);
    return { field, input };
  }

  async function renderRelations(item, controller) {
    const target = byId('memory-relations');
    const feedback = byId('memory-relation-status');
    const live = () => controller === request && !controller.signal.aborted;
    try {
      const data = await api('memory-relations', {id:item.id}, controller.signal);
      if (inline) await refreshCatalog?.();
      if (!live()) return;
      const { items, sourceAnchors } = getCatalog();
      const byKey = new Map(items.map(entry => [entry.id, entry]));

      const isSource = NebulaGalaxy.matchesOverviewFilter(item, 'source');
      const location = byId('memory-map-location');
      location.hidden = !isSource;
      if (isSource) {
        const anchor = byKey.get(sourceAnchors[item.id]);
        location.textContent = '星图位置 · ' + (anchor ? anchor.title : '独立资料');
      }
      const save = async (operation, payload, button, status) => {
        button.disabled = true;
        status.textContent = '';
        try {
          const response = await fetch(nebulaMemoryRequest(operation, payload, true), {
            method:nebulaMemoryMethod(operation,true), headers:{'content-type':'application/json'},
            body:JSON.stringify(payload)
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '保存关联失败');
          await refreshCatalog();
          if (live()) await renderRelations(item, controller);
        } catch (error) {
          if (live()) { status.textContent = error.message; button.disabled = false; }
        }
      };
      const create = (to, type, reason, button, status) => {
        const reversed = isSource && type === 'source' && !NebulaGalaxy.matchesOverviewFilter(byKey.get(to), 'source');
        const payload = reversed ? {from:to, to:item.id, type, reason} : {from:item.id, to, type, reason};
        return save('confirm-relation', payload, button, status);
      };

      function establishedEntry(edge, showType) {
        const other = byKey.get(relationTarget(edge, item.id));
        if (!other) return null;
        const row = document.createElement('div');
        row.className = 'relation-row';
        row.append(resultButton(other));
        if (showType) {
          const kind = document.createElement('span');
          kind.textContent = relationNames[edge.type] + (edge.automatic ? ' · 自动' : '');
          row.append(kind);
        }
        const entry = document.createElement('div');
        entry.className = 'relation-established';
        entry.append(row);
        if (edge.reason) {
          const reason = document.createElement('p');
          reason.className = 'relation-reason-text';
          reason.textContent = edge.reason;
          entry.append(reason);
        }
        if (inline) return entry;
        const editor = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = edge.reason ? '编辑理由' : '补填理由';
        const reason = reasonField(edge.reason);
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '保存理由';
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        button.onclick = () => save('relation-reason', {relation_id:edge.relation_id, reason:reason.input.value}, button, status);
        editor.append(summary, reason.field, button, status);
        entry.append(editor);
        return entry;
      }
      const confirmed = byId('memory-confirmed');
      confirmed.replaceChildren(...data.relations.map(edge => establishedEntry(edge, true)).filter(Boolean));
      const suggested = byId('memory-suggested');
      suggested.replaceChildren();
      for (const suggestion of data.suggestions) {
        const row = document.createElement('div');
        row.className = 'relation-candidate';
        const note = document.createElement('p');
        note.className = 'muted';
        note.textContent = suggestion.snippet || '';
        const reason = reasonField(suggestion.reason);
        const field = document.createElement('div');
        field.className = 'relation-row';
        const type = relationSelect(suggestion.type);
        type.dataset.initial = type.value;
        const button = document.createElement('button');
        button.textContent = '确认关联';
        const status = document.createElement('span');
        status.setAttribute('role', 'status');
        button.onclick = () => create(suggestion.id, type.value, reason.input.value, button, status);
        const other = byKey.get(suggestion.id);
        row.append(other ? resultButton(other) : document.createTextNode(suggestion.title));
        if (suggestion.snippet) row.append(note);
        if (!inline) row.append(reason.field, field, status);
        field.append(type, button);
        suggested.append(row);
      }
      if (!suggested.childElementCount) suggested.append(relationEmptyState('暂无建议关联。'));

      const input = document.createElement('input');
      input.type = 'search';
      input.placeholder = '按记忆标题、空间或项目搜索';
      input.setAttribute('aria-label', '搜索关联目标');
      const result = document.createElement('select');
      result.setAttribute('aria-label', '关联目标');
      result.dataset.initial = '';
      const type = relationSelect(isSource ? 'source' : 'related');
      const submit = document.createElement('button');
      submit.textContent = '保存关联';
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      const known = new Set(data.relations.map(edge => relationTarget(edge, item.id)));
      const inherited = data.graph_relations.filter(edge => byKey.has(relationTarget(edge, item.id))).slice(0, 30);
      const legacy = byId('related');
      legacy.replaceChildren();
      if (inherited.length) {
        const heading = document.createElement('h4');
        heading.textContent = '其他直接关联';
        legacy.append(heading, ...inherited.map(edge => establishedEntry(edge, false)));
      }
      if (!confirmed.childElementCount && !inherited.length) {
        confirmed.append(relationEmptyState('还没有已建立的关联。'));
      }
      function matchTargets() {
        const query = input.value.trim().toLowerCase();
        const matches = query ? items.filter(entry => entry.id !== item.id && !known.has(entry.id) &&
          [entry.title, entry.workspace, entry.project_name].filter(Boolean).join(' ').toLowerCase().includes(query)).slice(0, 20) : [];
        result.replaceChildren(new Option(query ? '选择目标记忆' : '请输入搜索词', ''),
          ...matches.map(entry => new Option([entry.title, entry.workspace, entry.project_name].filter(Boolean).join(' · '), entry.id)));
        submit.disabled = true;
        status.textContent = query && !matches.length ? '没有匹配的记忆' : '';
      }
      input.addEventListener('input', matchTargets);
      result.addEventListener('change', () => { submit.disabled = !result.value; });
      const reason = reasonField();
      submit.onclick = () => create(result.value, type.value, reason.input.value, submit, status);
      const fields = document.createElement('div');
      fields.className = 'relation-row';
      fields.append(result, type, submit);
      if (!inline) {
        byId('memory-manual-fields').replaceChildren(input, reason.field, fields, status);
        matchTargets();
      }
      feedback.textContent = '';
      target.hidden = false;
    } catch (error) {
      if (live()) feedback.textContent = '关联暂不可读取：' + error.message;
    }
  }

  function relationEmptyState(message) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = message;
    return empty;
  }
  const memoryTabs = [...byId('memory-tabs').querySelectorAll('[role="tab"]')];
  const revisionView = createMemoryRevisionView(byId('memory-revisions'),api,(revision,error)=>{
    byId('detail-description').hidden=true;
    if (error) {
      byId('detail-body').textContent=error;
      return;
    }
    const snapshot=revision.snapshot;
    if (revision.track==='profile' && snapshot.title) byId('detail-title').textContent=snapshot.title;
    renderMemoryMarkdown(byId('detail-body'),{...snapshot,text:snapshot.body},
      {id:snapshot.archive_id,title:snapshot.title});
    if (snapshot.scope) byId('detail-body').prepend(historicalScopeElement(snapshot.scope));
    renderArchiveFiles(byId('detail-files'),snapshot);
    appendSourceVersions(byId('detail-status-tags'),snapshot.versions,snapshot.archive_id);
  });
  function appendSourceVersions(tags,versions,archiveId) {
    const archiveVersion=/^source-archive:.+:(v\d+)$/.exec(archiveId ?? '')?.[1];
    for (const label of [versions?.length ? '适用 '+versions.join('、') : '', archiveVersion ? '原件 '+archiveVersion : ''].filter(Boolean)) {
      const tag=document.createElement('span');
      tag.className='memory-status-tag';
      tag.textContent=label;
      tags.append(tag);
    }
    tags.hidden=!tags.childElementCount;
  }
  function selectMemoryTab(active) {
    for (const tab of memoryTabs) {
      const selected = tab === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      byId(tab.getAttribute('aria-controls')).hidden = !selected;
    }
    byId('detail-scroll').scrollTop = 0;
    if (active.id === 'memory-revisions-tab') void revisionView.load();
  }
  for (const [index, tab] of memoryTabs.entries()) {
    tab.addEventListener('click', () => selectMemoryTab(tab));
    tab.addEventListener('keydown', event => {
      const next = { ArrowLeft:memoryTabs.at(index - 1), ArrowRight:memoryTabs[(index + 1) % memoryTabs.length],
        Home:memoryTabs[0], End:memoryTabs.at(-1) }[event.key];
      if (!next) return;
      event.preventDefault();
      selectMemoryTab(next);
      next.focus();
    });
  }

  function canLeaveMemory() {
    const fields = [...byId('memory-relations').querySelectorAll('[data-initial]')];
    return !fields.some(field => field.value !== field.dataset.initial) ||
      confirm('关联设置尚未保存，确定离开这条记忆？');
  }
  for (const event of ['cancel', 'submit']) {
    detailDialog.addEventListener(event, action => {
      if (!canLeaveMemory()) action.preventDefault();
    });
  }
  detailDialog.addEventListener('close', () => {
    if (!detailDialog.open) request?.abort();
    onClose?.();
  });

  async function openItem(item) {
    if (detailDialog.open && !canLeaveMemory()) return;
    const focusReading = detailDialog.open && byId('memory-links').contains(document.activeElement);
    onOpen?.(item);
    request?.abort();
    const controller = new AbortController();
    request = controller;
    revisionView.reset(item,controller.signal);
    editTarget=item;
    const editButton=byId('edit-memory');
    editButton.hidden=true;
    editDraft=null;
    if (!inline && !item.history_revision_id && /^business:\["[^"]+","(?:native|personal)\//.test(item.id)) {
      void api('memory-revisions',{id:item.id,edit:true},controller.signal).then(({ draft })=>{
        if (request===controller && !controller.signal.aborted && draft) {
          editDraft=draft;
          editButton.hidden=false;
        }
      }).catch(()=>{});
    }
    byId('detail-title').textContent = item.title;
    const confirmed = formatNebulaTime(item.confirmed_timestamp, true) || formatNebulaTime(item.confirmed_at, true);
    byId('detail-meta').textContent = [describeMemoryItem(item), confirmed].filter(Boolean).join(' · ');
    const tags = byId('detail-status-tags');
    tags.replaceChildren();
    const revisionTab=memoryTabs.find(tab=>tab.id==='memory-revisions-tab');
    function showVersion(number,date,label='') {
      if (!number) return;
      const tag=document.createElement('button');
      tag.type='button';
      tag.className='memory-status-tag';
      tag.textContent=label+nebulaRevisionLabel(number);
      if (date) tag.title=formatNebulaTime(date,true);
      tag.addEventListener('click',()=>selectMemoryTab(revisionTab));
      tags.append(tag);
      tags.hidden=false;
    }
    if (item.history_revision_id) showVersion(item.revision_number,null,'检索时 · ');
    if (Object.hasOwn(memoryPublicationLabels, item.publication_mode)) {
      tags.append(memoryStatusTag('publication', '收录方式', memoryPublicationLabels[item.publication_mode]));
    }
    if (Object.hasOwn(memoryReviewLabels, item.review_status)) {
      tags.append(memoryStatusTag('review', '来源复核', memoryReviewLabels[item.review_status]));
    }
    tags.hidden = !tags.childElementCount;
    byId('detail-ref').textContent = '';
    byId('detail-body').textContent = '正在读取正文…';
    byId('detail-description').hidden=true;
    byId('detail-description').replaceChildren();
    byId('detail-files').replaceChildren();
    byId('memory-relation-status').textContent = '正在读取关联…';
    byId('memory-relations').hidden = true;
    byId('memory-manual').open = false;
    for (const id of ['memory-confirmed', 'memory-suggested', 'memory-manual-fields', 'related']) byId(id).replaceChildren();
    selectMemoryTab(item.history_revision_id || item.profile_revision_number ? revisionTab : memoryTabs[0]);
    if (!detailDialog.open) {
      if (inline) detailDialog.setAttribute('open','');
      else detailDialog.showModal();
    }
    if (focusReading) memoryTabs[0].focus();
    if (item.history_revision_id) {
      byId('memory-relation-status').textContent='历史修订只记录正文、属性和原件。';
      return;
    }
    renderRelations(item, controller);
    try {
      const data = await api('catalog-source', { id:item.id,...item.source_request,ranking_detail:'true' }, controller.signal);
      if (request !== controller || controller.signal.aborted) return;
      const title=data.title || item.title;
      byId('detail-title').textContent=title;
      showVersion(data.revision_number,data.revision_at);
      appendSourceVersions(tags,item.versions ?? data.business_versions,data.archive_id ?? item.id);
      if (data.pending_revision_number) {
        const pending=document.createElement('span');
        pending.className='memory-status-tag';
        pending.textContent=nebulaRevisionLabel(data.pending_revision_number)+'待审核';
        tags.append(pending);
      }
      tags.hidden=!tags.childElementCount;
      renderMemoryMarkdown(byId('detail-body'), data, { id:data.archive_id ?? item.id, title });
      renderArchiveFiles(byId('detail-files'), data, item.id);
      if(data.description)showDescription(item,data.description,controller.signal);
      if (item.scoring || data.ranking) showRanking(item,data.ranking,controller.signal);
      if(data.last_verification && !item.history_revision_id){
        const label={verified:'最近核验通过',stale:'最近回执失效',disputed:'存在争议'}[data.last_verification]
        tags.append(memoryStatusTag('verification','核验状态',[label,'只针对最近一份回执中的具体结论。请在检索历史查看引文和依据。']))
        tags.hidden=false
      }
      if (data.ranking && /^business:\["[^"]+","(?:native|personal)\//.test(item.id)) showMergeOptions(item,controller.signal);
      for (const source of data.profile_sources ?? []) {
        const line=document.createElement('p');
        const link=document.createElement('a');
        link.href='/memories?'+new URLSearchParams({memory:source.profile_id,profile_revision:source.revision_number});
        link.textContent=source.title+' · '+nebulaRevisionLabel(source.revision_number);
        line.append('来源画像 · ',link);
        byId('detail-ref').append(line);
      }
      if (data.manual_revision) {
        const { reason,evidence,review_required }=data.manual_revision;
        tags.append(memoryStatusTag('manual','修订来源',[
          review_required?'人工修订 · 待独立复核':'人工修订',
          '修订原因为「'+reason+'」。'+(evidence?'补充证据为「'+evidence+'」。':'')
        ]));
        tags.hidden=false;
      }
      if (data.team_events) {
        const heading=document.createElement('h3')
        heading.textContent='提交与审核'
        byId('detail-ref').append(heading)
        if (!data.team_events.length) byId('detail-ref').append('历史记录未登记提交人')
        const actions={created:'首次提交',submitted:'提交候选',reused:'复用',revised:'修订',revision_submitted:'提交修订',reviewed:'审核'}
        for (const event of data.team_events) {
          const line=document.createElement('p')
          line.textContent=[actions[event.action]||event.action,event.actor_name,event.review_channel ? ({web:"网页审核",api:"API 审核"}[event.review_channel]) : event.client,event.action==='reviewed'?event.revision:null,new Date(event.at).toLocaleString()].filter(Boolean).join(' · ')
          byId('detail-ref').append(line)
        }
      }
      if (data.confirmation_ref) {
        const heading = document.createElement('h3');
        heading.textContent = '确认依据';
        const ref = document.createElement('p');
        ref.className = 'muted';
        ref.textContent = data.confirmation_ref;
        byId('detail-ref').append(heading, ref);
      }
    } catch (error) {
      if (request === controller && !controller.signal.aborted) byId('detail-body').textContent = error.message;
    }
  }
  return { open:openItem, showDescription, canLeave:canLeaveMemory, close:()=>{
    request?.abort();
    if (detailDialog.open) detailDialog.close();
  } };
}
