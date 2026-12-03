/* ② 检索层 + top-8 */
function pipeline(t) {
  const { x, y, w, h } = RET;
  const a = S.anim;
  const el = a ? (performance.now() - a.t0) / 1000 : 99;
  const yc = RET.cy;                      // 内容基线固定，面板上边界单独上抬
  panel(x, y, w, h, C.violet, .20);
  borderPulse(x, y, w, h, C.violet, active('pipeline', 3.2), 2.2, 'wave');
  const all = a?.global;
  zoneTitle(x + 16, yc + 22, '②', '检索层', all ? 'RETRIEVAL · 全部记忆' : 'RETRIEVAL · 本地四臂 + Hindsight', C.violet, 1);
  // 四段改为本地引擎四臂召回的真实命中数（来自 S.anim.meta.arms），不再是 EMBED/HNSW/BM25/RRF 示意管线
  const mh = a && a.meta ? (a.meta.hindsightCount || 0) : 0;
  if (!all) txt(mh ? `本地四臂 + HIND ${mh} · 真实` : '本地四臂命中 · 真实数据', x + w - 306, yc + 22, MONO(400, 9.5), hexA(C.dim, .8), 'right');

  // 试一次召回（标题行右端；小的 query 芯片在 drawBoardLinks 里画）
  S.qbtn = { x: x + w - 202, y: yc + 8, w: 90, h: 24 };
  const pend = !!S.pendingAt && performance.now() - S.pendingAt < 60000;
  const busy = !!S.recalling || pend;                 // 请求进行中（recalling 覆盖 /api/runtime/queries 取池那几毫秒的空档）
  const cool = !busy && performance.now() < (S.recallCoolUntil || 0);   // 冷却态：刚跑完，短暂置灰
  rr(S.qbtn.x, S.qbtn.y, S.qbtn.w, S.qbtn.h, 6);
  ctx.fillStyle = hexA(C.violet, pend ? .26 : busy ? .20 : cool ? .07 : .14); ctx.fill();
  ctx.strokeStyle = hexA(C.violet, pend ? .85 : busy ? .60 : cool ? .20 : .38); ctx.stroke();
  txt(busy ? '召回中…' : cool ? '稍候…' : '试一次召回', S.qbtn.x + 45, yc + 24, F(400, 11), hexA(C.violet, cool ? .45 : .95), 'center');

  // 🧹 压缩库：清理追加历史（磁盘变小、下次启动明显变快）。压缩期间置灰。
  S.cbtn = { x: S.qbtn.x - 92, y: S.qbtn.y, w: 84, h: 24 };
  const cbusy = !!S.compacting;
  rr(S.cbtn.x, S.cbtn.y, S.cbtn.w, S.cbtn.h, 6);
  ctx.fillStyle = hexA(C.lime, cbusy ? .22 : .12); ctx.fill();
  ctx.strokeStyle = hexA(C.lime, cbusy ? .75 : .35); ctx.stroke();
  txt(cbusy ? '压缩中…' : '🧹 压缩库', S.cbtn.x + 42, yc + 24, F(400, 11), hexA(C.lime, cbusy ? .55 : .95), 'center');

  // 四段 = 本地引擎四臂召回的真实命中数（无召回时显示 —）
  const FS = clamp(H / 900, .85, 1.25);   // 字号随窗口比例放大
  const arms = all?.arms || a?.meta?.arms;
  const hind = a && a.meta ? (a.meta.hindsightCount || 0) : 0;
  // 第四槽位：本地有画像命中就显示画像，否则显示 Hindsight 命中（当前记忆多在 Hindsight 层）
  const fourPaths = all || !a?.meta;
  const slot4 = (fourPaths || arms?.profile > 0)
    ? ['profile', (arms?.profile ?? '—') + ' 命中']
    : ['hindsight', a ? (hind + ' 命中') : '— 叠加'];
  const stages = [
    ['lexical', arms ? arms.lexical + ' 命中' : '— 命中'],
    [fourPaths ? 'time' : 'activation', arms ? (fourPaths ? arms.time : arms.activation) + ' 命中' : '— 命中'],
    ['graph', arms ? arms.graph + ' 命中' : '— 联想'],
    slot4,
  ];
  const GAPS = [10, 10, 10];
  const sy = yc + 74, ch = 52;
  const cw = (w - 32 - GAPS[0] - GAPS[1] - GAPS[2]) / 4;
  S.stageRects = [];
  stages.forEach(([arm, sub], k) => {
    const { label:n, color:col } = recallPath(arm);
    const on = a ? clamp((el - .55 - k * .28) / .3) : 0;
    const bx = x + 16 + k * cw + (k === 1 ? GAPS[0] : k === 2 ? GAPS[0] + GAPS[1] : k === 3 ? GAPS[0] + GAPS[1] + GAPS[2] : 0);
    S.stageRects.push({ x: bx, y: sy, w: cw, h: ch, col, arm });
    rr(bx, sy, cw, ch, 8);
    ctx.fillStyle = on > 0 ? hexA(col, .10 + .10 * on) : hexA(col, .05); ctx.fill();
    ctx.strokeStyle = on > 0 ? hexA(col, .45 + .40 * on) : hexA(col, .22);
    ctx.lineWidth = 1; ctx.stroke();
    txt(n, bx + 12, sy + 31, F(700, 16 * FS), on > 0 ? hexA('#eaf0ff', .95) : hexA(col, .95));
    // 副行贴在标题右边，固定 10px 间距，同一基线
    const nw = measure(n, F(700, 16 * FS));
    txt(sub, bx + 12 + nw + 10, sy + 31, MONO(400, 11.5 * FS), hexA(col, .95));
    if (on > .05) {
      ctx.fillStyle = hexA(col, .10 + .12 * on);
      rr(bx + cw - 30, sy + 13, 18, 3, 2); ctx.fill();
    }
    if (on > .02) {
      rr(bx + 8, sy + ch - 4, (cw - 16) * on, 1.6, 1);
      ctx.fillStyle = hexA(col, .55 + .35 * on); ctx.fill();
    }
  });

  // ── RRF 融合指示：四臂各自命中 → RRF 倒数排名融合 → 最终候选 ──
  // 为什么要有：之前只显示各臂命中数，看不出它们是怎么合并的。
  // RRF 分数（1/(60+rank)，0.016~0.033）可读性差，这里只表达「融合动作」和「结果数量」。
  {
    const ry = sy + ch + 8;                    // 卡片下方 8px
    const totalHits = all ? all.total : arms ? (arms.lexical + arms.activation + arms.graph + arms.profile + hind) : 0;
    const nCand = a && a.meta ? a.meta.n_candidates : null;
    const nPick = a && a.meta ? (a.meta.n_candidates - (a.meta.dropped || 0)) : null;

    // 左侧标签
    const rrfLabel = all ? '总览检索' : 'RRF 融合';
    const labW = measure(rrfLabel, F(700, 11)) + 20;
    rr(x + 16, ry, labW, 20, 5);
    ctx.fillStyle = hexA(C.violet, .14); ctx.fill();
    ctx.strokeStyle = hexA(C.violet, .40); ctx.lineWidth = 1; ctx.stroke();
    txt(rrfLabel, x + 16 + labW / 2, ry + 14, F(700, 11), hexA(C.violet, .95), 'center');

    // 中间流向箭头 + 公式提示
    const ax0 = x + 16 + labW + 10;
    const ax1 = ax0 + 42;
    ctx.strokeStyle = hexA(C.violet, totalHits > 0 ? .55 : .22);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(ax0, ry + 10);
    ctx.lineTo(ax1 - 5, ry + 10);
    ctx.stroke();
    // 箭头头部
    ctx.beginPath();
    ctx.moveTo(ax1 - 5, ry + 10);
    ctx.lineTo(ax1 - 11, ry + 7);
    ctx.lineTo(ax1 - 11, ry + 13);
    ctx.closePath();
    ctx.fillStyle = hexA(C.violet, totalHits > 0 ? .55 : .22); ctx.fill();

    // 结果文案
    const parts = [];
    if (totalHits > 0) parts.push(`命中 ${totalHits}`);
    if (nCand != null) parts.push(`候选 ${nCand}`);
    if (nPick != null) parts.push(`入选 ${nPick}`);
    const resultTxt = all ? `返回 ${all.total} 条 · 可查看 ${a.results.length} 条` : a
      ? ('本次召回 · ' + (parts.length ? parts.join(' · ') : '融合中'))
      : '暂无有命中的召回';
    txt(fitText(resultTxt, w - (ax1 - x) - 32, MONO(400, 10)),
        ax1 + 6, ry + 14, MONO(400, 10),
        hexA(totalHits > 0 ? C.cyan : C.dim, .95));

    // 右侧公式（窄屏隐藏）
    if (!all && w > 620) {
      txt('1/(k+rank) k=60', x + w - 16, ry + 14, MONO(400, 9), hexA(C.dim, .55), 'right');
    }
  }

  // 扫光：一条柔亮带沿四段管线缓慢巡游
  {
    ctx.save();
    ctx.beginPath(); ctx.rect(x + 16, sy, w - 32, ch); ctx.clip();
    const sx = x + 16 + ((t * .28) % 1) * (w - 32);
    const g = ctx.createLinearGradient(sx - 46, 0, sx + 46, 0);
    g.addColorStop(0, hexA(C.violet, 0));
    g.addColorStop(.5, hexA('#ffffff', .11));
    g.addColorStop(1, hexA(C.violet, 0));
    ctx.fillStyle = g; ctx.fillRect(sx - 46, sy, 92, ch);
    ctx.restore();
  }

  const latency = Number.isFinite(a?.latency) ? Math.round(a.latency) + 'ms · ' : '';
  const capQ = a ? '▸ ' + recallCaption(a) : (S.pendingAt ? '▸ 试跑中 …' : '▸ 暂无有命中的召回');
  txt(fitText(capQ, w - 220, MONO(400, 10)), x + 16, y + h - 10, MONO(400, 10), hexA(C.dim, .95));
  // 底部标注真实召回口径：候选数 / 丢弃数（来自本地引擎 stats），不写死假参数
  const m2 = a && a.meta ? a.meta : null;
  const foot = all ? (all.unavailable ? `部分来源暂不可用（${all.unavailable}）` : a.sample ? latency.replace(' · ', '') : '')
    : m2 ? `候选${m2.n_candidates} · 丢弃${m2.dropped}` : '本地四臂 + Hindsight 叠加';
  txt(foot, x + w - 16, y + h - 10, MONO(400, 10), hexA(C.dim, .95), 'right');
  return y + h;
}

function cardGeom() {
  return { top:CARDS.y + 38, height:CARDS.h - 50, chh:CARD_GEOM.chh, gap:CARD_GEOM.gap };
}

function layoutRecallScroll(scale,left,top) {
  const offset = recallScroll.scrollTop / recallScrollScale;
  recallScrollScale = scale;
  const g = cardGeom();
  recallScroll.style.left = left + CARDS.x * scale + 'px';
  recallScroll.style.top = top + g.top * scale + 'px';
  recallScroll.style.width = CARDS.w * scale + 'px';
  recallScroll.style.height = g.height * scale + 'px';
  recallScroll.style.setProperty('--recall-card-height',g.chh * scale + 'px');
  recallScroll.style.setProperty('--recall-card-gap',g.gap * scale + 'px');
  recallScroll.style.setProperty('--recall-card-inset',12 * scale + 'px');
  recallScroll.style.setProperty('--recall-card-title-left',22 * scale + 'px');
  recallCardStatus.style.left = left + (CARDS.x + 18) * scale + 'px';
  recallCardStatus.style.top = top + (g.top + 8) * scale + 'px';
  layoutRecallTitleControls(S.anim?.results ?? []);
  recallScroll.scrollTop = offset * scale;
}

function recallCardTitle(result, width = CARDS.w, height = CARD_GEOM.chh) {
  const font = F(400, 13), maxWidth = width - 56;
  const title = result.text || '未命名记忆';
  return { font, lines:height >= 92 ? wrapText(title, maxWidth, font, 2) : [fitText(title, maxWidth, font)] };
}

function layoutRecallTitleControls(results) {
  const buttons = recallScroll.querySelectorAll('.recall-card-open');
  results.forEach((result,index) => {
    const {font,lines} = recallCardTitle(result);
    buttons[index].style.width = (Math.max(...lines.map(line => measure(line,font))) + 8) * recallScrollScale + 'px';
    buttons[index].style.height = (lines.length * 15 + 6) * recallScrollScale + 'px';
  });
}

function showRecallCardNotice(message) {
  clearTimeout(recallCardStatusTimer);
  recallCardStatus.hidden = false;
  recallCardStatus.textContent = message;
  recallCardStatusTimer = setTimeout(() => { recallCardStatus.hidden = true; }, 3000);
}

function clearRecallFocus() {
  VIEW.recallFocus = null;
  recallScroll.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false');
}

function renderRecallScroll(results) {
  recallCardStatus.hidden = true;
  recallScroll.querySelector('ol').replaceChildren(...results.map(result => {
    const row = document.createElement('li');
    const title = result.text || '未命名记忆';
    const locate = document.createElement('button'), open = document.createElement('button');
    locate.type = open.type = 'button';
    locate.className = 'recall-card-control recall-card-locate';
    open.className = 'recall-card-control recall-card-open';
    locate.setAttribute('aria-label', '在动力学层定位：' + title);
    locate.setAttribute('aria-pressed', 'false');
    open.setAttribute('aria-label', '查看记忆：' + title);
    open.title = title;
    locate.addEventListener('click', () => {
      hideRecallTooltip();
      if (!recallNode(result.id)) {
        showRecallCardNotice('这条记忆暂无可定位节点。');
        return;
      }
      const alreadySelected = VIEW.recallFocus === result;
      clearRecallFocus();
      if (alreadySelected) return;
      recallCardStatus.hidden = true;
      VIEW.recallFocus = result;
      locate.setAttribute('aria-pressed','true');
    });
    open.addEventListener('click', () => {
      hideRecallTooltip();
      if (!openMemoryNode(recallNode(result.id), open)) showRecallCardNotice('当前记忆目录无法定位原文。');
    });
    row.append(locate,open);
    return row;
  }));
  layoutRecallTitleControls(results);
  recallScroll.hidden = !results.length;
  recallScroll.scrollTop = 0;
}

function recallOutGeometry() {
  return { x:CTX.x + 16, y:CTX.y + CTX.h - 30, w:CTX.w - 32, h:24 };
}

function advanceRecallOut() {
  if (document.hidden || reducedMotion.matches || recallOut.matches(':hover') ||
      recallOut.querySelector(':focus-visible') || document.querySelector('dialog[open]')) return;
  const { height } = recallOutScroll.getBoundingClientRect();
  if (!height) return;
  const next = Math.round(recallOutScroll.scrollTop / height) + 1;
  const wrap = next >= recallOutScroll.querySelector('ol').childElementCount;
  recallOutScroll.scrollTo({ top:wrap ? 0 : next * height, behavior:wrap ? 'instant' : 'smooth' });
}

function renderRecallOut(results) {
  clearInterval(recallOutPlayback);
  const rows = results.map(result => {
    const row = document.createElement('li');
    row.className = 'recall-out-row';
    const tags = document.createElement('span');
    tags.className = 'recall-out-tags';
    const paths = [result.arm, ...(result.otherArms ?? [])].filter(arm => arm !== 'unknown');
    for (const arm of paths.length ? paths : ['unknown']) {
      const { label, color, title } = recallPath(arm);
      const tag = document.createElement('span');
      tag.className = 'recall-out-tag';
      tag.textContent = label;
      if (title) tag.title = title;
      tag.style.setProperty('--out-tag-color', color);
      tag.style.setProperty('--out-tag-background', hexA(color, .12));
      tag.style.setProperty('--out-tag-border', hexA(color, .32));
      tags.append(tag);
    }
    const kind = document.createElement('span');
    kind.className = 'recall-out-kind';
    kind.textContent = result.kind;
    const label = document.createElement('span');
    label.className = 'recall-out-title';
    label.textContent = result.text || '未命名记忆';
    label.title = label.textContent;
    row.append(tags, kind, label);
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('li');
    row.className = 'recall-out-row';
    row.textContent = '本次没有命中';
    rows.push(row);
  }
  recallOutScroll.querySelector('ol').replaceChildren(...rows);
  recallOutScroll.scrollTop = 0;
  if (results.length > 1) recallOutPlayback = setInterval(advanceRecallOut, 3000);
}

function visibleRecallCards(g = cardGeom()) {
  const results = S.anim?.results ?? [];
  const step = g.chh + g.gap;
  const offset = recallScroll.scrollTop / recallScrollScale;
  const first = Math.max(0,Math.floor((offset - g.chh) / step) + 1);
  const end = Math.min(results.length,Math.ceil((offset + g.height) / step));
  return results.slice(first,end).map((result,index)=>({
    result,index:first + index,y:g.top + (first + index) * step - offset
  }));
}

function cards(t) {
  S.recallTagRects = [];
  const { x, y, w, h } = CARDS;
  const a = S.anim;
  const el = a ? (performance.now() - a.t0) / 1000 : 99;
  panel(x, y, w, h, C.amber, .18);
  borderPulse(x, y, w, h, C.amber, active('cards', 3.4), 1.9, 'beat');
  txt('召回片段', x + 16, y + 24, F(700, 15), hexA('#dbe7f3', .95));
  const meta = a?.meta;
  const res = a?.results ?? [];
  const g = cardGeom(), visible = visibleRecallCards(g);
  const pending = S.recalling || S.pendingAt;
  const armSummary = res.length && meta?.arms
    ? ['命中' + meta.arms.lexical, '激活' + meta.arms.activation, '联想' + meta.arms.graph, '画像' + meta.arms.profile,
      meta.hindsightCount ? 'HIND' + meta.hindsightCount : ''].filter(Boolean).join('·')
    : '';
  if (!res.length) {
    const status = pending ? '正在召回…' : a ? '本次召回没有命中' : '暂无召回结果';
    txt(status, x + w / 2, y + h / 2, F(400, 13), hexA(C.dim, .95), 'center');
    return y + h;
  }
  // 标题「召回片段」和右侧统计摘要在窄栏里会互相压字，先按可用宽度截断摘要
  const cTitleW = measure('召回片段', F(700, 15));
  const range = res.length > CARD_COUNT && visible.length
    ? (visible[0].index + 1) + '–' + (visible.at(-1).index + 1) + ' / ' + res.length
    : armSummary;
  txt(fitText(range, w - 32 - cTitleW - 12, F(400, 10.5)), x + w - 16, y + 24, F(400, 10.5), hexA(C.dim, .9), 'right');

  // 有数据在跑（召回中/召回结果在场）时，整块框体做一档低强度呼吸：
  // 只叠一条半透明描边，不碰任何坐标和尺寸，布局一动不动。
  if (a || S.pendingAt) {
    const k = .5 + .5 * Math.sin(performance.now() / 1000 * 2.1);
    ctx.save();
    rr(x + .5, y + .5, w - 1, h - 1, 10);
    ctx.strokeStyle = hexA(C.amber, .05 + .10 * k);
    ctx.lineWidth = 2.5 + 1.5 * k;
    ctx.stroke();
    ctx.restore();
  }

  const {chh,top,height} = g;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x,top,w,height);
  ctx.clip();
  for (const {index:i,y:cy,result:r} of visible) {
    const ap = clamp((el - 1.6 - Math.min(i,CARD_COUNT - 1) * .10) / .35);
    if (ap <= 0) continue;
    ctx.save(); ctx.globalAlpha = ap;
    rr(x + 12, cy + (1 - ap) * 8, w - 24, chh, 7);
    ctx.fillStyle = 'rgba(20,30,44,.86)'; ctx.fill();
    const mainPath = recallPath(r.arm);
    const col = mainPath.color;
    ctx.strokeStyle = hexA(col, .34); ctx.lineWidth = 1; ctx.stroke();

    // 主路径标签强调显示，其余命中路径用较小的标签列出。
    const topY = cy + Math.min(15, chh * .38);
    txt(String(i + 1), x + 24, topY, MONO(400, 10), hexA(col, .95));
    let tagX = x + 40;
    const tagEnd = x + w - (a.global ? 24 : 66);
    const paths = [r.arm, ...(r.otherArms ?? [])];
    paths.forEach((arm, index) => {
      const { label, color } = recallPath(arm);
      const primary = index === 0;
      const font = F(primary ? 700 : 600, primary ? 11 : 9.5);
      const pad = primary ? 6 : 4;
      const width = measure(label, font) + pad * 2;
      const height = primary ? 15 : 12;
      const tagY = topY + 4 - height;
      rr(tagX, tagY, width, height, 3);
      const tagTop = Math.max(tagY,g.top), tagBottom = Math.min(tagY + height,g.top + g.height);
      if (tagTop < tagBottom) {
        S.recallTagRects.push({x:tagX,y:tagTop,w:width,h:tagBottom - tagTop,arm,graphHops:r.graphHops});
      }
      ctx.fillStyle = hexA(color, primary ? .18 : .08); ctx.fill();
      ctx.strokeStyle = hexA(color, primary ? .4 : .27); ctx.stroke();
      txt(label, tagX + pad, topY, font, hexA(color, primary ? .95 : .85));
      tagX += width + 4;
    });
    const sub = [r.layer, r.kind].filter(Boolean).join('/');
    if (sub && tagEnd - tagX > 20) {
      const font = MONO(400, 11);
      txt(fitText(sub, tagEnd - tagX, font), tagX, topY, font, hexA(C.dim, .95));
    }
    if (!a.global) txt(dispScore(r).toFixed(2), x + w - 24, topY, MONO(600, 12), hexA(col, .95), 'right');

    // 第二行：真实文本（按臂着色的细分数条）
    // 卡片变高（chh≥92）时用两行正文 + 一行「为什么命中」，把多出来的高度用掉，
    // 免得卡片中间留一片空白；矮卡仍然单行截断。
    const {font:f1,lines} = recallCardTitle(r,w,chh);
    const maxTW = w - 56;
    const twoLine = chh >= 92;
    const why = String(r.why || '').trim();
    if (twoLine && why && why !== String(r.kind || '')) {
      txt(fitText(why, maxTW, F(400, 10.5)), x + 24, cy + 32, F(400, 10.5), hexA(C.dim, .85));
    }
    const lineH = 15;
    const lastY = cy + chh - 6;
    lines.forEach((ln, k) => txt(ln, x + 24, lastY - (lines.length - 1 - k) * lineH, f1, hexA('#e6f0f7', .95)));
    if (!a.global) {
      const bx = x + 24, bw = w - 24 - 32;
      const by = cy + chh - 3;
      rr(bx, by, bw, 2, 1); ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fill();
      rr(bx, by, bw * clamp(dispScore(r) / 1.2, 0, 1), 2, 1); ctx.fillStyle = hexA(col, .8); ctx.fill();
    }

    // 正被轮换点亮的那一片：加一层很弱的底光 + 描边，与球体呼吸同相位；
    // 亮度由 SPOT.level（0.6s 淡入 / 0.6s 淡出，缓动）控制，所以换片是渐变不是跳变。
    if (VIEW.recallFocus === r) {
      rr(x + 12, cy, w - 24, chh, 7);
      ctx.strokeStyle = hexA(col, .95); ctx.lineWidth = 2; ctx.stroke();
    }
    if (!VIEW.recallFocus && i === SPOT.cur && SPOT.level > .02) {
      const ph = breath(t, i * .9);
      const k = SPOT.level * (.30 + .70 * ph);
      rr(x + 12, cy, w - 24, chh, 7);
      ctx.fillStyle = hexA(col, .09 * k);
      ctx.fill();
      ctx.strokeStyle = hexA(col, .22 + .34 * k);
      ctx.lineWidth = 1 + 1.1 * k;
      ctx.stroke();
      // 左侧一道窄光条，标识"当前这一片"
      rr(x + 12, cy + 3, 2.2, chh - 6, 1.1);
      ctx.fillStyle = hexA(col, .35 + .45 * k);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
  return y + h;
}

/* 数据链卡片：右栏顶部独立一块（排在召回片段卡之上）。
   数据全部来自 /api/runtime/state 已有的 counts / layerStats / counts.bySource，不发新请求。 */
/* 数据链 4 行小卡的几何（行中心 y + 连线锚点 x）。
   drawChainLinksEarly 与 chainCards 共用，保证线端和卡片里的锚点永远对得上。
   锚点 x 放在「标签文字右侧的空档」，不再贴着字。 */
function chainRowGeom() {
  const { x, y, w, h } = CHAIN_BOX;
  const labels = ['双源', S.personalProfileStore ? '个人画像' : '本地分层', '边类型', '活性态'];
  const cols = [C.lime, C.cyan, C.violet, C.rose];
  const n = labels.length;
  const fK = F(700, 12.5);
  const top = y + 38;
  // 行高/行距一律由内区高度反推，保证 4 行**永远**放得下：
  // 之前 rgap 固定 11、bh 下限 22，窗口偏宽时内区不够，最后一行会顶出框体。
  const inner = Math.max(4 * 20, h - 38 - 12);
  const MIN_BH = 26;
  let rgap = 11;
  if (inner < n * MIN_BH + rgap * (n - 1)) {
    rgap = Math.max(5, Math.floor((inner - n * MIN_BH) / (n - 1)));
  }
  const bh = Math.max(18, (inner - rgap * (n - 1)) / n);
  const labelX = x + 12 + 10;
  // 卡片之间那条竖线落点：最宽标签右侧的空档 → 四段竖线对齐在同一列
  const stubX = Math.round(labelX + Math.max.apply(null, labels.map((k) => measure(k, fK))) + 12);
  return labels.map((k, i) => {
    const cy = top + i * (bh + rgap);
    return {
      i, k, col: cols[i], bh, cy, rgap,
      y: cy + bh / 2,
      labelX,
      // 标签宽 + 12px 间隙 = 该行空档（星云连线各自落在自己标签右侧）
      linkX: Math.round(labelX + measure(k, fK) + 12),
      stubX,
    };
  });
}

/* 这 4 条「小卡 → 星云」的连线要画在卡片底下：
   锚点挪进了卡片内部（标签右侧空档），如果还按常规顺序画在卡片上层，
   线会横穿标签文字。所以这里在 chainCards 之前先把曲线画掉，
   卡片面板会盖住卡内那一小段，视觉上正好停在卡片左缘。 */

function chainCards(t) {
  const { x, y, w, h } = CHAIN_BOX;
  const ls = S.layerStats || {};
  const cnt = S.counts || {};
  const by = cnt.bySource || {};
  const layers = ls.layers || {};
  const edges = ls.edges || {};
  // 外框与标题与「召回片段」完全一致（同样的 panel / 标题字号基线 / 内边距）
  panel(x, y, w, h, C.amber, .18);
  borderPulse(x, y, w, h, C.amber, active('cards', 3.4), 1.9, 'beat');
  txt('引擎数据链', x + 16, y + 24, F(700, 15), hexA('#dbe7f3', .95));
  // 标题栏右侧信息：窄卡时可能和标题撞上，先按可用宽度截断
  const titleW = measure('引擎数据链', F(700, 15));
  const sideW = w - 32 - titleW - 12;
  if (sideW > 60) {
    const sideTxt = fitText(`稳定度 ${(Number(ls.avgStability) || 0).toFixed(2)} · 词表 ${fmt(ls.tokens || 0)}`, sideW, F(400, 10.5));
    txt(sideTxt, x + w - 16, y + 24, F(400, 10.5), hexA(C.dim, .9), 'right');
  }

  // 小卡内是多段数字（如 3 层/3 类边），用紧凑格式避免被截断：
  // 万位以下原样、以上用 k 缩写，并去掉千分位逗号。
  const compact = (n) => {
    const v = Number(n) || 0;
    if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (v >= 1e4) return Math.round(v / 1e3) + 'k';
    return String(v);
  };
  // 「遗忘态 归档/休眠」原先是引擎的 archived/dormant 计数，但这两个标记只有
  // 巩固/遗忘任务跑过才会置位（闲置 60 / 90 天阈值），镜像导入的记忆永远是 0，
  // 卡片长期 0/0 看着像坏掉。改成与动力学层头部同口径的真实可观测值：
  // hop<=2（种子/1 跳/2 跳）算醒，其余算眠 —— 同为 applyHops 写入的 hop 字段，
  // 无召回时全部计入眠，不会出现 0/0。
  const awake = nodes.filter((n) => n.hop <= 2).length;
  const asleep = nodes.filter((n) => n.hop > 2).length;
  // 四张卡改成分层顺序，直接对应真实数据流（原来 2×2 摆法读不出上下游）：
  //   双源（本/HIND 两路来源）→ 本地分层（来源落库后按 ev/fg/sm 分层）
  //   → 边类型（层内节点之间建语/赫/显边）→ 活性态（召回沿边扩散，醒/眠）
  const items = [
    { k: '双源', v: `${compact(by.local)} / ${compact(by.hindsight)}`, s: '本/HIND', col: C.lime },
    S.personalProfileStore
      ? { k:'个人画像', v:compact(ls.nodes), s:'条', col:C.cyan }
      : { k:'本地分层', v: `${compact(layers.event)} / ${compact(layers.fragment)} / ${compact(layers.summary)}`, s:'ev/fg/sm', col:C.cyan },
    { k: '边类型', v: `${compact(edges.semantic)} / ${compact(edges.hebbian)} / ${compact(edges.explicit)}`, s: '语/赫/显', col: C.violet },
    { k: '活性态', v: `${compact(awake)} / ${compact(asleep)}`, s: '醒/眠', col: C.rose },
  ];
  // 4 行 × 1 列：每张卡独占一行、纵向排列（原来是 2×2，两张挤一行读不清）。
  // 内卡外观与召回卡内部小卡一致（x+12 起、w-24 宽、圆角 7、
  // 深底 rgba(20,30,44,.86) + 按主题色描边），边距/内边距与召回卡对齐。
  // 单行布局：左「标签」· 中间「口径」·  右对齐「数值」，三者在同一基线上。
  const cw = w - 24;
  const geom = chainRowGeom();          // 行中心/行距与卡间竖线同源
  const bh = geom[0].bh;
  // 字号对齐检索层的小字档（说明行 MONO 9.5 / 计数 MONO 10），不要比它更粗大
  // 中文标签改用无衬线（中文在等宽字体里会回退成系统字，小字号下发虚）；
  // 数字/口径仍用等宽，跟检索层一样「中文无衬线 + 数字等宽」的分工。
  const fK = F(700, 12.5), fS = F(400, 11.5), fV = MONO(600, 12.5);
  items.forEach((it, i) => {
    const cx = x + 12;
    const cy = geom[i].cy;
    rr(cx, cy, cw, bh, 7);
    ctx.fillStyle = 'rgba(20,30,44,.86)'; ctx.fill();
    ctx.strokeStyle = hexA(it.col, .34); ctx.lineWidth = 1; ctx.stroke();
    const midY = cy + bh / 2 + 3.5;
    txt(it.k, cx + 10, midY, fK, hexA(it.col, .95));

    const kW = measure(it.k, fK);
    // 数值右对齐；口径贴在数值左侧，宽度不够就先省掉口径，绝不和数值/标签压住
    const vs = fmt(it.v);
    const vw = measure(vs, fV);
    txt(fitText(vs, cw - 20 - kW - 8, fV), cx + cw - 10, midY, fV, hexA('#e6f0f7', .95), 'right');
    const sAvail = cw - 20 - kW - 8 - vw - 10;
    if (sAvail > 22) {
      txt(fitText(it.s, sAvail, fS), cx + cw - 10 - vw - 8, midY, fS, hexA(C.dim, .88), 'right');
    }
  });
  // 把每张小卡的行中心/锚点记下来：drawBoardLinks 要用它画「卡 → 星云」的连线。
  // 几何统一从 chainRowGeom() 取，避免这里再算一遍 top/bh/rgap 造成两处不一致。
  S.chainRows = geom.map((g, i) => ({
    y: g.y,
    linkX: g.linkX,
    col: items[i].col,
    k: items[i].k,
  }));

  // 上下游连线：只连真有数据关系的相邻两张（上游卡 → 下游卡）。
  // 按连线协议：这是**单向**通信（下游不回传给上游），所以只用一条**实线**，
  // 线型不用虚线（虚线专用于双向通信里的回流那一条）；颜色取上游卡主题色。
  for (let i = 0; i < items.length - 1; i++) {
    // 卡片之间那条竖线：落在「最宽标签右侧的空档」那一列，四段对齐成一条，
    // 不再贴着左边框压标签字。
    const lx = geom[i].stubX;
    const y1 = geom[i].cy + geom[i].bh;
    const y2 = geom[i + 1].cy;
    flowLink(lx, y1 - 1, lx, y2 + 1, items[i].col, false, t, i);
  }
}

function context(t) {
  const { x, y, w, h } = CTX;
  const a = S.anim;
  const el = a ? (performance.now() - a.t0) / 1000 : 99;
  panel(x, y, w, h, C.amber, .22);
  borderPulse(x, y, w, h, C.amber, active('ctx', 3.0), 1.5, 'pulse');
  const res = a ? a.results : [];
  const nEv = res.length;
  // 真实统计：候选数 / 实际用掉 tokens / 因预算丢弃数，全部来自本地引擎 recall 结果
  const meta = a && a.meta ? a.meta : null;
  const all = a?.global;
  txt(all ? '召回预览' : '拼上下文', x + 16, y + 24, F(700, 13), hexA('#dbe7f3', .95));
  if (!all) {
    const statLine = a && !nEv ? '没有可拼装的片段' : meta
      ? `${nEv} 条入选 · 候选${meta.n_candidates} · ${meta.tokensUsed.toLocaleString()} tokens · 丢弃${meta.dropped}`
      : '等待召回';
    txt(statLine, x + 92, y + 24, F(400, 10), hexA(C.dim, .95));
  }
  const onA = nEv ? clamp((el - 2.2) / .5) : 0;
  if (!all) txt(onA > .5 ? '已拼装 ●' : '待输入', x + w - 16, y + 24, F(400, 11), hexA(onA > .5 ? C.lime : C.faint, .95), 'right');

  // 片段芯片：数量与右侧召回卡一致（CARD_COUNT），一条横向串联的装配线：
  // 4 张卡一字排开，卡与卡之间用「连线规」的实线 + 彗尾粒子连起来（拼装＝写入侧，
  // 所以用实线、粒子顺流向），最后一张再垂直落进 OUT —— 高度从 2 行压到 1 行。
  const CN = Math.min(CARD_COUNT, nEv);
  const GAPX = 26;
  const cw2 = (w - 32 - GAPX * (CARD_COUNT - 1)) / CARD_COUNT, chh = 22;
  const chipY = y + 32;
  const chipX = (i) => x + 16 + i * (cw2 + GAPX);
  for (let i = 0; i < CN; i++) {
    const ap = clamp((el - 1.8 - i * .06) / .3);
    if (ap <= 0) continue;
    const cx2 = chipX(i);
    const { label, color:cc } = recallPath(res[i]?.arm);
    ctx.save(); ctx.globalAlpha = ap;
    rr(cx2, chipY, cw2, chh, 5); ctx.fillStyle = hexA(cc, .10); ctx.fill();
    ctx.strokeStyle = hexA(cc, .28); ctx.lineWidth = 1; ctx.stroke();
    txt(label, cx2 + 8, chipY + 15, MONO(400, 9.5), hexA(cc, .95));
    if (!all) txt(dispScore(res[i]).toFixed(2), cx2 + cw2 - 8, chipY + 15, MONO(400, 9.5), hexA(C.dim, .9), 'right');
    ctx.restore();
    // 卡 → 下一张卡（或 → OUT）：装配线上的串联段
    if (ap > .5) {
      const ax = cx2 + cw2, ay = chipY + chh / 2;
      if (i < Math.min(CN, CARD_COUNT) - 1) {
        flowLink(ax, ay, ax + GAPX, ay, C.amber, false, t, i);
      }
    }
  }
  const out = recallOutGeometry();
  if (CN > 0 && el > 2.4) {
    const lastX = chipX(CN - 1) + cw2 / 2;
    flowLink(lastX, chipY + chh, lastX, out.y, C.amber, false, t, CN);
  }

  rr(out.x, out.y, out.w, out.h, 6); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
  ctx.strokeStyle = hexA(C.lime, .22); ctx.lineWidth = 1; ctx.stroke();
  if (recallOut.hidden) {
    txt('召回片段', out.x + 10, out.y + 16, F(600, 11), hexA(C.lime, .65));
  }
  return y + h;
}
