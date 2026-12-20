/* ---------------- 绘制 ---------------- */
// 导航和引擎状态由画布外的页面组件呈现。
function header(t) {
  // 顶部状态栏是 DOM 浮层，canvas 的 y=0 就在它下面 —— 这里不再画任何东西，
  // 免得装饰线被状态栏盖住、或者变成一条悬在检索层上方的杂线。
}

function zoneTitle(x, y, no, zh, en, accent, dz = 0) {
  txt(no, x, y, MONO(600, 13), hexA(accent, .9));
  txt(zh, x + 22, y, F(700, 17 + dz), '#dbe7f3');
  txt(en, x + 22 + measure(zh, F(700, 17 + dz)) + 9, y - 1, MONO(400, 11), hexA(C.dim, .95));
  return y + 16;
}

/* ① 存储层 */
const taskStatuses = new Map([['planning','规划中'], ['planned','已规划'], ['running','分析中'], ['reviewed','审核阶段'],
  ['completed','已交付'], ['partial','部分交付'], ['failed','失败'], ['blocked','受阻']]);
const recallClients = new Map([['web','星云网页'], ['data-agent','data-agent'], ['mcp','MCP'], ['cli','CLI'], ['api','本地 API']]);
function summaryTime(value) {
  return value ? formatNebulaTime(value) || '—' : '—';
}

function isHistoricalRecall(recall) {
  return Boolean(recall?.historyId && recall.snapshotKey !== latestRecallKey);
}

function recallCaption(recall) {
  const source = recall.sample ? '试跑' : isHistoricalRecall(recall) ? '历史召回' : '最新命中';
  return [source, summaryTime(recall.at), '命中 ' + recall.global.total + ' 条', recall.profileRow?.analysis?.task, recall.query].filter(Boolean).join(' · ');
}

recallOut.addEventListener('click', async event => {
  if (event.target === recallOutScroll || recallPreview.disabled || recallDetailDialog.open) return;
  const { profileRow:snapshot, sample, historyId } = S.anim;
  hideRecallTooltip();
  if (!recallPreview.contains(event.target)) recallOutScroll.focus({preventScroll:true});
  else recallPreview.focus({preventScroll:true});
  recallDetailStatus.textContent = '';
  recallDetail.textContent = '正在读取检索详情…';
  recallDetailDialog.showModal();

  const request = new AbortController();
  recallDetailRequest = request;
  let row = snapshot;
  const id = snapshot.id ?? historyId;
  if (id && (!snapshot.scope || (snapshot.profile_snapshots?.length && !snapshot.applicable_profiles))) {
    try {
      const saved = await readHomeRecall(id, request.signal);
      // 同一查询再次执行时会保留原编号，弹窗仍使用首页当时显示的命中。
      row = saved.at === snapshot.at && saved.sequence === snapshot.sequence ? saved : {
        ...snapshot, scope:snapshot.scope ?? saved.scope, options:snapshot.options ?? saved.options
      };
    } catch {
      if (!request.signal.aborted) recallDetailStatus.textContent = '部分检索详情暂无法读取。';
    }
  }
  if (recallDetailRequest !== request || !recallDetailDialog.open) return;
  NebulaSearchHistory.renderDetail(recallDetail, row, {
    expandRecall:true, preview:sample, getItem:id => catalogGraph?.items.find(item => item.id === id),
    openHit(item) {
      if (item) memoryDetail.open(item);
      else recallDetailStatus.textContent = '当前记忆目录无法定位这条命中的原文。';
    }
  });
  recallDetail.scrollTop = 0;
});

recallDetailDialog.addEventListener('close', () => {
  if (!recallDetailDialog.open) recallDetailRequest?.abort();
});

recallOutScroll.addEventListener('keydown', event => {
  const direction = { ArrowUp:-1, ArrowDown:1 }[event.key];
  if (!direction) return;
  event.preventDefault();
  recallOutScroll.scrollBy(0, direction * recallOutScroll.clientHeight);
});

function updateRecallStatus() {
  void refreshHomeProfiles();
  recallOut.hidden = !S.anim;
  recallPreview.disabled = !(S.anim?.profileRow?.id || S.anim?.historyId || S.anim?.sample);
  returnLatestButton.hidden = !latestRecallKey || !isHistoricalRecall(S.anim);
  document.getElementById('homepage-recall-status').textContent = S.anim ? recallCaption(S.anim) : '暂无有命中的召回';
  hideFactTip();
  factSummary.hidden = !S.anim;
  if (!S.anim) return;
  const {query,global,recall_run} = S.anim;
  document.getElementById('home-recall-topic').textContent = query || '未记录检索原句';
  document.getElementById('home-recall-arm-values').textContent = global?.arms
    ? NebulaRecallDetails.summary(global.arms) : '未记录通道数';
  NebulaRecallDetails.render(conditionDetails,recall_run);
  document.getElementById('home-recall-conditions').textContent = recall_run
    ? [...conditionDetails.querySelectorAll('dd')].slice(0,2).map(node=>node.textContent).join(' · ') : '未记录';
}

const factSummary = document.getElementById('home-recall-summary');
const factTip = document.getElementById('home-recall-fact-tip');
const conditionDetails = document.createElement('div');
let tipOwner;
function hideFactTip() {
  tipOwner?.removeAttribute('aria-describedby');
  tipOwner = null;
  factTip.hidden = true;
}
function showFactTip(button) {
  hideFactTip();
  tipOwner = button;
  const value = button.querySelector('span');
  factTip.replaceChildren(value.id === 'home-recall-conditions' ? conditionDetails : value.textContent);
  button.setAttribute('aria-describedby',factTip.id);
  factTip.hidden = false;
  const rect = button.getBoundingClientRect();
  factTip.style.left = Math.max(4,Math.min(rect.left,innerWidth-factTip.offsetWidth-4))+'px';
  factTip.style.top = (rect.top > factTip.offsetHeight+6 ? rect.top-factTip.offsetHeight-4 : rect.bottom+4)+'px';
}
for (const button of factSummary.querySelectorAll('.recall-fact')) {
  for (const event of ['pointerenter','focus','click']) button.addEventListener(event,()=>showFactTip(button));
  button.addEventListener('pointerleave',hideFactTip);
  button.addEventListener('blur',hideFactTip);
}
document.addEventListener('pointerdown',event=>{if (tipOwner && !tipOwner.contains(event.target)) hideFactTip();});
document.addEventListener('keydown',event=>{if (event.key==='Escape') hideFactTip();});
window.addEventListener('resize',hideFactTip);

const knowledgeDispositions = {unused:'未采用', adopted:'采用', partial:'部分采用', unresolved:'待核实'};
const homeRecordDialog = document.getElementById('home-record-dialog');
const allHomeTasksButton = document.getElementById('home-task-all');
const clearHomeTask = document.getElementById('home-task-clear');
const allTaskRecallsButton = document.getElementById('home-recall-task-all');
const allHomeUsageButton = document.getElementById('home-knowledge-all');
let homeDialogKind;
allHomeTasksButton.addEventListener('click', () => openHomeRecordList('task'));
allHomeUsageButton.addEventListener('click', () => openHomeRecordList('knowledge'));
allTaskRecallsButton.addEventListener('click', () => openHomeRecordList('recall'));
clearHomeTask.addEventListener('click', () => chooseHomeTask(''));

function openHomeRecordList(kind) {
  homeDialogKind = kind;
  document.getElementById('home-record-title').textContent = {
    task:'分析与交付', recall:homepage?.taskFilter?.recallMode === 'task' ? '任务召回' : '目录内同期召回',
    knowledge:'记忆使用'
  }[kind];
  renderHomeList(document.getElementById('home-record-full'), kind, true);
  homeRecordDialog.showModal();
}

function homeText(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function homeNote(target, value) {
  target.append(homeText('div', value, 'home-record-note'));
}

function homeRow(tag, title) {
  const row = homeText(tag, '', 'home-record-line');
  row.title = title;
  row.append(homeText('span', title, 'home-record-label'));
  return row;
}

function homeProjectRow(tag, project, detail, status) {
  const row = homeText(tag, '', 'home-record-line home-task-columns');
  row.append(homeText('span', project, 'home-record-label'),
    homeText('span', detail, 'home-record-label'), status);
  return row;
}

function appendHomeHeading(target, title, status, source) {
  const row = homeRow('div', title);
  row.classList.add('home-record-head', 'home-recall-line');
  row.append(homeText('span', '时间', 'home-time-heading'));
  if (source) row.append(homeText('span', source, 'home-record-source'));
  row.append(homeText('span', status, 'home-record-status'));
  target.append(row);
}

function homeStatus(text, kind) {
  const status = homeText('span', '', 'home-record-status');
  status.append(homeBadge(text, kind));
  return status;
}

function homeBadge(text, kind) {
  const badge = homeText('span', text, 'home-record-badge');
  badge.dataset.kind = kind;
  return badge;
}

async function openHomeUsage(item) {
  let entry = item.memoryId && catalogGraph?.items.find(memory => memory.id === item.memoryId);
  if (!entry && item.memoryId && !catalogGraph) {
    await refreshCatalogGraph();
    entry = catalogGraph?.items.find(memory => memory.id === item.memoryId);
  }
  if (entry) {
    await memoryDetail.open(entry);
    return;
  }
  document.getElementById('home-usage-title').textContent = item.title;
  document.getElementById('home-usage-context').textContent =
    [item.project, item.taskId, knowledgeDispositions[item.disposition]].join(' · ');
  const dialog = document.getElementById('home-usage-unavailable');
  if (!dialog.open) dialog.showModal();
}

function homeUsageTable(items) {
  const tasks = new Map((homepage.tasks ?? []).map(task => [task.key, task]));
  const table = homeText('table', '', 'home-usage-table');
  table.setAttribute('aria-label', '记忆使用记录');
  const headers = table.createTHead().insertRow();
  for (const label of ['项目', '任务编号', '知识条目', '使用状态']) {
    const header = homeText('th', label);
    header.scope = 'col';
    headers.append(header);
  }
  const body = table.createTBody();
  for (const item of items) {
    const row = body.insertRow();
    const task = tasks.get(item.taskKey);
    const tip = task ? taskHoverText(task) : '';
    if (tip) row.title = tip;
    for (const value of [item.project, item.taskId]) {
      const cell = row.insertCell();
      cell.textContent = value;
      if (!tip) cell.title = value;
    }
    const title = catalogGraph?.items.find(memory => memory.id === item.memoryId)?.title ?? item.title;
    const link = homeText('button', title, 'home-usage-link');
    link.type = 'button';
    link.title = tip || title;
    link.addEventListener('click', () => openHomeUsage(item));
    row.insertCell().append(link);
    row.insertCell().append(homeBadge(knowledgeDispositions[item.disposition],
      item.disposition === 'adopted' ? 'positive' : 'pending'));
  }
  return table;
}

function chooseHomeTask(key) {
  selectedHomeTask = selectedHomeTask === key ? '' : key;
  if (homeDialogKind === 'task' && homeRecordDialog.open) homeRecordDialog.close();
  void refreshHomeProfiles();
  refreshHomepage();
}

const deliveryDialog = document.getElementById('home-delivery-dialog');
const deliveryBody = document.getElementById('home-delivery-body');
const outcomeNames = {unknown:'未记录', unavailable:'暂不可核验', rejected:'已驳回', superseded:'已替代', confirmation_pending:'待确认', not_authorized:'未授权', sync_pending:'待同步', reused:'复用', published:'已发布', conflict_pending:'待冲突审核', captured:'已提交', skipped:'已跳过', none:'无候选'};
async function deliveryRead(task, evidence) {
  const params = new URLSearchParams({task});
  if (evidence) params.set('evidence', evidence);
  const response = await fetch('/api/home/delivery?' + params, {cache:'no-store'});
  if (!response.ok) throw Error((await response.json()).error ?? '任务记录无法读取');
  return response.json();
}

function deliveryButton(parent, label, callback) {
  const button = homeText('button', label, 'tb-btn');
  button.type = 'button';
  button.addEventListener('click', callback);
  parent.append(button);
}

let deliveryGeneration = 0;
let deliverySnapshot = '';
let deliveryRefresh = 0;
async function showUsageRevision(parent,item) {
  const display = homeText('p','正在定位历史版本…');
  parent.append(display);
  try {
    if (!item.memoryId || !item.revision) throw Error();
    const request = async (operation, values) => {
      const response = await fetch(nebulaMemoryRequest(operation,values),{cache:'no-store'});
      if (!response.ok) throw Error();
      return response.json();
    };
    const {revisions} = await request('memory-revisions',{id:item.memoryId});
    let entry;
    const anchor = item.historicalMemoryId ?? item.memoryId;
    if (anchor.startsWith('business:')) entry = JSON.parse(anchor.slice(9))[1].split('/').at(-1);
    const number = /^v?(\d+)$/i.exec(item.revision)?.[1];
    const match = revisions.filter(row => row.revision_id === item.revision ||
      (number && row.track === 'memory' && row.version === Number(number) && (!entry || row.entry === entry)));
    if (match.length !== 1) throw Error();
    const {revision} = await request('memory-revision',{id:item.memoryId,revision_id:match[0].revision_id});
    display.style.whiteSpace='pre-wrap';
    display.textContent = [revision.snapshot.title,'版本 '+revision.version,revision.snapshot.body].filter(Boolean).join('\n');
  } catch { display.textContent='暂不能根据记录的版本标识定位历史原文。'; }
}
async function openHomeDelivery(quiet = false) {
  const task = homepage?.task;
  if (!task || task.key !== selectedHomeTask) return;
  const generation = ++deliveryGeneration;
  const scope = homepage.taskFilter.profileScope;
  const section = (label) => {
    const group = homeText('section', '');
    group.append(homeText('h3', label));
    deliveryBody.append(group);
    return group;
  };
  const note = (group, message) => group.append(homeText('p', message));
  document.getElementById('home-delivery-title').textContent = task.request ?? (task.project + ' · ' + task.id);
  if (!quiet) { deliveryBody.textContent = '正在读取…'; deliverySnapshot = ''; }
  if (!deliveryDialog.open) deliveryDialog.showModal();
  try {
    const detail = await deliveryRead(task.key);
    if (generation !== deliveryGeneration || !deliveryDialog.open || selectedHomeTask !== task.key) return;
    const signature = JSON.stringify([task,detail]);
    if (quiet && deliverySnapshot === signature) return;
    deliverySnapshot = signature;
    deliveryBody.replaceChildren();
    document.getElementById('home-delivery-title').textContent = detail.taskSummary?.request ?? task.request ?? task.id;
    note(deliveryBody, [task.project,task.id,detail.kind === 'formal' ? '正式分析' : '计算专项'].join(' · '));
    const result = section('交付结果');
    function renderFile(target,file) {
      if (!file.readable) { note(target, file.ref + '（'+(file.issue ?? '超过预览大小')+'）'); return; }
      deliveryButton(target, file.ref, async () => {
        try {
          const {name,data} = await deliveryRead(task.key,file.ref);
          const bytes = Uint8Array.from(atob(data), ch=>ch.charCodeAt(0));
          let preview = target.querySelector('pre');
          if (!preview) { preview = homeText('pre',''); target.append(preview); }
          preview.style.whiteSpace = 'pre-wrap';
          preview.style.overflowWrap = 'anywhere';
          if (/\.(md|sql|json|txt|csv)$/i.test(name)) preview.textContent = new TextDecoder().decode(bytes);
          else {
            const url = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
            const link = homeText('a',name);
            link.href = url;
            link.download = name;
            preview.replaceChildren(link);
            deliveryDialog.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});
            link.click();
          }
        } catch (error) { note(target,error.message || '记录当前不可读取'); }
      });
    }
    function renderFiles(target,group) {
      const files = detail.files.filter(file=>file.group === group);
      if (!files.length) note(target,'未记录');
      for (const file of files) renderFile(target,file);
    }
    renderFiles(result,'交付物');
    note(result, '交付状态  ' + (taskStatuses.get(task.status) ?? task.status));
    if (detail.taskSummary?.review_status) note(result, '交付审核  ' + ({self_checked:'已自检，未独立审核',independent_reviewed:'独立复核通过'}[detail.taskSummary.review_status] ?? detail.taskSummary.review_status));
    if (detail.kind === 'formal') {
      result.append(homeText('h4','报告稿'));
      renderFiles(result,'报告稿');
    }
    const capture = section(Array.isArray(detail.outcomes) ? '候选收录 · '+detail.outcomes.length+' 条' : '候选收录');
    const statuses = detail.receiptStatuses.map(s=>outcomeNames[s] ?? s).join('、');
    note(capture, '收录状态  ' + statuses);
    if (detail.receiptSource === 'nebula') note(capture,'星域签发  '+summaryTime(Date.parse(detail.issuedAt))+' · '+detail.receiptId);
    else if (detail.receiptSource === 'unavailable') note(capture,'星域回执当前无法核验');
    else if (detail.receiptStatus) note(capture,'本地任务回执  '+(outcomeNames[detail.receiptStatus] ?? detail.receiptStatus));
    if (!detail.outcomes) note(capture,'逐条结果未记录');
    else if (!detail.outcomes.length) note(capture,'0 条候选结果');
    const table = homeText('table','','delivery-outcomes');
    if (detail.outcomes?.length) {
      const header = table.createTHead().insertRow();
      for (const label of ['候选记忆','处理动作','发布状态']) {
        const cell = homeText('th',label);
        cell.scope = 'col';
        header.append(cell);
      }
      capture.append(table);
    }
    for (const item of detail.outcomes ?? []) {
      const body = table.createTBody();
      const summary = body.insertRow();
      const action = {new:'新增',conflict:'提交冲突审核',coexist:'并存',reuse:'复用',skip:'跳过'}[item.action]
        ?? item.action ?? (item.added ? '新增' : '未记录');
      const issued = outcomeNames[item.status] ?? item.status ?? '未记录';
      const current = outcomeNames[item.currentStatus] ?? item.currentStatus;
      for (const value of [item.candidate,action,current ?? issued]) summary.insertCell().textContent = value;
      const row = homeText('div','');
      if (item.outcomeId) note(row,'条目编号  '+item.outcomeId);
      if (item.currentStatus && item.status !== item.currentStatus) note(row,'签发时 '+issued+' → 当前 '+current);
      if (item.reason) note(row,'提交理由  '+item.reason);
      if (item.reviewDecision || item.reviewReason) note(row,'审核处理  '+[
        {accept:'接受',replace:'替代',coexist:'并存',reject:'驳回',PASS:'通过',FAIL:'驳回'}[item.reviewDecision] ?? item.reviewDecision,
        item.reviewReason,item.reviewedAt && summaryTime(Date.parse(item.reviewedAt))].filter(Boolean).join(' · '));
      if (item.currentAt && item.currentAt !== detail.issuedAt && item.currentAt !== item.reviewedAt)
        note(row,'最新变更  '+summaryTime(Date.parse(item.currentAt)));
      if (item.targetRevision) note(row,'比对时版本  '+item.targetRevision);
      if (item.memoryVersion && item.memoryId) deliveryButton(row,'签发时记忆版本 '+item.memoryVersion,()=>
        showUsageRevision(row,{memoryId:item.memoryId,historicalMemoryId:item.issuedMemoryId,revision:String(item.memoryVersion)}));
      if (item.currentVersion && item.memoryId) deliveryButton(row,'当前记忆版本 '+item.currentVersion,()=>
        showUsageRevision(row,{memoryId:item.memoryId,revision:String(item.currentVersion)}));
      if (item.memoryId) deliveryButton(row,'查看记忆',()=>openHomeUsage({title:item.candidate,project:task.project,taskId:task.id,
        memoryId:/^(business:|source-archive:|ordinary:)/.test(item.memoryId) ? item.memoryId :
          'business:'+JSON.stringify([scope.workspace_id,item.memoryId.startsWith('native/') ? item.memoryId : 'native/'+item.memoryId])}));
      if (item.reviewId) {
        const link = homeText('a','查看审核条目');
        link.href = '/memory-reviews?' + new URLSearchParams({workspace:scope.workspace_id,project:scope.project_id,
          context:scope.context_id, candidate:item.reviewId});
        row.append(link);
      }
      if (row.childElementCount) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = 3;
        cell.append(row);
      }
    }
    const evidence = section('检索与证据');
    function subsection(label) {
      const block = homeText('div','','delivery-evidence');
      block.append(homeText('h4',label));
      evidence.append(block);
      return block;
    }
    const counts = task.knowledge;
    const uses = subsection('记忆检索与使用');
    const recallTitle = homepage?.taskFilter?.recallMode === 'task' ? '任务检索' : '目录同期检索';
    note(uses, recallTitle + '  ' + (task.recallCount == null ? '未记录' : task.recallCount + ' 次') +
      '　检索命中  ' + (task.hitCount == null ? '未记录' : task.hitCount + ' 条次') + '　采用或部分采用  ' + (counts == null ? '未记录' : (counts.adopted + counts.partial) + ' 条'));
    for (const item of counts?.items ?? []) {
      const row = homeText('div','');
      uses.append(row);
      const title = catalogGraph?.items.find(record=>record.id===item.memoryId)?.title ?? item.title;
      deliveryButton(row,title + ' · ' + knowledgeDispositions[item.disposition],()=>openHomeUsage({...item,project:task.project,taskId:task.id}));
      if (item.revision) deliveryButton(row,'使用时版本 '+item.revision,()=>showUsageRevision(row,item));
      else row.append(homeText('span',' 使用时版本未记录'));
    }
    for (const group of ['审核证据','原始记录']) renderFiles(subsection(group),group);
    const sources = subsection('原始证据');
    const pairs = new Map();
    for (const file of detail.files.filter(file=>file.group === '原始证据')) {
      const key = /^(?:sql|evidence)\/(.+)\.(?:sql|json)$/i.exec(file.ref)?.[1] ?? file.ref;
      if (!pairs.has(key)) {
        const line = homeText('div','','delivery-file-row');
        sources.append(line);
        pairs.set(key,line);
      }
      renderFile(pairs.get(key),file);
    }
    if (!pairs.size) note(sources,'未记录');
  } catch { if (generation === deliveryGeneration) deliveryBody.textContent = '任务记录当前不可读取'; }
}
deliveryDialog.addEventListener('close',()=>{ deliveryGeneration++; clearInterval(deliveryRefresh); });
async function selectDelivery(key) {
  selectedHomeTask = key;
  if (homeDialogKind === 'task' && homeRecordDialog.open) homeRecordDialog.close();
  await refreshHomepage();
  if (selectedHomeTask !== key || homepage?.taskFilter?.key !== key) return;
  await openHomeDelivery();
  clearInterval(deliveryRefresh);
  if (deliveryDialog.open) deliveryRefresh = setInterval(()=>openHomeDelivery(true),5000);
}

function taskHoverText(item) {
  const title = item.project + ' · ' + item.id;
  if (item.active) return title + ' · ' + summaryTime(item.at);
  let duration = '—';
  if (item.startedAt != null && item.finishedAt >= item.startedAt) {
    const seconds = Math.floor((item.finishedAt - item.startedAt) / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    duration = hours ? hours + ' 小时 ' + minutes + ' 分' : minutes ? minutes + ' 分 ' + seconds % 60 + ' 秒' : seconds + ' 秒';
  }
  const startNote = {registration:'（任务登记）', contract:'（正式建档）', event:'（首条任务事件）'}[item.startSource] ?? '';
  const finishNote = item.finishSource === 'state' ? '（状态更新时间）' : '';
  const recallScope = item.startSource === 'registration' ? '按任务编号留档' : '目录内留档';
  const recalls = item.recallCount == null ? '暂无可核对记录' : item.recallCount + ' 次（' + recallScope + '，已去重）';
  const uses = item.usageCount == null ? '暂无可核对记录' : item.usageCount + ' 次（采用或部分采用）';
  return [title, '开始时间  ' + summaryTime(item.startedAt) + startNote, '结束时间  ' + summaryTime(item.finishedAt) + finishNote,
    '用时  ' + duration, '记忆召回  ' + recalls, '记忆使用  ' + uses, '业务目录  ' + (item.directory || '—')].join('\n');
}

function appendHomeBoundDirectories(target, limit) {
  if (limit <= 0) return;
  const links = (homepage.projectLinks ?? []).filter(item => item.directory).slice(0, limit);
  if (!links.length) {
    const setup = homeText('a', '查看项目接入', 'home-record-more');
    setup.href = '/memory-settings';
    target.append(setup);
    return;
  }
  const heading = homeProjectRow('div', '项目', '业务目录', homeText('span', '状态', 'home-record-status'));
  heading.classList.add('home-record-head');
  target.append(heading);
  for (const item of links) {
    const row = homeProjectRow('div', item.project, item.directory, homeStatus('已绑定', 'positive'));
    row.title = item.project + ' · ' + item.directory;
    target.append(row);
  }
}

function renderHomeList(target, kind, full = false) {
  const focusKey = target.contains(document.activeElement) && document.activeElement.dataset.taskKey;
  const focusRecall = target.contains(document.activeElement) && document.activeElement.dataset.recallId;
  const oldScroll = target.scrollTop;
  target.replaceChildren();
  if (!homepage) {
    homeNote(target, homepageUnavailable ? '摘要暂不可用' : '正在加载…');
    return;
  }
  const filter = homepage.taskFilter;
  let rows = [];
  let total = 0;
  if (kind === 'task') {
    rows = homepage.tasks ?? [];
    total = rows.length;
    const active = rows.filter(row => row.active);
    if (active.length) homeNote(target, active.length + ' 项在途');
    else if (!total) homeNote(target, '暂无任务记录');
    const visible = full ? rows : rows.slice(0, HOME_PREVIEW_LIMIT);
    if (visible.length) {
      const heading = homeProjectRow('div', '任务', '交付', homeText('span', '收录', 'home-record-status'));
      heading.classList.add('home-record-head','delivery-columns');
      target.append(heading);
    }
    for (const item of visible) {
      const statuses = item.captureStatuses ?? ['unknown'];
      const capture = statuses.map(s => outcomeNames[s] ?? s).join('、');
      const label = item.request ?? item.id;
      const row = homeProjectRow('button', label, taskStatuses.get(item.status) ?? item.status,
        homeStatus(capture,statuses.every(s=>['published','reused'].includes(s)) ? 'positive' : 'status'));
      row.classList.add('delivery-columns');
      row.setAttribute('aria-label',[item.project,label,item.id,capture].join(' · '));
      row.type = 'button';
      row.dataset.taskKey = item.key;
      row.title = [item.request,taskHoverText(item),'收录状态  '+capture].filter(Boolean).join('\n');
      row.setAttribute('aria-pressed', String(filter?.key === item.key));
      row.addEventListener('click', () => selectDelivery(item.key));
      target.append(row);
      if (focusKey && focusKey === item.key) row.focus({preventScroll:true});
    }
    if (!full) appendHomeBoundDirectories(target, HOME_PREVIEW_LIMIT - visible.length);
  } else if (kind === 'recall') {
    rows = homepage.recalls?.items ?? [];
    const exact = filter?.recallMode === 'task';
    if (filter && !full) homeNote(target, exact ? '任务召回' : '目录内同期召回');
    if (rows.length) appendHomeHeading(target, '检索内容', '命中', '来源');
    else if (exact) homeNote(target, filter.recallAvailable ? '此任务暂无检索记录' : '任务召回暂不可用');
    else homeNote(target, filter ? filter.recallAvailable ? '目录内同期暂无检索记录' : '暂无可核对的同期召回' : '暂无检索记录');
    for (const item of full ? rows : rows.slice(0, HOME_PREVIEW_LIMIT)) {
      const row = homeRow('button', item.query);
      row.classList.add('home-recall-line');
      row.append(homeText('time', item.at ? summaryTime(item.at) : '—', 'home-record-time'));
      const count = homeText('span', item.total + ' 条', 'home-record-count');
      count.dataset.hit = String(item.total > 0);
      row.append(homeBadge(recallClients.get(item.client) ?? item.client, 'source'), count);
      row.type = 'button';
      row.dataset.recallId = item.id;
      row.setAttribute('aria-pressed', String(S.anim?.historyId === item.id));
      row.addEventListener('click', () => {
        if (full) homeRecordDialog.close();
        chooseHomeRecall(item.id);
      });
      target.append(row);
      if (focusRecall === item.id) row.focus({preventScroll:true});
    }
  } else {
    rows = homepage.memoryUsage ?? [];
    total = rows.length;
    if (filter) homeNote(target, '所选任务的记忆使用');
    if (!total) homeNote(target, filter ? '此任务暂无记忆使用记录' : '暂无记忆使用记录');
    else target.append(homeUsageTable(full ? rows : rows.slice(0, HOME_PREVIEW_LIMIT)));
  }
  target.scrollTop = oldScroll;
}

function renderHomeRecords() {
  const tasks = homepage?.tasks ?? [];
  const filtered = Boolean(homepage?.taskFilter);
  const recallCount = homepage?.recalls?.total ?? 0;
  const usageCount = homepage?.memoryUsage?.length ?? 0;
  allHomeTasksButton.hidden = tasks.length <= HOME_PREVIEW_LIMIT;
  allHomeTasksButton.title = '查看全部（' + tasks.length + '）';
  clearHomeTask.hidden = !filtered;
  allHomeRecallsLink.hidden = filtered || recallCount <= HOME_PREVIEW_LIMIT;
  allTaskRecallsButton.hidden = !filtered || recallCount <= HOME_PREVIEW_LIMIT;
  allHomeRecallsLink.title = allTaskRecallsButton.title = '查看全部（' + recallCount + '）';
  allHomeUsageButton.hidden = usageCount <= HOME_PREVIEW_LIMIT;
  allHomeUsageButton.title = '查看全部（' + usageCount + '）';
  for (const kind of homeRecordKinds) {
    renderHomeList(document.getElementById('home-' + kind + '-rows'), kind);
  }
  if (homeRecordDialog.open) renderHomeList(document.getElementById('home-record-full'), homeDialogKind, true);
}

function layoutHomeRecords(scale) {
  const cvBox = cv.getBoundingClientRect();
  const wrapBox = cv.parentElement.getBoundingClientRect();
  const left = cvBox.left - wrapBox.left;
  const top = cvBox.top - wrapBox.top;
  layoutRecallScroll(scale,left,top);
  const out = recallOutGeometry();
  const summary = document.getElementById('home-recall-summary');
  const host = narrowHome.matches ? mobileRecall : cv.parentElement;
  if (summary.parentElement !== host) host.append(summary);
  summary.style.left = left + (CTX.x + 16) * scale + 'px';
  summary.style.top = top + (CTX.y + 29) * scale + 'px';
  summary.style.width = (CTX.w - 32) * scale + 'px';
  summary.style.fontSize = Math.min(15, 12 * scale) + 'px';
  const outRow = Math.round(recallOutScroll.scrollTop / (recallOutScroll.clientHeight || 1));
  recallOut.style.left = left + out.x * scale + 'px';
  recallOut.style.top = top + out.y * scale + 'px';
  recallOut.style.width = out.w * scale + 'px';
  recallOut.style.height = out.h * scale + 'px';
  recallOut.style.setProperty('--out-font-size', 12 * scale + 'px');
  recallOutScroll.scrollTop = outRow * recallOutScroll.clientHeight;
  const fontSize = Math.max(9, 11 * scale);
  const bodyTop = 31, bodyBottom = 9, gap = 7;
  const firstY = RAIL.y + 20;
  const compact = 70;
  // 等高卡片只随窗口尺寸调整，列表刷新时连线端点保持稳定。
  const available = H - FOOTER_H - 14 - firstY - 4 * gap - 2 * compact;
  const recordHeight = Math.min(192, Math.floor(available / homeRecordKinds.length));
  const heights = [compact, compact, ...homeRecordKinds.map(() => recordHeight)];
  let y = firstY;
  homeCardBoxes = heights.map(h => {
    const box = {x:RAIL.x, y, w:RAIL.w, h};
    y += h + gap;
    return box;
  });
  homeRecordKinds.forEach((kind, i) => {
    const target = document.getElementById('home-' + kind + '-rows');
    const box = homeCardBoxes[i + 2];
    target.style.left = left + (box.x + 14) * scale + 'px';
    target.style.width = (box.w - 28) * scale + 'px';
    target.style.setProperty('--record-size', fontSize + 'px');
    target.style.top = top + (box.y + bodyTop) * scale + 'px';
    target.style.height = (box.h - bodyTop - bodyBottom) * scale + 'px';
  });
  const titleActions = [
    [document.getElementById('home-task-actions'), homeCardBoxes[2], '分析与交付'],
    [homeRecallActions, homeCardBoxes[3], '记忆召回'],
    [allHomeUsageButton, homeCardBoxes[4], '记忆使用']
  ];
  for (const [action, box, title] of titleActions) {
    const offset = 26 + measure(title, F(700, 15));
    action.style.left = left + (box.x + offset) * scale + 'px';
    action.style.top = top + (box.y + 18) * scale + 'px';
    action.style.maxWidth = (box.w - offset - 75) * scale + 'px';
    action.style.setProperty('--title-action-size', Math.max(7, 10 * scale) + 'px');
  }
}
function storage() {
  const {x, w} = RAIL;
  const fallback = homepageUnavailable ? '摘要暂不可用' : '正在加载…';
  const connection = homepage?.connections;
  const memory = homepage?.memory;
  const cards = [
    ['项目接入', 'PROJECTS', C.cyan, connection
      ? `${fmt(connection.workspaces)} 个空间 · ${connection.products} 个产品 · ${connection.scenes} 个场景` : fallback,
      connection ? `已绑定 ${connection.boundProjects} 个项目 · ${connection.directories} 个业务目录` +
        (connection.unclassified ? ' · 未分类 ' + connection.unclassified : '') : 'data-agent'],
    ['记忆沉淀', 'MEMORY', C.amber, `${fmt(catalogGraph?.items.length)} 个记忆点`,
      (memory ? `${memory.pending}个记忆待确认` : '等待收录统计') +
      (memory?.latest ? ' · 最近入库 ' + memory.latest.project + ' / ' + memory.latest.title : '')],
    ['分析与交付', 'DELIVERY', C.rose],
    ['记忆召回', 'RECALL', C.pink],
    ['记忆使用', 'MEMORY USE', C.lime]
  ];
  const y = RAIL.y - 6;
  txt('业务与记忆', x + 14, y + 16, F(800, 18), '#eaf2fb');
  if (homepage?.partial || homepageUnavailable) {
    txt(homepageUnavailable ? '连接异常' : '部分记录不可读', x + w - 14, y + 14, F(400, 9), C.amber, 'right');
  }
  S.railRects = [];
  cards.forEach(([zh, en, col, value, sub], i) => {
    const box = homeCardBoxes[i];
    if (!box) return;
    const {y:cy,h} = box;
    S.railRects.push({...box, col, title:zh});
    panel(x, cy, w, h, '#7794ad', .28);
    const headerY = cy + 24;
    txt(zh, x + 18, headerY, F(700, 15), '#e9f1f9');
    txt(en, x + w - 16, headerY, MONO(500, 9), hexA(col, .9), 'right');
    if (value === undefined) return;
    const countFont = F(400, 10);
    txt(fitText(value, w - 36, countFont), x + 18, cy + 45, countFont, '#c4d4e2');
    txt(fitText(sub, w - 34, countFont), x + 18, cy + h - 9, countFont, '#9fbed2');
  });
}
