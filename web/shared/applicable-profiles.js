(() => {
  const groups = [['personal','个人画像'],['workspace','空间画像'],['project','项目画像']];
  const dialog = document.createElement('dialog');
  dialog.className = 'memory-dialog applicable-profiles';
  dialog.setAttribute('aria-labelledby','applicable-profiles-title');
  const title = element('h2','项目适用画像');
  title.id = 'applicable-profiles-title';
  const close = element('button','关闭');
  close.type = 'button';
  close.addEventListener('click',()=>dialog.close());
  const header = element('header');
  header.append(title,close);
  const content = element('div');
  content.className = 'applicable-profiles-body';
  dialog.append(header,content);
  document.body.append(dialog);
  let sequence = 0;
  dialog.addEventListener('close',()=>sequence++);
  const scope = ({ workspace_id,project_id,context_id })=>({ workspace_id,project_id,context_id });

  function element(tag,text,css) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (css) node.className = css;
    return node;
  }

  async function request(path,args) {
    const params = new URLSearchParams(Object.entries(args).filter(([,value])=>value));
    const response = await fetch(path+'?'+params,{cache:'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? '画像暂不可读取');
    return data;
  }

  function profileEntry(item,historical) {
    const card = element('details');
    card.append(element('summary',[item.title || '画像条目',nebulaRevisionLabel(item.revision_number)].join(' · ')));
    if (item.definition) card.append(element('p',item.definition,'applicable-profile-content'));
    if (item.applicability?.reason) card.append(element('p',item.applicability.reason,'muted'));
    for (const source of item.sources ?? [item.source].filter(Boolean)) {
      const evidence = [source.confirmation_ref,source.selection?.confirmation_ref,
        !item.authored && source.revision_number && '来源 · '+nebulaRevisionLabel(source.revision_number)].filter(Boolean);
      if (evidence.length) card.append(element('p',evidence.join(' · '),'muted'));
      if (source.id) {
        const original = element('button',historical ? '查看当前来源原文' : '查看来源原文');
        original.type = 'button';
        original.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('applicable-profile-source',{
          detail:{ ...item,id:source.id }
        })));
        card.append(original);
      }
    }
    return card;
  }

  function renderProfile(parent,profile,historical=false) {
    for (const [key,label] of groups) {
      const entries = profile[key];
      const section = element('details');
      section.append(element('summary',label+'（'+entries.length+'）'));
      for (const item of entries) section.append(profileEntry(item,historical));
      if (!entries.length) section.append(element('p','暂无适用条目','muted'));
      parent.append(section);
    }
    const conflicts = profile.conflicts;
    if (conflicts.length) {
      const section = element('details');
      section.append(element('summary','冲突（'+conflicts.length+'）'));
      for (const conflict of conflicts) {
        section.append(element('h4',conflict.concept_key));
        for (const item of conflict.variants) section.append(profileEntry(item,historical));
      }
      parent.append(section);
    }
  }

  function choicesFrom(row) {
    if (row.profile_access?.length) return row.profile_access;
    if (row.scope?.project_id) return [{ ...scope(row.scope),name:row.scope.project ?? row.scope.project_id }];
    const projects = new Map();
    for (const hit of row.hits ?? []) {
      if (!hit.project_id) continue;
      let workspace_id = row.scope?.workspace_id ?? hit.workspace_id;
      if (!workspace_id && hit.id?.startsWith('business:')) {
        try { [workspace_id] = JSON.parse(hit.id.slice(9)); } catch { continue; }
      }
      if (workspace_id) projects.set(JSON.stringify([workspace_id,hit.project_id]),{
        workspace_id,project_id:hit.project_id,name:hit.project_name ?? hit.project_id
      });
    }
    return [...projects.values()];
  }

  function showCurrent(parent,choices) {
    const run = ++sequence;
    const projectName = ({name,workspace_id,project_id})=>name ? name+' · '+workspace_id : project_id;
    const result = element('div');
    const options = element('div',null,'applicable-profile-options');
    parent.append(options,result);
    if (!choices.length) {
      result.append(element('p','本次记录没有确定适用画像的项目。','muted'));
      return;
    }
    let requestId = 0;
    async function load(project) {
      const requestNumber = ++requestId;
      result.replaceChildren(element('p','正在读取绑定和画像…','muted'));
      try {
        const {items} = await request('/api/profiles/scopes',scope(project));
        if (run!==sequence || requestNumber!==requestId) return;
        const body = element('div');
        const read = async item => {
          const current = ++requestId;
          body.replaceChildren(element('p','正在读取当前适用画像…','muted'));
          try {
            const profile = await request('/api/profiles/applicable',{scope:'project', ...scope(item)});
            if (run!==sequence || current!==requestId) return;
            body.replaceChildren(element('p',[item.name,item.directory_name,item.context_id].filter(Boolean).join(' · '),'muted'));
            renderProfile(body,profile);
          } catch (error) {
            if (run===sequence && current===requestId) body.replaceChildren(element('p',error.message,'warning'));
          }
        };
        result.replaceChildren();
        if (project.context_id && items.length===1) void read(items[0]);
        else {
          const label = element('label','绑定上下文 ');
          const select = element('select');
          const projectScope = {...project,context_id:undefined};
          select.add(new Option('整个项目',''));
          items.forEach((item,index)=>select.add(new Option(item.directory_name+'（'+item.context_id+'）',index)));
          select.addEventListener('change',()=>{
            if (select.value==='') void read(projectScope);
            else void read(items[Number(select.value)]);
          });
          label.append(select);
          if (items.length) result.append(label);
          void read(projectScope);
        }
        result.append(body);
      } catch (error) {
        if (run===sequence && requestNumber===requestId) result.replaceChildren(element('p',error.message,'warning'));
      }
    }
    if (choices.length===1) void load(choices[0]);
    else {
      const select = element('select');
      select.add(new Option('选择项目',''));
      choices.forEach((project,index)=>select.add(new Option(projectName(project),index)));
      select.addEventListener('change',()=>{
        if (select.value==='') { requestId++; result.replaceChildren(); }
        else void load(choices[Number(select.value)]);
      });
      const label = element('label','命中项目 ');
      label.append(select);
      options.append(label);
    }
  }

  function open(row,{historical=false}={}) {
    sequence++;
    content.replaceChildren();
    const choices = choicesFrom(row);
    if (historical) {
      const snapshots = row.applicable_profiles ?? [];
      if (snapshots.length) {
        content.append(element('p','检索当时的项目适用画像 · '+new Date(row.at).toLocaleString(),'muted'));
        for (const {profile,name,directory_name} of snapshots) {
          const section = element('details');
          section.open = snapshots.length === 1;
          section.append(element('summary',[name,directory_name,profile.scope.context_id].filter(Boolean).join(' · ')));
          renderProfile(section,profile,true);
          content.append(section);
        }
        const saved = new Set(snapshots.map(item=>JSON.stringify([item.scope.workspace_id,item.scope.project_id])));
        const missing = choices.filter(item=>!saved.has(JSON.stringify([item.workspace_id,item.project_id])));
        if (missing.length) content.append(element('p','其余项目当时未确定绑定上下文或未能保存画像。','muted'));
      } else content.append(element('p','这条记录没有保存当时的适用画像。','muted'));
      if (choices.length) {
        const current = element('details');
        current.append(element('summary','查看当前项目适用画像'));
        current.addEventListener('toggle',()=>{
          if (current.open && current.childElementCount===1) showCurrent(current,choices);
        });
        content.append(current);
      }
    } else {
      content.append(element('p','当前项目适用画像','muted'));
      showCurrent(content,choices);
    }
    if (!dialog.open) dialog.showModal();
  }

  globalThis.NebulaApplicableProfiles = Object.freeze({ open,choicesFrom });
})()
