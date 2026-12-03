"use strict";
/* ============================================================
   类脑记忆引擎 · 实时面板
   数据源：本机 8898 面板服务的 /api/runtime/events (SSE)
   （native 由 Hindsight HTTP API + DSH 会话文件聚合；legacy 转发旧版 live_server.py）
   ============================================================ */
const W = 1600;
let H = 900;
const cv = document.getElementById('c');
const ctx = cv.getContext('2d');
const recallOut = document.getElementById('home-recall-out');
const recallOutScroll = document.getElementById('home-recall-out-scroll');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let recallOutPlayback;
const recallPreview = document.getElementById('home-recall-preview');
const recallDetailDialog = document.getElementById('home-recall-detail-dialog');
const recallDetail = document.getElementById('home-recall-detail');
const recallDetailStatus = document.getElementById('home-recall-detail-status');
let recallDetailRequest;
const recallScroll = document.getElementById('home-recall-scroll');
const recallCardStatus = document.getElementById('recall-card-status');
let recallCardStatusTimer;
let recallScrollScale = 1;
const FOOTER_H = 62, RAIL_W = 380, RAIL_X = 24, GAP = 14;
// 右栏一屏预留的召回卡数量（数据链卡另占顶部固定高度）
const CARD_COUNT = 4;
const RAIL = { x: RAIL_X, y: 86, w: RAIL_W };
const homeRecordKinds = ['task', 'recall', 'knowledge'];
let homeCardBoxes = [];
let RET = { x: 0, y: 0, w: 0, h: 0 };
let NET = { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 };
let CARDS = { x: 0, y: 0, w: 0, h: 0 };
let CTX = { x: 0, y: 0, w: 0, h: 0 };
let CHAIN_BOX = { x: 0, y: 0, w: 0, h: 0 };
// 召回卡片行几何由 layout() 决定（行距固定，框高按内容算，不留死空）
let CARD_GEOM = { chh: 80, gap: 18 };

function layout() {
  const mainX = RAIL_X + RAIL_W + GAP + 8;
  const mainW = W - mainX - 24;
  const cardsW = Math.round(mainW * 0.30);
  const netW = mainW - cardsW - GAP;
  const retH = 184, ctxH = 94;   // +28px 给 RRF 融合指示带（原 156，四臂下方无空间显示融合过程）
  const y0 = 26;
  const bottom = H - FOOTER_H;
  RET = { x: mainX, y: y0 - 12, w: mainW, h: retH + 12, cy: y0 };
  const dynY = y0 + retH + GAP;
  const dynH = bottom - ctxH - GAP - dynY;
  // 动力学层与召回片段框体各减 20px（宽度不动）：两块底边对齐，
  // 省出的 20px 变成它们与拼上下文之间的间距。CHAIN_BOX / CARDS 都由 netH 推导，
  // 所以数据链、召回卡、以及那条双线的端口坐标都会跟着新高度重算。
  const SHRINK = 20;
  const netH = dynH - SHRINK;
  NET = { x: mainX, y: dynY, w: netW, h: netH, cx: mainX + Math.round(netW / 2), cy: dynY + Math.round(netH / 2) };
  // 右栏上下两块：召回片段先按「刚好放下 4 张卡」取高度 —— 行距固定、不再靠拉大
  // 卡片间隙去填满框（那正是之前卡片下面那片死空的来源）；省下的高度全给数据链。
  // 两块加起来始终等于 netH，所以底边仍与动力学层对齐。
  const CHAIN_MIN = 172, CARD_GAP = 18, CARD_CHH = 80;   // 80 = 1.1.12 的召回卡片行高，保持不变
  // 数据链要放得下 4 行且每行 ≥26px：38(标题) + 12(底) + 4×26 + 3×11(行距) = 187。
  // 之前固定按 172 兜底，窗口偏宽时内区不够，最后一行会顶出框体。
  const CHAIN_NEED = 38 + 12 + 4 * 26 + 3 * 11;
  let chh = CARD_CHH;
  let cardsH = 38 + CARD_COUNT * chh + (CARD_COUNT - 1) * CARD_GAP + 12;
  if (netH - GAP - cardsH < CHAIN_NEED) {
    // 窗口很矮时优先保住数据链的最小高度，才把召回卡片行高压下来（下限 56）
    chh = Math.round(clamp((netH - GAP - CHAIN_NEED - 38 - 12 - (CARD_COUNT - 1) * CARD_GAP) / CARD_COUNT, 56, CARD_CHH));
    cardsH = 38 + CARD_COUNT * chh + (CARD_COUNT - 1) * CARD_GAP + 12;
  }
  // 召回片段这一块只按内容占高，剩下的**全部**给数据链的 4 张小卡（行高均分、间隙固定 11px）
  const chainH = netH - GAP - cardsH;
  CARD_GEOM = { chh, gap: CARD_GAP };
  CHAIN_BOX = { x: mainX + netW + GAP, y: dynY, w: cardsW, h: chainH };
  CARDS = { x: CHAIN_BOX.x, y: dynY + chainH + GAP, w: cardsW, h: cardsH };
  CTX = { x: mainX, y: bottom - ctxH, w: mainW, h: ctxH };
}

const narrowHome = matchMedia('(max-width:700px)');
const recallRows = document.getElementById('home-recall-rows');
const mobileRecall = document.getElementById('mobile-recall');
const toggleBoard = document.getElementById('toggle-board');
let showFullBoard = false;
function fit() {
  const compact = narrowHome.matches && !showFullBoard;
  document.body.classList.toggle('galaxy-view', compact);
  toggleBoard.textContent = compact ? '查看完整面板' : '返回星图';
  if (compact && recallRows.parentElement !== mobileRecall) mobileRecall.append(recallRows);
  if (!compact && recallRows.parentElement === mobileRecall) document.getElementById('home-recall-actions').after(recallRows);
  hideRecallTooltip();
  const winW = cv.parentElement.clientWidth, winH = cv.parentElement.clientHeight;
  if (!winW || !winH) return;
  // 画布尺寸以导航和状态栏之间的实际空间为准。
  H = Math.round(clamp(Math.round(W * winH / winW), 820, 1320));
  layout();
  const s = compact ? Math.min(winW / NET.w, winH / NET.h) : Math.min(winW / W, winH / H);
  cv.style.left = compact ? (winW / 2 - NET.cx * s) + 'px' : '';
  cv.style.top = compact ? (winH / 2 - NET.cy * s) + 'px' : '';
  cv.style.clipPath = compact ? 'inset(' + [NET.y, W-NET.x-NET.w, H-NET.y-NET.h, NET.x].map(v=>v*s+'px').join(' ') + ')' : '';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // 超采样：窗口比设计宽小时（DSH 面板 iframe 只有 ~1030px，s≈0.64），
  // 若按 1:1 光栅化，14px 的中文被直接画进 9 个设备像素 —— 笔画互相吃掉，糊成一团。
  // 这里让位图密度高于显示密度（小窗口时最多 1.75 倍），再由浏览器平滑下采样：
  // 字会变"软"但笔画保得住，这是 canvas 上唯一能真正改善小字号可读性的手段。
  // 再设一道总像素闸（≤4200 万）：4K 全屏 + dpr2 时 1.75 倍会到 6000 万以上，
  // 显存和每帧重绘都会顶不住，宁可退回按显示密度画。
  const over = s < .9 ? 1.75 : 1;
  const maxPx = Math.sqrt(42e6 / (W * H));
  const px = Math.max(Math.max(.25, s * dpr), Math.min(s * over, maxPx) * dpr);
  cv.width = Math.round(W * px); cv.height = Math.round(H * px);
  cv.style.width = (W * s) + 'px';
  cv.style.height = (H * s) + 'px';
  layoutHomeRecords(s);
  ctx.setTransform(px, 0, 0, px, 0, 0);
  // 下采样时的插值质量：低端浏览器默认可能取 nearest，务必显式打开平滑
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
}
addEventListener('resize', fit);
toggleBoard.onclick = () => { showFullBoard = !showFullBoard; fit(); };
new ResizeObserver(fit).observe(cv.parentElement);

/* 星云视觉参数（对应参考资料里的 minRadius/maxRadius/glowIntensity/lineWidth/particleCount） */
const NEB = {
  minRadius: 1.4, maxRadius: 3.8,      // 节点半径基准范围
  glowIntensity: .7,                    // 激活点光晕强度
  lineWidth: 1, lineOpacity: 1,         // 神经丝连线
  particleCount: 260, particleSpeed: .012,
  halfLife: 45, grace: 7, minWeight: .08,
  coreRadius: 26
};
const VIEW = { yaw: 0, pitch: 0, zoom: 1, drag: null, hover: null, pick: null, mouse: null,
  recallFocus:null, recallCamera:{x:0,y:0,scale:1,at:0} };

const C = {
  bg: '#05070c', panel: 'rgba(11,18,28,.72)', panel2: 'rgba(15,24,36,.85)',
  line: 'rgba(120,180,220,.14)', text: '#dbe7f3', dim: '#b8cdde', faint: '#8ba3b8', mute: '#b4cadb',
  cyan: '#38e1ff', violet: '#a78bfa', lime: '#a3e635', amber: '#fbbf24', mint: '#5eead4',
  pink: '#f472b6', rose: '#f9a8d4', blue: '#60a5fa', red: '#fb7185'
};
// 面板按 1600px 设计宽绘制，但在 DSH 里只有 ~1030px 宽，整体被缩到 0.64 显示：
// 设计稿 10px 的字落地只有 6.4px，这才是「看着很暗」的真正原因（不是配色，对比度已全部 ≥5.9:1）。
// 字号补偿：面板按 1600 设计宽画，窗口化时整体缩放 s<1，文字跟着缩（1050 宽时只剩 .66 倍），
// 全屏时 s≈1 所以清楚 —— 这就是"全屏清楚、窗口化糊"的根源。
// 两步处理：① 正文类字号抬 2.6（画进设计稿时就已经更大）；② fit() 里按 s 做超采样，
// 小字号被平滑下采样而不是直接栅格化成马赛克。注意不能乘到 measure() 之外的尺寸上，否则版式会撑破。
const TXT_BOOST = 2.6;
const boostFont = (s) => (s <= 16 ? s + TXT_BOOST : s);
const px1 = (n) => `${Math.round(n * 10) / 10}px`;
const F = (w, s) => `${w} ${px1(boostFont(s) + 1)} "Microsoft YaHei","PingFang SC",system-ui,sans-serif`;
const MONO = (w, s) => `${w} ${px1(boostFont(s) + 1)} "Cascadia Mono",Consolas,ui-monospace,monospace`;
const hexA = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
};
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const ease = t => 1 - Math.pow(1 - t, 3);

function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function panel(x, y, w, h, accent, alpha) {
  ctx.save();
  rr(x, y, w, h, 10);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, 'rgba(13,21,32,.96)'); g.addColorStop(1, 'rgba(6,10,16,.96)');
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = accent ? hexA(accent, alpha == null ? .30 : alpha) : C.line;
  ctx.lineWidth = 1; ctx.stroke();
  ctx.restore();
}
function txt(s, x, y, font, fill, align, alpha) {
  ctx.save();
  if (alpha != null) ctx.globalAlpha = alpha;
  ctx.font = font; ctx.fillStyle = fill; ctx.textAlign = align || 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(s, x, y);
  ctx.restore();
}
function glow(col, blur) { ctx.shadowColor = col; ctx.shadowBlur = blur; }
function noGlow() { ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; }
function line(x1, y1, x2, y2, col, w, a) {
  ctx.save(); ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
  ctx.globalAlpha = a; ctx.strokeStyle = col; ctx.lineWidth = w;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.restore();
}
/* ---------------- 板块活动闪烁 ---------------- */
const ACT = { last: {}, amp: {}, prev: {} };
function poke(key, amp) {
  ACT.last[key] = performance.now();
  ACT.amp[key] = Math.max(ACT.amp[key] || 0, amp == null ? 1 : amp);
}
function active(key, tau) {
  const last = ACT.last[key];
  if (!last) return 0;
  const dt = (performance.now() - last) / 1000;
  const a = (ACT.amp[key] || 1) * Math.exp(-dt / (tau || 2.4));
  return a < .015 ? 0 : a;
}
// 整块边框闪烁：mode 决定节奏，a 是活动强度
function borderPulse(x, y, w, h, col, a, freq, mode, r) {
  if (a <= .01) return;
  const t = performance.now() / 1000;
  let k;
  if (mode === 'beat') k = Math.pow(Math.abs(Math.sin(t * (freq || 1.4) * Math.PI)), 3);            // 双拍
  else if (mode === 'strobe') k = Math.sin(t * (freq || 3) * 6.283) > 0 ? 1 : .12;                  // 快闪
  else if (mode === 'pulse') k = Math.pow(.5 + .5 * Math.sin(t * (freq || 1.3) * 6.283), 2);        // 呼吸
  else k = .55 + .45 * Math.sin(t * (freq || 1.1) * 6.283);                                          // 缓波
  const al = clamp(.10 + .80 * a * k);
  ctx.save();
  ctx.lineWidth = 2;
  ctx.strokeStyle = hexA(col, al);
  ctx.shadowColor = hexA(col, .55 * a); ctx.shadowBlur = 12 * a;
  rr(x + .5, y + .5, w - 1, h - 1, r == null ? 10 : r);
  ctx.stroke();
  ctx.restore();
}

function fitText(str, maxW, font) {
  ctx.save(); ctx.font = font;
  let out = str || '';
  if (ctx.measureText(out).width <= maxW) { ctx.restore(); return out; }
  while (out.length > 1 && ctx.measureText(out + '…').width > maxW) out = out.slice(0, -1);
  ctx.restore(); return out + '…';
}
function measure(s, font) { ctx.save(); ctx.font = font; const w = ctx.measureText(s).width; ctx.restore(); return w; }

/* 贪心折行：中文按字断行即可。maxLines 行封顶，最后一行超宽就截断加省略号。 */
function wrapText(str, maxW, font, maxLines) {
  ctx.save(); ctx.font = font;
  const s = String(str || '');
  const out = [];
  let line = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (line && ctx.measureText(line + ch).width > maxW) {
      out.push(line);
      if (out.length >= maxLines - 1) {
        const rest = s.slice(i);
        let tail = rest;
        while (tail && ctx.measureText(tail + '…').width > maxW) tail = tail.slice(0, -1);
        out.push(tail + (tail.length < rest.length ? '…' : ''));
        line = '';
        break;
      }
      line = ch;
    } else line += ch;
  }
  if (line) out.push(line);
  ctx.restore();
  return out.slice(0, maxLines);
}
/* 短连线（卡内版「连线规」）：全局管线的规则是
     写入 = 实线 + 彗尾粒子朝内   /   召回·读取 = 虚线 + 彗尾粒子朝外
   卡内的小卡片之间只有几个像素的缝，画不了整条管线，但保留同三件事：
   线型表达读/写方向、沿线流动的彗尾粒子表达流向、两端端点圆点表达接触点。
   dashed=true 表示「读侧派生统计」，false 表示「实流向」；粒子一律从 (x1,y1) 流向 (x2,y2)。 */
function flowLink(x1, y1, x2, y2, col, dashed, t, seed) {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1;
  // 短连线（卡间 11~26px）放不下 2 个粒子 + 3 段拖尾，会糊成一串点：
  // 按长度降级成 1 个粒子 + 1 段拖尾，端点也缩小，保证还是一"线"而不是一"串"。
  const short = L < 90;
  const at = (u) => ({ x: x1 + (x2 - x1) * u, y: y1 + (y2 - y1) * u });
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
  if (dashed) ctx.setLineDash(short ? [3, 3] : [4, 4]);
  ctx.strokeStyle = hexA(col, dashed ? .20 : .26); ctx.lineWidth = 1.2; ctx.stroke();
  ctx.setLineDash([]);
  // 彗尾粒子：和 PIPE 同一套观感（亮点 + 递减拖尾），短连线降级
  const parts = short ? 1 : 2, trails = short ? 1 : 3;
  for (let j = 0; j < parts; j++) {
    const u = (t * .42 + j * .5 + (seed || 0) * .17) % 1;
    for (let b = trails; b >= 1; b--) {
      const q = at(Math.max(0, u - b * (short ? .18 : .07)));
      ctx.beginPath(); ctx.arc(q.x, q.y, (short ? 1.6 : 2) - b * .35, 0, 6.3);
      ctx.fillStyle = hexA(col, (short ? .22 : .26) - b * .06); ctx.fill();
    }
    const p = at(u);
    ctx.beginPath(); ctx.arc(p.x, p.y, short ? 1.3 : 1.5, 0, 6.3);
    ctx.fillStyle = hexA(col, .95); ctx.fill();
  }
  // 两端端点（接触点）
  for (const p of [at(0), at(1)]) {
    const r0 = short ? 2.4 : 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, r0, 0, 6.3); ctx.fillStyle = hexA(col, .10); ctx.fill();
    ctx.beginPath(); ctx.arc(p.x, p.y, short ? 1.7 : 2.1, 0, 6.3); ctx.fillStyle = hexA(col, .78); ctx.fill();
  }
  ctx.restore();
}

const fmt = n => (n == null ? '—' : n.toLocaleString('en-US'));
const short = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);

/* ---------------- 状态 ---------------- */
const S = {
  layers: null,
  counts: {}, delta: {}, spark: { units: new Array(60).fill(0), links: new Array(60).fill(0), traces: new Array(60).fill(0) },
  recallCoolUntil: 0,   // 召回冷却截止（performance.now 基准）：完成后再等一会才允许下一次，防连点打爆 DB 连接池
  compacting: false,    // 压缩进行中（防重复触发）
  anim: null,          // 最近一次召回
  connected: false,
  booted: false,      // 首帧数据（hello / 首次 /api/runtime/state）到达前为 false，驱动加载覆盖层
  db: true,
  version: '',
  mode: 'legacy',
  bank: '',
  errs: {},
  errDetail: {},
  lastT: performance.now(),
  clock0: Date.now(),
  query: '',
  rev: 0,
};

/* ---------------- 网络布局 ---------------- */
let nodes = [], nbyId = new Map(), adj = new Map();

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0);
}
const memoryCategoryColors = {
  profile:'#75d9b4', knowledge:'#f4c77f', company:'#98ed6c',
  project:'#4be5ee', source:'#86bdff'
};
let catalogGraph = null;
let homepage = null;
let homepageUnavailable = false;
let homepageRequest = 0;
const HOME_PREVIEW_LIMIT = 5;
let selectedHomeTask = '';

async function refreshHomepage() {
  const request = ++homepageRequest;
  try {
    const params = new URLSearchParams();
    if (selectedHomeTask) params.set('task', selectedHomeTask);
    const response = await fetch('/api/home/summary?' + params, {
      cache:'no-store', signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('首页摘要暂不可用');
    const next = await response.json();
    if (request !== homepageRequest) return;
    if (selectedHomeTask && !next.taskFilter) selectedHomeTask = '';
    const changed = homepageUnavailable || JSON.stringify(homepage) !== JSON.stringify(next);
    homepage = next;
    homepageUnavailable = false;
    void refreshHomeProfiles();
    if (changed) renderHomeRecords();
  } catch {
    if (request !== homepageRequest) return;
    homepageUnavailable = true;
    renderHomeRecords();
  }
}
let catalogRevision = '';
let primaryNodePrefix = '';
let catalogUnavailable = false;
let catalogLoading = false;

function recallNode(id) {
  return nbyId.get(id) || (primaryNodePrefix ? nbyId.get(primaryNodePrefix + id) : undefined);
}

function displayedRecallNodes() {
  return S.recallGraph?.nodes ?? [];
}

async function refreshCatalogGraph() {
  if (catalogLoading) return;
  catalogLoading = true;
  try {
    const response = await fetch('/api/memories', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('记忆目录暂不可用');
    const data = await response.json();
    catalogUnavailable = data.unavailable.length > 0;
    const graph = { ...NebulaGalaxy.catalogGraph(data), sourceAnchors:data.sourceAnchors ?? {} };
    const revision = JSON.stringify([graph, data.primaryNodePrefix]);
    if (revision === catalogRevision) return;
    primaryNodePrefix = data.primaryNodePrefix || '';
    const picked = VIEW.pick?.id;
    const kinds = { project:'observation', company:'world', source:'world' };
    buildGraph({ nodes:graph.items.map(item => ({
      id:item.id, text:item.title, fact_type:kinds[item.level],
      category:NebulaGalaxy.memoryCategory(item),
      business:item.level === 'ordinary' ? undefined : item
    })), edges:graph.edges });
    catalogGraph = graph;
    catalogRevision = revision;
    if (homepage?.memoryUsage?.length) renderHomeRecords();
    VIEW.pick = nbyId.get(picked) || null;
    updateRecallGraph();
    SPOT.key = '';
  } catch {
    catalogUnavailable = true;
  } finally {
    catalogLoading = false;
  }
}

const memoryDetail = createMemoryDetail({
  getCatalog: () => catalogGraph,
  refreshCatalog: refreshCatalogGraph
});

function openMemoryNode(node, opener = cv) {
  const item = catalogGraph?.items.find(entry => entry.id === node?.id);
  if (!item) return;
  hideRecallTooltip();
  if (!document.getElementById('detail').open) opener.focus({ preventScroll:true });
  return memoryDetail.open(item);
}

function buildGraph(g) {
  const NEB_K = clamp(Math.min(NET.w, NET.h) / 560, 1, 2.2);
  const cx = NET.cx - 10, cy = NET.cy + 2;
  const centers = [
    [cx - 118, cy - 96], [cx + 122, cy - 26], [cx - 16, cy + 128]
  ];
  const grpOf = f => f === 'observation' ? 1 : f === 'world' ? 2 : 0;
  nodes = g.nodes.map((n, i) => {
    const h = hash(n.id);
    const grp = grpOf(n.fact_type);
    const a = ((h % 10000) / 10000) * Math.PI * 2;
    const rad = Math.sqrt((h >>> 7) % 10000) / 100 * 120;
    const c0 = centers[grp];
    const bx = c0[0] + Math.cos(a) * rad, by = c0[1] + Math.sin(a) * rad * .86, bz = 0;
    return {
      id: n.id, text: n.text || '', fact: n.fact_type || 'experience', g: grp, w: n.w || 1,
      business: n.business, category:n.category,
      // bx/by/bz 是簇内基准坐标；x/y/z 是每帧实际用的坐标（种子会被往内收，见 updateRecallGraph）
      bx, by, bz,
      x: bx, y: by, z: bz,
      r: 2.4, deg: 0,
      ph: ((h >>> 3) % 1000) / 1000 * 6.28,
      seen: 1,
      hop: 9, act: 0
    };
  });
  nbyId = new Map(nodes.map(n => [n.id, n]));
  adj = new Map(nodes.map(n => [n.id, []]));
  for (const [a, b, w] of g.edges) {
    const A = nbyId.get(a), B = nbyId.get(b);
    if (!A || !B) continue;
    adj.get(a).push([b, w]); adj.get(b).push([a, w]);
    A.deg++; B.deg++;
  }
  nodes.forEach(n => { n.r = 1.8 + Math.min(3.8, Math.sqrt(n.deg) * .95); });
  // 三维星云：方向按 fact_type 分三个扇区，半径按有效权重分层（权重大 → 靠近核心）
  // 用「权重的分位」而不是线性值分层：权重差异很小也能拉开内外圈
  const wSorted = nodes.map(n => n.w).sort((a, b) => a - b);
  const rankOf = w => {
    let lo = 0, hi = wSorted.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (wSorted[m] < w) lo = m + 1; else hi = m; }
    return lo / Math.max(1, wSorted.length - 1);
  };
  const counters = [0, 0, 0];
  const order = nodes.slice().sort((a, b) => (hash(a.id) % 997) - (hash(b.id) % 997));
  const lobes = [[-1, -.55, .1], [1, -.12, .55], [-.15, .95, -.6]];
  for (const n of order) {
    const k = counters[n.g]++;
    const h = hash(n.id);
    const wn = rankOf(n.w);                                        // 0..1 权重分位
    const rr0 = 74 + 148 * (1 - wn) + 14 * Math.sqrt((k % 9) + .5);
    const th = k * 2.399963 + (h % 628) / 100;
    const u = ((h >>> 5) % 10000) / 10000;
    const phi = Math.acos(1 - 2 * u);
    const lb = lobes[n.g];
    const lbn = Math.hypot(lb[0], lb[1], lb[2]);
    // 三成朝本层 lobe 方向，七成球面随机，形成扇区感但不呆板
    const dx = .34 * lb[0] / lbn + .66 * Math.cos(th) * Math.sin(phi);
    const dy = .34 * lb[1] / lbn + .66 * Math.sin(th) * Math.sin(phi) * .86;
    const dz = .34 * lb[2] / lbn + .66 * Math.cos(phi);
    const dn = Math.hypot(dx, dy, dz) || 1;
    n.x = dx / dn * rr0; n.y = dy / dn * rr0; n.z = dz / dn * rr0;
    // 记下基准坐标：种子会被 updateRecallGraph 往内收，需要能反复还原
    n.bx = n.x; n.by = n.y; n.bz = n.z;
    n.wn = wn;
  }
}
let rndSeed = 7;
function rnd2() { rndSeed = (rndSeed * 1103515245 + 12345) & 0x7fffffff; return rndSeed / 0x7fffffff; }

/* ---------------- SSE ---------------- */
/* 交互：拖拽旋转 / 滚轮缩放 / 悬停 / 点击详情 */
(function bindView() {
  let down = null;
  let moved = false;
  const toLocal = e => {
    const r = cv.getBoundingClientRect();
    const px = cv.width / r.width, py = cv.height / r.height;
    return { x: (e.clientX - r.left) * px / (cv.width / W), y: (e.clientY - r.top) * py / (cv.height / H) };
  };
  cv.style.cursor = 'grab';
  cv.addEventListener('mousedown', e => {
    down = { x: e.clientX, y: e.clientY, yaw: VIEW.yaw, pitch: VIEW.pitch };
    moved = false;
    cv.style.cursor = 'grabbing';
  });
  addEventListener('mouseup', () => { down = null; VIEW.drag = null; cv.style.cursor = 'grab'; });
  addEventListener('mousemove', e => {
    if (down) {
      moved ||= Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
      VIEW.yaw = down.yaw + (e.clientX - down.x) * .006;
      VIEW.pitch = clamp(down.pitch + (e.clientY - down.y) * .004, -1.1, 1.1);
      return;
    }
    const r = cv.getBoundingClientRect();
    VIEW.mouse = { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
  });
  let touchStart;
  const span = touches => touches.length > 1 ? Math.hypot(touches[1].clientX-touches[0].clientX,
    touches[1].clientY-touches[0].clientY) : 0;
  const rememberTouch = e => {
    const point = e.touches[0];
    touchStart = point && {x:point.clientX,y:point.clientY,span:span(e.touches),yaw:VIEW.yaw,pitch:VIEW.pitch,zoom:VIEW.zoom};
  };
  cv.addEventListener('touchstart',rememberTouch,{passive:true});
  cv.addEventListener('touchend',rememberTouch,{passive:true});
  cv.addEventListener('touchmove',e=>{
    if (!touchStart || !document.body.classList.contains('galaxy-view')) return;
    e.preventDefault();
    if (touchStart.span && e.touches.length > 1) VIEW.zoom = clamp(touchStart.zoom*span(e.touches)/touchStart.span,.55,2.4);
    else {
      VIEW.yaw = touchStart.yaw + (e.touches[0].clientX-touchStart.x)*.006;
      VIEW.pitch = clamp(touchStart.pitch+(e.touches[0].clientY-touchStart.y)*.004,-1.1,1.1);
    }
  },{passive:false});
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    VIEW.zoom = clamp(VIEW.zoom * (e.deltaY > 0 ? .92 : 1.08), .55, 2.4);
  }, { passive: false });
  cv.addEventListener('click', e => {
    if (moved) return;
    const r = cv.getBoundingClientRect();
    const mx = (e.clientX - r.left) / r.width * W, my = (e.clientY - r.top) / r.height * H;
    if (mx < NET.x || mx > NET.x + NET.w || my < NET.y + 56 || my > NET.y + NET.h - 20) {
      VIEW.pick = null;
      return;
    }
    let best = null, bd = 16;
    for (const n of displayedRecallNodes()) {
      const d = Math.hypot((n.sx || 0) - mx, (n.sy || 0) - my);
      if (d < bd) { bd = d; best = n; }
    }
    VIEW.pick = best;
    if (best) openMemoryNode(best);
    else clearRecallFocus();
  });
})();

function connect() {
  refreshCatalogGraph();
  setInterval(refreshCatalogGraph, 10000);
  renderHomeRecords();
  refreshHomepage();
  setInterval(refreshHomepage, 30000);
  refreshLatestRecall();
  setInterval(refreshLatestRecall, 5000);
  // 首帧先把 /api/runtime/state 拉一遍，避免 SSE 首包到达前左栏是 0
  fetch('/api/runtime/state').then(r => r.json()).then(st => {
    if (typeof st.db === 'boolean') S.db = st.db;
    window.NebulaEngineStatus?.applyState(st);
    if (st.version) S.version = st.version;
    if (st.mode) S.mode = st.mode;
    if (st.bank) S.bank = st.bank;
    if (st.counts) S.counts = st.counts;
    if (st.layers) S.layers = st.layers;
    if (st.layerStats) S.layerStats = st.layerStats;
    S.personalProfileStore = st.personalProfileStore === true;
    S.booted = true;   // 首帧数据已就绪，撤掉加载覆盖层
  }).catch(() => {});
  // 自更新：DSH 的 iframe 在 URL 不变时会复用缓存页面，升级插件后重启也看不到新面板。
  // 这里每 30s 问一次服务端的 panel.html build，和本页加载时的比对，不一致就强制重载。
  // 用 link 加时间戳方式重载，绕开缓存（location.reload 在某些 Electron 版本仍会用缓存）。
  (function watchPanelUpdate() {
    const selfBuild = String(window.__PANEL_BUILD__ || '');
    if (!selfBuild) return;
    setInterval(() => {
      fetch('/api/runtime/version', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!j || !j.panelBuild || j.panelBuild === selfBuild) return;
          const u = new URL(location.href);
          u.searchParams.set('_r', String(Date.now()));
          location.replace(u.toString());
        })
        .catch(() => {});
    }, 30000);
  })();
  // 定时补齐服务端计数。
  setInterval(() => {
    fetch('/api/runtime/state').then(r => r.json()).then(st => {
      if (st.counts) S.counts = st.counts;
    }).catch(() => {});
  }, 30000);
  let es = null;
  // SSE 连接做成可重建：sidecar 重启后 EventSource 偶尔会卡在 error 状态不再自动重连，
  // 表现就是「左栏不再闪、召回卡片停在旧值」——不是渲染没跑，是根本没新数据进来。
  function openES() {
    try { if (es) es.close(); } catch { }
    es = new EventSource('/api/runtime/events?rev=__BUILD__&t=' + Date.now());
  es.onopen = () => { S.connected = true; };
  es.onerror = () => { S.connected = false; };
  es.onmessage = ev => {
    S.__lastMsg = performance.now();
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === 'hello') {
      S.counts = m.counts || {};
      if (typeof m.db === 'boolean') S.db = m.db;
      if (m.version) S.version = m.version;
      if (m.mode) S.mode = m.mode;
      if (m.bank) S.bank = m.bank;
      if (m.layers) S.layers = m.layers;
      if (m.layerStats) S.layerStats = m.layerStats;
      S.connected = true;
      S.booted = true;   // hello 帧到达 = 首帧数据就绪
      // SSE 即时驱动状态栏（不等 60s 轮询）：hello 帧带完整连接状态
      window.NebulaEngineStatus?.applyState(m);
      return;
    }
    if (m.type === 'page') {
      // 页面文件已更新（改代码后自动重载，不用手点刷新）
      try { location.reload(); } catch { }
      return;
    }
    if (m.type === 'recall') return;
    if (m.counts) {
    // 每块自己的活动：哪个数字涨了就闪哪块边框
    const L = S.layers || {};
    const now = { sessions: L.sessions && L.sessions.count, conv: L.conversation && (L.conversation.users + L.conversation.assistants), tools: L.conversation && L.conversation.tool_calls, extract: L.ingest && L.ingest.entities, memory: m.counts.units, retrieve: m.counts.traces };
    for (const k in now) {
      if (ACT.prev[k] != null && now[k] != null && now[k] > ACT.prev[k]) poke(k, 1);
      ACT.prev[k] = now[k];
    }

      S.delta = m.delta || {};
      if (typeof m.db === 'boolean') S.db = m.db;
      if (m.version) S.version = m.version;
      if (m.mode) S.mode = m.mode;
      if (m.bank) S.bank = m.bank;
      // SSE tick 即时刷新 Hindsight 指示（降级/恢复立即可见）
      window.NebulaEngineStatus?.applyState(m);
      S.counts = m.counts;
      if (m.spark) S.spark = m.spark;
      if (m.layers) S.layers = m.layers;
      if (m.layerStats) S.layerStats = m.layerStats;
    }
  };
  }
  openES();

  // SSE 看门狗：15 秒收不到任何帧（服务端 refreshMs≈1.5s），或连接标记为断开，
  // 就重建连接并补拉一次 /api/runtime/state；再失败就整页重载兜底。
  let esStaleTries = 0;
  setInterval(() => {
    const now = performance.now();
    const last = S.__lastMsg || 0;
    const stale = !S.connected || !last || (now - last > 15000);
    if (!stale) { esStaleTries = 0; return; }
    esStaleTries++;
    fetch('/api/runtime/state', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (!st) return;
        if (st.counts) S.counts = st.counts;
        if (st.layers) S.layers = st.layers;
        if (st.layerStats) S.layerStats = st.layerStats;
        S.personalProfileStore = st.personalProfileStore === true;
        // 只有在「服务端明明活着（/api/runtime/state 能拉到）、SSE 却连了 4 次还卡死」时才整页重载。
        // 服务端本来就挂着的时候绝不重载，否则页面会停在错误页、服务恢复后也不会自己回来。
        if (esStaleTries >= 4) { esStaleTries = 0; try { location.reload(); } catch { } }
      })
      .catch(() => { });
    openES();
  }, 5000);
}
