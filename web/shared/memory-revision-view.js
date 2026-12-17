'use strict';

function memoryRevisionDiff(before, after) {
  const lines = text => text ? text.replace(/\r\n/g,'\n').split('\n') : [];
  return memoryRevisionDiffItems(lines(before),lines(after));
}

function memoryRevisionDiffItems(oldLines,newLines) {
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

function nebulaRevisionLabel(number) {
  return Number.isSafeInteger(number) && number > 0 ? '第 '+number+' 版' : '版本未记录';
}

function historicalScopeElement(scope) {
  const paragraph = document.createElement('p');
  paragraph.textContent = '适用范围 · ' + scope;
  return paragraph;
}

function createMemoryRevisionView(container, api, showHistoricalBody) {
  let item, signal, loaded, selection;
  const labels = { baseline:'现存基线', published:'首次发布', updated:'内容修订', superseded:'被新条目替代' };
  const fields = {
    title:'标题', scope:'适用范围', target_scope:'适用对象', targets:'指定项目', versions:'适用版本', validity:'生效条件', source_ids:'来源记忆',
    evidence_refs:'证据引用', archive_id:'归档原件', source_sha256:'原件校验值', superseded_by:'替代条目', enabled:'启用状态'
  };
  const element = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const versionLabel = row => {
    const date = formatNebulaTime(row.changed_at,true);
    const description = row.track === 'context' ? '目录生效条件' : labels[row.kind];
    return [row.version && nebulaRevisionLabel(row.version),date,description].filter(Boolean).join(' · ');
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

  function renderComparison(revision, previous, current, headings) {
    const grid = element('div',null,'memory-revision-columns');
    const currentTitle = current ? '当前版' : '所选版本';
    const heading = (label,row) => {
      const cell = element('header',null,'memory-revision-column-title');
      cell.append(element('h3',label));
      if (row) cell.append(element('p',versionLabel(row),'muted'));
      if (item?.history_revision_id && row?.snapshot.scope) cell.append(historicalScopeElement(row.snapshot.scope));
      return cell;
    };
    grid.append(heading(headings?.[1] ?? '上一版',previous),heading(headings?.[0] ?? currentTitle,revision));
    if (!previous) {
      const body = element('div',null,'memory-revision-full');
      renderMemoryMarkdown(body,{...revision.snapshot,text:revision.snapshot.body},{id:revision.snapshot.archive_id ?? item.id,title:revision.snapshot.title});
      grid.append(element('p','没有可对比的上一版。','muted memory-revision-empty'),body);
    } else {
      const cell = (line, prefix, kind) => {
        const node = element('div',null,'memory-revision-line'+(kind ? ' memory-revision-'+kind : ''));
        if (line != null) node.append(element('span',prefix),element('span',line));
        return node;
      };
      const blocks = row => {
        const result = [];
        const target = element('div');
        const snapshot = row.snapshot;
        renderMemoryMarkdown(target,{...snapshot,text:snapshot.body},{
          id:snapshot.archive_id ?? item.id,
          onBlock:(node,source)=>result.push({node,source})
        });
        return result;
      };
      const before = blocks(previous), after = blocks(revision);
      const compare = memoryRevisionDiffItems(before.map(block=>block.source),after.map(block=>block.source));
      const paragraph = (block,kind) => {
        const wrap = element('div',null,'memory-revision-block'+(kind?' memory-revision-'+kind:''));
        if (block) {
          if (kind) wrap.append(element('span',kind==='added'?'+':'−','memory-revision-marker'));
          const content = element('div',null,'markdown-document');
          content.append(block.node);
          wrap.append(content);
        }
        return wrap;
      };
      const source = (newBlock,oldBlock) => {
        const details = element('details',null,'memory-revision-source');
        details.append(element('summary','查看源文差异'));
        details.addEventListener('toggle',()=>{
          if (!details.open || details.childElementCount > 1) return;
          const rows = element('div',null,'memory-revision-columns');
          for (const {kind,text} of memoryRevisionDiff(oldBlock?.source,newBlock?.source)) {
            rows.append(cell(kind==='added'?null:text,kind==='removed'?'−':' ',kind==='removed'?'removed':''),
              cell(kind==='removed'?null:text,kind==='added'?'+':' ',kind==='added'?'added':''));
          }
          details.append(rows);
        });
        return details;
      };
      const added = [], removed = [];
      const flush = ()=>{
        for (let i=0;i<Math.max(added.length,removed.length);i++) {
          const left = paragraph(removed[i],removed[i]?'removed':'');
          const right = paragraph(added[i],added[i]?'added':'');
          if (removed[i] && added[i]) {
            const pair = document.createElement('div');
            pair.append(left,right);
            markReviewMarkdownChanges(pair,'.markdown-document');
          } else {
            const only = (removed[i] ? left : right).querySelector('.markdown-document');
            only.classList.add(removed[i] ? 'review-markdown-remove' : 'review-markdown-add');
          }
          grid.append(left,right,source(added[i],removed[i]));
        }
        added.length = removed.length = 0;
      };
      let oldIndex=0, newIndex=0;
      for (const {kind} of compare) {
        if (kind==='same') {
          flush();
          grid.append(paragraph(before[oldIndex++]),paragraph(after[newIndex++]));
        } else if (kind==='added') {
          added.push(after[newIndex++]);
        } else {
          removed.push(before[oldIndex++]);
        }
      }
      flush();
    }
    const oldFiles = previous?.snapshot.files ?? [];
    const newFiles = revision.snapshot.files ?? [];
    const remaining = [...newFiles], removedFiles = [], common = [];
    for (const file of oldFiles) {
      const index = remaining.findIndex(other => other.name === file.name && (file.sha256
        ? file.sha256 === other.sha256
        : previous.snapshot.archive_id && previous.snapshot.archive_id === revision.snapshot.archive_id && other.index === file.index));
      if (index < 0) removedFiles.push(file);
      else common.push(remaining.splice(index,1)[0]);
    }
    const fileList = (row,files,title) => {
      const section = element('section',null,'memory-revision-files');
      if (files.length) {
        renderArchiveFiles(section,{...row.snapshot,files});
        if (section.firstChild) section.firstChild.textContent = title;
      }
      return section;
    };
    if (removedFiles.length || remaining.length) grid.append(fileList(previous,removedFiles,'移除的原始文件'),
      fileList(revision,remaining,previous?'新增的原始文件':'已保存的原始文件'));
    if (common.length) {
      const details = element('details',null,'memory-revision-source');
      details.append(element('summary','两版相同的原始文件（'+common.length+'）'),fileList(revision,common,'原始文件'));
      grid.append(details);
    }
    return grid;
  }

  function renderAttributes(current, previous) {
    if (!previous) return null;
    const targetNames = {all_projects:'全部项目',all_products:'全部产品',selected_projects:'指定项目'};
    const changes = element('ul',null,'memory-revision-attribute-list');
    for (const [key,caption] of Object.entries(fields)) {
      const display = value=>fieldValue(key === 'target_scope' ? targetNames[value] ?? value
        : key === 'enabled' && typeof value==='boolean' ? (value?'启用':'停用') : value);
      const from = display(previous.snapshot[key]), to = display(current.snapshot[key]);
      if (from === to) continue;
      const row = element('li');
      row.append(element('strong',caption),element('span',from+' → '+to));
      changes.append(row);
    }
    if (!changes.childElementCount) return null;
    const details = element('details',null,'memory-revision-attributes');
    details.append(element('summary','查看版本属性变化'),changes);
    return details;
  }

  async function load() {
    if (loaded || !item) return;
    loaded = true;
    const active = signal;
    writeStatus('正在读取修订…');
    try {
      if (item.history_revision_id) {
        const {revision,previous} = await api('memory-revision',{id:item.id,revision_id:item.history_revision_id},active);
        if (!active.aborted) {
          show(revision,previous,{current:false,headings:['检索时版本','上一版']});
          showHistoricalBody?.(revision);
        }
        return;
      }
      const {supported,revisions} = await api('memory-revisions',{id:item.id},active);
      if (active.aborted) return;
      if (!supported || !revisions.length) {
        writeStatus('这条记忆暂无修订记录。');
        return;
      }
      const select = element('select');
      const label = element('label','比较版本','memory-revision-picker');
      label.append(select);
      label.hidden = revisions.length < 3;
      const current = revisions.findIndex(row=>row.current);
      for (const [index, revision] of revisions.entries()) {
        const caption = revision.current ? '当前版' : '';
        select.add(new Option([caption,versionLabel(revision)].filter(Boolean).join(' · '),index));
      }
      const output = element('div',null,'memory-revision-output');
      async function open(index) {
        const ticket = ++selection;
        const {revision_id} = revisions[index];
        const status = element('p','正在读取版本内容…','muted');
        status.setAttribute('role','status');
        output.replaceChildren(status);
        try {
          const {revision,previous} = await api('memory-revision',{id:item.id,revision_id},active);
          if (active.aborted || ticket !== selection) return;
          show(revision,previous,{current:revision.current,target:output});
        } catch (error) {
          if (!active.aborted && ticket === selection) status.textContent = error.message;
        }
      }
      select.addEventListener('change',()=>open(Number(select.value)));
      container.replaceChildren(label,output);
      const picked = revisions.findIndex(row=>row.track==='profile' && row.version===item.profile_revision_number);
      select.value = String(Math.max(0,picked<0 ? current : picked));
      await open(Number(select.value));
    } catch (error) {
      if (active.aborted) return;
      loaded = false;
      const message = item.history_revision_id ? '无法读取检索时的修订。' + error.message : error.message;
      writeStatus(message);
      if (item.history_revision_id) showHistoricalBody?.(null,message);
    }
  }
  function show(revision,previous,{current = true,target = container,headings} = {}) {
    target.replaceChildren(renderComparison(revision,previous,current,headings));
    const attributes = renderAttributes(revision,previous);
    if (attributes) target.append(attributes);
    if (revision.reason) target.prepend(element('p','变更依据 · '+revision.reason,'muted memory-revision-reason'));
    const evidence = revision.snapshot.manual_revision?.evidence;
    if (evidence) target.append(element('p','补充证据 · '+evidence,'muted memory-revision-reason'));
  }
  return {reset,load,show};
}
