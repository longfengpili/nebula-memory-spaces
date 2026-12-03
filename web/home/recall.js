function verifiedRecallPath(result, target) {
  const linked = (a, b) => adj.get(a.id)?.some(([id]) => id === b.id);
  if (Array.isArray(result.graphPath)) {
    const route = result.graphPath.map(recallNode);
    return route.length >= 2 && route.length <= 3 && route.at(-1) === target &&
      route.every(Boolean) && new Set(route).size === route.length &&
      route.slice(1).every((node, i) => linked(route[i], node)) ? route : undefined;
  }

  // 旧记录只有起点标题和跳数。仅在目录里能唯一还原时才画出路径。
  const origin = result.graphReason?.match(/(?:^| · )关系关联：([^\n]+?)[（(][12]\s*跳[）)](?=\s*(?:·|$))/)?.[1];
  if (!origin || ![1, 2].includes(result.graphHops)) return;
  const routes = [];
  for (const seed of nodes) {
    if (seed === target || seed.text !== origin) continue;
    if (result.graphHops === 1) {
      if (linked(seed, target)) routes.push([seed, target]);
    } else {
      for (const id of new Set(adj.get(seed.id)?.map(([id]) => id))) {
        const via = nbyId.get(id);
        if (via && via !== seed && via !== target && linked(via, target)) routes.push([seed, via, target]);
      }
    }
    if (routes.length > 1) return;
  }
  if (routes.length === 1) return routes[0];
}

function updateRecallGraph() {
  const visible = new Set(), seeds = new Set(), edges = new Map(), hop = new Map();
  const paths = new Map(), routes = new Map();
  let unresolved = 0;
  for (const result of S.anim?.results ?? []) {
    const target = recallNode(result.id);
    if (!target) continue;
    visible.add(target);
    if (!paths.has(target.id)) paths.set(target.id, result.arm);
    const arms = [result.arm, ...(result.otherArms ?? [])];
    if (result.arm !== 'graph' && arms.some(arm => arm !== 'graph' && arm !== 'unknown')) seeds.add(target);
    if (!arms.includes('graph')) continue;
    const route = verifiedRecallPath(result, target);
    if (!route) { unresolved++; continue; }
    routes.set(result, route);
    seeds.add(route[0]);
    route.forEach((node, i) => {
      visible.add(node);
      hop.set(node.id, Math.min(hop.get(node.id) ?? i, i));
      if (i > 0) {
        const parent = route[i - 1];
        const key = JSON.stringify([parent.id, node.id].sort());
        edges.set(key, [parent, node]);
      }
    });
  }
  for (const seed of seeds) hop.set(seed.id, 0);
  S.recallGraph = {nodes:[...visible], seeds:[...seeds], edges:[...edges.values()], paths, routes, unresolved};
  const counts = [0,0,0];
  for (const depth of hop.values()) counts[depth]++;
  document.getElementById('home-recall-path-counts').textContent =
    `关系路径　起点 ${counts[0]} · 1 跳 ${counts[1]} · 2 跳 ${counts[2]}` +
    (unresolved ? ' · ' + unresolved + ' 条路径未定位' : '');
  // 点亮节点的最大基准半径：落点圈在 0.89·rMax，点亮节点必须留在它里面并留出间距
  let baseMaxR = 1;
  for (const n of nodes) {
    const bx = (n.bx !== undefined ? n.bx : n.x), by = (n.by !== undefined ? n.by : n.y), bz = (n.bz !== undefined ? n.bz : n.z);
    const r = Math.hypot(bx, by, bz);
    if (r > baseMaxR) baseMaxR = r;
  }
  // 分带（相对基准半径）：种子最内、2 跳最外；上限 0.80 留出 0.09 与落点圈的间距。
  const HOP_BAND = [[.32, .46], [.50, .64], [.66, .80]];
  for (const n of nodes) {
    n.hop = hop.has(n.id) ? hop.get(n.id) : 9;
    n.act = n.hop === 0 ? 1 : (n.hop < 9 ? Math.pow(.58, n.hop) : 0);
    // 先把上一轮的位移还原，再按本轮 hop 重算，避免多次召回累积漂移
    if (n.bx !== undefined) { n.x = n.bx; n.y = n.by; n.z = n.bz; }
    if (n.hop > 2) continue;
    // 以前是整体乘一个固定 pull（0.72/0.84/0.89）：同类节点本来挤在一处，乘完还是挤。
    // 现在按 hop 分带 + 每点确定性抖动（半径在带内随机、绕 z 轴小角度旋转），
    // 既把点亮的那几十个点铺开，又不让它们跑到落点圈外面去。
    const band = HOP_BAND[n.hop];
    const h1 = (hash(n.id) % 1000) / 1000;
    const h2 = ((hash(n.id + '#a') >>> 3) % 1000) / 1000;
    const rad = (band[0] + (band[1] - band[0]) * h1) * baseMaxR;
    const r0 = Math.hypot(n.x, n.y, n.z) || 1;
    const k = rad / r0;
    n.x *= k; n.y *= k; n.z *= k;
    const rot = (h2 - .5) * .30;          // ±0.15 rad 的角度微扰，打散同向堆积
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const nx = n.x * cs - n.y * sn, ny = n.x * sn + n.y * cs;
    n.x = nx; n.y = ny;
  }
}

/* ---------------- 召回事件 ---------------- */
let latestRecallKey = '';
let latestRecall = null;
let readingLatestRecall = false;
let historyRequest = null;
const returnLatestButton = document.getElementById('home-recall-latest');
const applicableProfilesButton = document.getElementById('home-applicable-profiles');
const homeProfileStatus = document.getElementById('homepage-profile-status');
let homeProfileKey = '', homeProfileCheckedAt = 0, homeProfileRequest = null;

function homeProjectContext() {
  const filter = homepage?.taskFilter;
  const scope = selectedHomeTask
    ? (filter?.key === selectedHomeTask ? filter.profileScope : null)
    : S.anim?.profileRow?.scope;
  if (!scope?.workspace_id || !scope.project_id) return null;
  const {workspace_id,project_id,context_id} = scope;
  return {workspace_id,project_id,...(context_id ? {context_id} : {})};
}

function setHomeProfileStatus(text) {
  if (homeProfileStatus.textContent !== text) homeProfileStatus.textContent = text;
}

async function refreshHomeProfiles() {
  const scope = homeProjectContext();
  applicableProfilesButton.hidden = !scope;
  const key = scope ? JSON.stringify(scope) : '';
  const scopeChanged = key !== homeProfileKey;
  if (!scopeChanged && (!scope || homeProfileRequest || Date.now() - homeProfileCheckedAt < 30000)) return;
  homeProfileKey = key;
  homeProfileRequest?.abort();
  homeProfileRequest = null;
  if (!scope) {
    setHomeProfileStatus('画像：未指定项目');
    return;
  }
  if (scopeChanged) setHomeProfileStatus('画像：正在加载…');
  const request = new AbortController();
  homeProfileRequest = request;
  try {
    const response = await fetch(nebulaMemoryRequest('applicable-profiles',{scope:'project',...scope}),{
      cache:'no-store', signal:AbortSignal.any([request.signal,AbortSignal.timeout(10000)])
    });
    if (!response.ok) throw new Error('项目画像暂不可读取');
    const {scope:actual,personal,workspace,project} = await response.json();
    if (!Object.entries(scope).every(([field,value])=>actual?.[field]===value) ||
        ![personal,workspace,project].every(Array.isArray)) throw new Error('项目画像响应范围不一致');
    if (homeProfileRequest === request) setHomeProfileStatus(
      '画像：个人 ' + personal.length + ' 条 · 空间 ' + workspace.length + ' 条 · 项目 ' + project.length + ' 条');
  } catch {
    if (homeProfileRequest === request) setHomeProfileStatus('画像：暂不可读取');
  } finally {
    if (homeProfileRequest === request) {
      homeProfileRequest = null;
      homeProfileCheckedAt = Date.now();
    }
  }
}
applicableProfilesButton.addEventListener('click',()=>{
  const scope = homeProjectContext();
  const project = selectedHomeTask ? homepage?.taskFilter?.project : S.anim?.profileRow?.scope?.project;
  if (scope) NebulaApplicableProfiles.open({scope:{...scope,project}});
});
document.addEventListener('applicable-profile-source',event=>{
  const item = catalogGraph?.items.find(entry=>entry.id===event.detail.id) ?? event.detail;
  memoryDetail.open(item);
});
const homeRecallActions = document.getElementById('home-recall-actions');
const allHomeRecallsLink = document.getElementById('home-recall-all');
returnLatestButton.addEventListener('click', returnToLatestRecall);
const recallSnapshotKey = ({ id, at, sequence }) => JSON.stringify([id, at, sequence]);
async function refreshLatestRecall() {
  if (readingLatestRecall) return;
  readingLatestRecall = true;
  try {
    const response = await fetch('/api/home/latest-search', { cache:'no-store', signal:AbortSignal.timeout(10000) });
    if (!response.ok) return;
    const { recall } = await response.json();
    latestRecall = recall;
    const key = recall?.hits?.length ? recallSnapshotKey(recall) : '';
    if (key === latestRecallKey) return;
    latestRecallKey = key;
    if (key && !historyRequest && !S.anim?.historyId) showRecallSnapshot(recall, false);
    else if (S.anim?.historyId) updateRecallStatus();
  } catch {
    // 短暂断线时保留当前画面，下一次轮询继续同步。
  } finally {
    readingLatestRecall = false;
  }
}

async function readHomeRecall(id, signal) {
  const response = await fetch(nebulaMemoryRequest('search-history-entry', {id}), {
    cache:'no-store', signal:AbortSignal.any([signal, AbortSignal.timeout(10000)])
  });
  if (!response.ok) throw new Error('无法读取这条检索历史');
  return response.json();
}

async function chooseHomeRecall(id) {
  historyRequest?.abort();
  const request = new AbortController();
  historyRequest = request;
  try {
    const row = await readHomeRecall(id, request.signal);
    if (historyRequest !== request) return;
    showRecallSnapshot(row, false, undefined, id);
    renderHomeList(document.getElementById('home-recall-rows'), 'recall');
  } catch {
    if (historyRequest === request) alert('无法读取这条检索历史，请重试。');
  } finally {
    if (historyRequest === request) historyRequest = null;
  }
}

function returnToLatestRecall() {
  historyRequest?.abort();
  historyRequest = null;
  if (latestRecall) showRecallSnapshot(latestRecall, false);
  else {
    S.anim = null;
    clearRecallFocus();
    renderRecallScroll([]);
    renderRecallOut([]);
    updateRecallGraph();
    updateRecallStatus();
  }
  renderHomeList(document.getElementById('home-recall-rows'), 'recall');
}

function showRecallSnapshot(snapshot, sample, latency, historyId) {
  const { query, at, hits = [], recall, recall_run, total = hits.length, unavailable } = snapshot;
  const categories = new Map(catalogGraph?.items.map(item => [item.id, NebulaGalaxy.memoryCategory(item)]));
  const signals = RECALL_STAGES.map(arm => [arm,
    new Map((recall?.[arm] ?? []).filter(hit => hit.id).map(hit => [hit.id, hit]))]);
  const results = hits.map(hit => {
    const matches = signals.filter(([, entries]) => entries.has(hit.id));
    const declared = hit.source === 'hindsight' ? 'hindsight' : hit.arm === 'activation' ? 'time' : hit.arm;
    const explained = matches.filter(([, entries]) => {
      const reason = entries.get(hit.id).reason;
      return reason && (hit.reason === reason || hit.reason?.startsWith(reason + ' · '));
    });
    // 旧快照可能只有命中路径和原因；证据不足时保留全部已知路径，用中性色表示。
    const arm = Object.hasOwn(RECALL_PATHS, declared) ? declared :
      explained.length === 1 ? explained[0][0] : matches.length === 1 ? matches[0][0] : 'unknown';
    const graph = matches.find(([path]) => path === 'graph')?.[1].get(hit.id);
    return {
      id:hit.id, text:hit.title, why:hit.reason, source:hit.source,
      kind:NebulaGalaxy.categoryLabels[categories.get(hit.id) ?? NebulaGalaxy.memoryCategory(hit)] ?? '记忆',
      arm, otherArms:matches.map(([path]) => path).filter(path => path !== arm),
      graphHops:graphRecallHops(graph, arm === 'graph' ? hit : undefined),
      graphPath:graph?.graph_path, graphReason:graph?.reason ?? (arm === 'graph' ? hit.reason : undefined)
    };
  });
  if (sample) for (const zone of ['pipeline', 'dynamics', 'cards', 'ctx', 'retrieve']) poke(zone, 1);
  onRecall({ query, at, sample, historyId, snapshotKey:recallSnapshotKey(snapshot), results, latency_ms:latency,
    recall_run, profileRow:snapshot, global:{ arms:recall ? Object.fromEntries(signals.map(([arm, ids]) => [arm, ids.size])) : null,
      total, unavailable:unavailable?.length ?? 0 } }, !sample);
}

function onRecall(m, replay) {
  hideRecallTooltip();
  clearRecallFocus();
  // 真实数据链：服务端已按 score 降序排好、并保留 source/arm/layer/kind 等字段。
  const results = m.results ?? [];
  renderRecallScroll(results);
  renderRecallOut(results);
  const t0 = replay ? performance.now() - 60000 : performance.now();
  S.anim = { t0, pathStarted:m.historyId || m.sample ? performance.now() : null, query: m.query || '', results, latency: m.latency_ms, at:m.at, sample:m.sample,
    historyId:m.historyId, snapshotKey:m.snapshotKey, global:m.global, recall_run:m.recall_run, profileRow:m.profileRow };
  updateRecallStatus();
  updateRecallGraph();

}

// 检索层、召回片段及其连线统一使用同一套路径颜色。
const RECALL_STAGES = ['lexical', 'time', 'graph', 'profile'];
const RECALL_PATHS = {
  lexical:    { label:'LEX', color:C.cyan, title:'词法匹配',
    rule:'查询词匹配记忆的标题、别名或正文中的术语时命中。' },
  time:       { label:'TIME', color:C.violet, title:'时效与版本',
    rule:'查询指定适用版本时匹配版本标记，要求最近收录时按收录时间匹配。' },
  activation: { label:'ACT', color:C.violet },
  graph:      { label:'GRAPH', color:C.lime, title:'关系扩展',
    rule:'从可靠命中的记忆出发，沿已有关系找到相关条目。每跨一条关系算一跳。' },
  profile:    { label:'PROFILE', color:C.amber, title:'画像',
    rule:'匹配当前范围内已标记为画像的稳定信息，例如项目长期适用的口径和约定。' },
  hindsight:  { label:'HIND', color:'#a4aeb9' }
};
const UNKNOWN_RECALL_PATH = { label:'路径未知', color:'#a4aeb9' };

function recallPath(arm) {
  return Object.hasOwn(RECALL_PATHS, arm) ? RECALL_PATHS[arm] : UNKNOWN_RECALL_PATH;
}

function graphRecallHops(signal, hit) {
  const hops = signal?.hop ?? hit?.hop;
  if (Number.isInteger(hops) && hops > 0) return hops;
  for (const reason of [signal?.reason, hit?.reason]) {
    const match = reason?.match(/(?:^| · )关系关联：[^\n]*?[（(]([1-9]\d*)\s*跳[）)](?=\s*(?:·|$))/);
    if (match) return Number(match[1]);
  }
}

const recallTooltip = document.getElementById('recall-path-tooltip');
const recallTooltipTitle = recallTooltip.querySelector('strong');
const recallTooltipRule = recallTooltip.querySelector('.recall-path-rule');
const recallTooltipHops = recallTooltip.querySelector('.recall-path-hops');
const diffusionFormula = 'A(v) = ∏ ( w^α · γ^hop )';
const diffusionFormulaFont = MONO(400, 10);

function hideRecallTooltip() {
  recallTooltip.hidden = true;
}

function recallResultTip(result, node) {
  const arms = result ? [result.arm, ...(result.otherArms ?? [])] : ['graph'];
  const badges = [...new Set(arms)]
    .filter(arm => Object.hasOwn(RECALL_PATHS, arm)).map(recallPath);
  if (!badges.length) badges.push(UNKNOWN_RECALL_PATH);
  return { title:result?.text || node?.text || '未命名记忆', badges, color:badges[0].color };
}

function recallPointTip(x, y) {
  const formulaRight = NET.x + NET.w - 18;
  const formulaBaseline = NET.y + NET.h - 16;
  if (y >= formulaBaseline - 16 && y <= formulaBaseline + 5 &&
      x <= formulaRight + 4 && x >= formulaRight - measure(diffusionFormula, diffusionFormulaFont) - 4) {
    return { title:'图扩散示意', color:C.violet,
      detail:'A(v) 是节点激活值，∏ 表示连乘。w 是关联权重，α 调节权重影响，γ 是衰减系数，hop 是经过的关联步数。',
      note:'项目记忆实际按「种子分 × 0.3 的跳数次方」计算关联分，最多扩展两跳。关联分参与召回排序。' };
  }
  let node, distance = 14;
  if (x >= NET.x && x <= NET.x + NET.w && y >= NET.y + 56 && y <= NET.y + NET.h - 20) {
    for (const item of displayedRecallNodes()) {
      const d = Math.hypot(item.sx - x, item.sy - y);
      if (d < distance) { node = item; distance = d; }
    }
  }
  if (node) return recallResultTip(S.anim?.results.find(result => recallNode(result.id) === node), node);
  if (Math.hypot(x - NET.cx - VIEW.recallCamera.x, y - NET.cy - VIEW.recallCamera.y) < 9) {
    return { title:'召回中心', detail:'实线连接直接命中的记忆和关系扩展起点。', color:C.cyan };
  }
  let pin;
  distance = 10;
  for (const item of S.recallPins ?? []) {
    const d = Math.hypot(item.x - x, item.y - y);
    if (d < distance) { pin = item; distance = d; }
  }
  return pin?.result ? recallResultTip(pin.result, recallNode(pin.result.id)) : pin;
}

function updateRecallTooltip(event) {
  if (event.buttons) { hideRecallTooltip(); return; }
  const bounds = cv.getBoundingClientRect();
  const x = (event.clientX - bounds.left) * W / bounds.width;
  const y = (event.clientY - bounds.top) * H / bounds.height;
  const find = rect => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
  const tag = S.recallTagRects?.find(find);
  const target = tag ?? S.stageRects?.find(find);
  const path = recallPath(target?.arm);
  const tip = path.title ? { title:path.label + ' · ' + path.title, detail:path.rule, color:path.color,
    note:tag?.arm === 'graph' ? (tag.graphHops ? `本次命中 ${tag.graphHops} 跳` : '本次召回记录未提供跳数') : '' } : recallPointTip(x, y);
  if (!tip) { hideRecallTooltip(); return; }
  const badges = (tip.badges ?? []).map(({label, color}) => {
    const badge = document.createElement('span');
    badge.className = 'recall-tip-badge';
    badge.textContent = label;
    badge.style.color = color;
    badge.style.borderColor = hexA(color, .45);
    badge.style.backgroundColor = hexA(color, .12);
    return badge;
  });
  recallTooltipTitle.classList.toggle('has-badges', badges.length > 0);
  recallTooltipTitle.replaceChildren(...badges.flatMap(badge => [badge, ' ']), (badges.length ? '· ' : '') + tip.title);
  recallTooltipRule.hidden = !tip.detail;
  recallTooltipRule.textContent = tip.detail ?? '';
  recallTooltipHops.hidden = !tip.note;
  recallTooltipHops.textContent = tip.note ?? '';
  recallTooltip.style.borderColor = hexA(tip.color, .6);
  recallTooltip.hidden = false;
  const {offsetWidth:width, offsetHeight:height} = recallTooltip;
  const left = clamp(event.clientX + 12, 8, innerWidth - width - 8);
  const below = event.clientY + 14;
  const top = below + height <= innerHeight - 8 ? below : Math.max(8, event.clientY - height - 10);
  recallTooltip.style.left = left + 'px';
  recallTooltip.style.top = top + 'px';
}
cv.addEventListener('pointermove', updateRecallTooltip);
cv.addEventListener('pointerup', updateRecallTooltip);
cv.addEventListener('pointerleave', hideRecallTooltip);
cv.addEventListener('pointerdown', hideRecallTooltip);
recallScroll.addEventListener('pointermove', updateRecallTooltip);
recallScroll.addEventListener('pointerleave', hideRecallTooltip);
recallScroll.addEventListener('scroll', hideRecallTooltip, {passive:true});
addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  hideRecallTooltip();
  if (!document.querySelector('dialog[open]')) clearRecallFocus();
});

/* 显示用分数：排序已经用 RRF（score = 1/(60+rank)，量级 0.016~0.033，可读性差），
   这里展示原始相关度分 rawScore（0~1 或 Hindsight 语义分），缺少时使用 score。 */
function dispScore(r) {
  if (!r) return 0;
  return Number(r.rawScore != null ? r.rawScore : r.score) || 0;
}
