'use strict';

function memoryRevisionDiff(before, after) {
  const lines = text => text ? text.replace(/\r\n/g,'\n').split('\n') : [];
  const oldLines = lines(before), newLines = lines(after);
  let start = 0, end = 0;
  const shared = Math.min(oldLines.length,newLines.length);
  while (start < shared && oldLines[start] === newLines[start]) start++;
  while (end < shared - start && oldLines.at(-end-1) === newLines.at(-end-1)) end++;
  const left = oldLines.slice(start,oldLines.length-end), right = newLines.slice(start,newLines.length-end);
  const mark = (kind, values) => values.map(text=>({kind,text}));
  const result = mark('same',oldLines.slice(0,start));
  const width = right.length+1;
  // Bound the work for long documents whose changed portions cannot be aligned cheaply.
  if (!left.length || !right.length || (left.length+1)*width > 300_000) {
    return result.concat(mark('removed',left),mark('added',right),mark('same',oldLines.slice(oldLines.length-end)));
  } else {
    const lengths = new Uint32Array((left.length+1)*width);
    for (let i=left.length-1;i>=0;i--) for (let j=right.length-1;j>=0;j--) {
      const cell = i*width+j;
      lengths[cell] = left[i] === right[j] ? 1+lengths[cell+width+1]
        : Math.max(lengths[cell+width],lengths[cell+1]);
    }
    let i=0, j=0;
    while (i<left.length || j<right.length) {
      if (i<left.length && j<right.length && left[i] === right[j]) {
        result.push({kind:'same',text:left[i++]});
        j++;
      } else if (i<left.length && (j===right.length || lengths[(i+1)*width+j] >= lengths[i*width+j+1])) {
        result.push({kind:'removed',text:left[i++]});
      } else {
        result.push({kind:'added',text:right[j++]});
      }
    }
  }
  return result.concat(mark('same',oldLines.slice(oldLines.length-end)));
}

function createMemoryRevisionView(container, api) {
  let item, signal, loaded, selection;
  const labels = { baseline:'现存基线', published:'首次发布', updated:'内容修订', superseded:'被新条目替代' };
  const fields = {
    title:'标题', scope:'适用范围', target_scope:'适用对象', targets:'指定项目', versions:'适用版本', validity:'生效条件', source_ids:'来源记忆',
    evidence_refs:'证据引用', archive_id:'归档原件', source_sha256:'原件校验值', superseded_by:'替代条目'
  };
  const element = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (label,action) => {
    const node = element('button',label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  };
  const summary = row => {
    const kind = row.track === 'context' ? '目录生效条件' : labels[row.kind];
    return [row.snapshot.title,'第 '+row.version+' 版',kind,row.current?'当前':'',
      formatNebulaTime(row.changed_at,true) || '时间未记录'].filter(Boolean).join(' · ');
  };
  const fieldValue = value => {
    if (value == null || value === '' || Array.isArray(value) && !value.length) return '未登记';
    if (Array.isArray(value)) return value.join('、');
    if (typeof value === 'object') return [value.from,value.to,value.evidence].filter(Boolean).join(' · ') || '未登记';
    return String(value);
  };
  const writeStatus = text => {
    const status = element('p',text,'muted');
    status.setAttribute('role','status');
    container.replaceChildren(status);
  };

  function reset(next, nextSignal) {
    item = next;
    signal = nextSignal;
    loaded = false;
    selection = 0;
    container.replaceChildren();
  }

  async function load() {
    if (loaded || !item) return;
    loaded = true;
    const active = signal;
    writeStatus('正在读取修订…');
    try {
      const {supported,revisions} = await api('memory-revisions',{id:item.id},active);
      if (active.aborted) return;
      if (!supported || !revisions.length) {
        writeStatus('这条记忆暂无修订记录。');
        return;
      }
      const select = element('select');
      const label = element('label','选择修订','memory-revision-picker');
      label.append(select);
      for (const [index, revision] of revisions.entries()) select.add(new Option(summary(revision),index));
      const output = element('div',null,'memory-revision-output');
      async function open(index,initialMode) {
        const ticket = ++selection;
        select.value = String(index);
        const {entry,track,version} = revisions[index];
        const status = element('p','正在读取版本内容…','muted');
        status.setAttribute('role','status');
        output.replaceChildren(status);
        try {
          const {revision,previous} = await api('memory-revisions',{id:item.id,entry,track,version},active);
          if (active.aborted || ticket !== selection) return;
          const {snapshot} = revision;
          const navigation = element('div',null,'memory-revision-actions');
          const reason = element('p','变更依据 · '+(revision.reason ?? '未记录'),'muted');
          const body = element('div',null,'memory-revision-body');
          const modes = [];
          function show(mode) {
            for (const [name,control] of modes) control.setAttribute('aria-pressed',String(mode === name));
            body.replaceChildren();
            if (mode === 'full' || !previous) {
              const documentBody = element('div');
              renderMemoryMarkdown(documentBody,{text:snapshot.body},{id:snapshot.archive_id ?? item.id,title:snapshot.title});
              const files = element('section',null,'memory-section memory-revision-files');
              renderArchiveFiles(files,snapshot);
              body.append(documentBody,files);
              return;
            }
            body.append(element('p','对比上一版 · '+summary(previous),'muted'));
            const changes = element('ul',null,'memory-revision-fields');
            for (const [key,caption] of Object.entries(fields)) {
              const target = {all_projects:'全部项目',all_products:'全部产品',selected_projects:'指定项目'};
              const display = value=>fieldValue(key === 'target_scope' ? target[value] ?? value : value);
              const from = display(previous.snapshot[key]), to = display(snapshot[key]);
              if (from !== to) changes.append(element('li',caption+' · '+from+' → '+to));
            }
            const lines = memoryRevisionDiff(previous.snapshot.body,snapshot.body);
            if (!lines.some(line=>line.kind !== 'same')) {
              body.append(changes,element('p','正文无变化。','muted'));
              return;
            }
            const code = element('div',null,'memory-revision-diff');
            for (const {kind,text} of lines) {
              const row = element('div',null,'memory-revision-'+kind);
              const marker = {added:'+',removed:'−',same:' ' }[kind];
              row.append(element('span',marker),element('span',text));
              code.append(row);
            }
            body.append(changes,code);
          }
          if (previous) modes.push(['diff',button('与上一版对比',()=>show('diff'))]);
          modes.push(['full',button('查看该版全文',()=>show('full'))]);
          navigation.append(...modes.map(([,control])=>control));
          const successor = revisions.findIndex(row=>row.track==='memory' && row.entry===snapshot.superseded_by);
          const previousEntry = previous && previous.entry !== revision.entry
            ? revisions.findIndex(row=>row.entry===previous.entry && row.track===previous.track && row.version===previous.version) : -1;
          if (successor>=0) navigation.append(button('查看替代后的正文',()=>open(successor,'full')));
          if (previousEntry>=0) navigation.append(button('查看被替代正文',()=>open(previousEntry,'full')));
          output.replaceChildren(navigation,reason,body);
          show(initialMode ?? (previous ? 'diff' : 'full'));
        } catch (error) {
          if (!active.aborted && ticket === selection) status.textContent = error.message;
        }
      }
      select.addEventListener('change',()=>open(Number(select.value)));
      container.replaceChildren(label,output);
      await open(0);
    } catch (error) {
      if (active.aborted) return;
      loaded = false;
      writeStatus(error.message);
    }
  }
  return {reset,load};
}
