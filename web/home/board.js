/* 页脚 */
function footer(t) {
  // 页脚不再是"框内的一条分隔线"：拼上下文框底边 = H - FOOTER_H，
  // 夜间任务行与它**平行**、间距固定 6px（11px 字的字顶 = 框底 + 6）。
  const y = H - FOOTER_H;          // 拼上下文框底边
  // 页脚只保留真实滚动统计这一行。
  // 原来上面还有一行写死的「01:00 夜间任务 · 衰减归档 · 剪枝成边 · 赫布回放 ·
  // MMR 去重 · engram_state 1915」——它不读任何数据、也不触发任何任务，只是旧面板
  // 留下的装饰文案，极易让人误以为系统在 01:00 跑过这些维护，因此删除。
  const row2Y = y + 14;            // 字顶 ≈ y + 6，与框底保持 6px 平行间距

  const total = homepage?.searchHistoryTotal;
  const msg = homepageUnavailable || (homepage && total == null) ? '检索记录暂不可用' :
    total == null ? '正在读取检索记录…' : '检索记录 ' + fmt(total) + ' 条';
  ctx.font = MONO(400, 10.5);
  const mw = ctx.measureText(msg).width;
  ctx.save(); ctx.beginPath(); ctx.rect(24, y, W - 48, 22); ctx.clip();
  const off = (t * 34) % (mw + 260);
  txt(msg, W - 24 - off, row2Y, MONO(400, 10.5), hexA(C.dim, .95));
  txt(msg, W - 24 - off + mw + 260, row2Y, MONO(400, 10.5), hexA(C.dim, .95));
  ctx.restore();
  // ---------- 进度条：随机心电图（ECG） ----------
  {
    const bx = 24, bw = W - 48 - 34, by = H - 16;

    /* 心电谱：每个心搏 = P + QRS + T，位置/幅度/有无 T 波都随机；生成一次后缓存 */
    const ecgKey = bx + '|' + bw + '|' + by;
    if (!S.__ecg || S.__ecg.key !== ecgKey) {
      const beats = [];
      for (let x = 46; x < bw - 26; x += 84 + Math.random() * 108) {
        beats.push({ x, amp: 5.4 + Math.random() * 1.6, tw: Math.random() < .82 ? 1 : 0 });
      }
      const g = (u, c, w) => Math.exp(-Math.pow((u - c) / w, 2));
      const pts = new Float32Array(bw + 2);
      for (let px = 0; px <= bw; px++) {
        let dy = Math.sin(px * .9) * .16;                    // 极轻的基线毛刺
        for (const b of beats) {
          const u = (px - b.x) / 26;
          if (u < -1.4 || u > 3.4) continue;
          dy += b.amp * (
            .17 * g(u, -.34, .16)                            // P 波
            - .20 * g(u, -.11, .085)                         // Q
            + 1.00 * g(u, 0, .070)                           // R（尖峰）
            - .60 * g(u, .14, .095)                          // S
            + .40 * b.tw * g(u, .70, .26)                    // T 波
          );
        }
        pts[px] = dy;
      }
      S.__ecg = { key: ecgKey, pts };
    }
    const ecg = S.__ecg.pts;
    const ecgY = px => by + ecg[Math.max(0, Math.min(bw, Math.round(px - bx)))];
    const pathEcg = (x0, x1) => {
      const a = Math.max(bx, Math.min(bx + bw, x0)), b2 = Math.max(bx, Math.min(bx + bw, x1));
      if (b2 <= a) return false;
      ctx.beginPath();
      for (let px = a; px <= b2; px += 1) {
        const yy = ecgY(px);
        if (px === a) ctx.moveTo(px, yy); else ctx.lineTo(px, yy);
      }
      return true;
    };
    // 轨道（心电细线）
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,.070)'; ctx.lineWidth = .8;
    pathEcg(bx, bx + bw); ctx.stroke();

    const STEPS = 7, CYC = 12.0;                 // 12 秒走完 7 段，每段「冲一下 + 停一下」
    const tt = t % CYC;
    const seg = CYC / STEPS;
    const idx = Math.min(STEPS - 1, Math.floor(tt / seg));
    const frac = (tt - idx * seg) / seg;          // 段内进度 0..1
    const MOVE = .48;                             // 前 48% 冲到位，剩下停顿
    const mv = frac < MOVE ? ease(frac / MOVE) : 1;
    const head = bx + ((idx + mv) / STEPS) * bw;
    const hy = ecgY(head);                       // 头部所在心电高度

    // 彩虹：色相沿轨道递进，并且随时间整体流动
    const hueAt = px => (t * 55 + ((px - bx) / bw) * 300) % 360;

    // 已走过的主体（线体比原来细 1px：2px → 1px，外圈辉光同步收窄 5px → 3.5px）
    const bg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    for (let q = 0; q <= 8; q++) {
      const qx = bx + (q / 8) * bw;
      bg.addColorStop(q / 8, `hsla(${hueAt(qx).toFixed(0)}, 92%, 62%, ${(.40 + .28 * (q / 8)).toFixed(2)})`);
    }
    if (head > bx) {
      ctx.save();
      ctx.shadowColor = `hsla(${hueAt(head).toFixed(0)}, 95%, 65%, .50)`;
      ctx.shadowBlur = 8;
      ctx.strokeStyle = bg; ctx.lineWidth = 3;
      pathEcg(bx, head); ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = bg; ctx.lineWidth = .5;
      pathEcg(bx, head); ctx.stroke();
    }

    // 发光头的拖尾：头部往后 90px 的彗尾，越靠近头越亮，跟着心电起伏
    const TAIL = 90 + 60 * (frac < MOVE ? (1 - mv) : 1);
    if (head - TAIL > bx) {
      const tg = ctx.createLinearGradient(head - TAIL, 0, head, 0);
      tg.addColorStop(0, `hsla(${hueAt(head).toFixed(0)}, 95%, 68%, 0)`);
      tg.addColorStop(.45, `hsla(${hueAt(head).toFixed(0)}, 95%, 68%, .18)`);
      tg.addColorStop(.82, `hsla(${hueAt(head).toFixed(0)}, 96%, 72%, .55)`);
      tg.addColorStop(1, `hsla(${hueAt(head).toFixed(0)}, 98%, 80%, .95)`);
      ctx.save();
      ctx.shadowColor = `hsla(${hueAt(head).toFixed(0)}, 96%, 70%, .85)`;
      ctx.shadowBlur = 13;
      ctx.strokeStyle = tg; ctx.lineWidth = 4.5;
      pathEcg(head - TAIL, head); ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = tg; ctx.lineWidth = 1.6;
      pathEcg(head - TAIL, head); ctx.stroke();
      ctx.restore();
    }

    // 分段刻度（跟着心电高度）
    for (let k = 1; k < STEPS; k++) {
      const px = bx + (k / STEPS) * bw;
      ctx.fillStyle = hexA('#ffffff', k <= idx ? .18 : .07);
      ctx.fillRect(px - .5, ecgY(px) - 4, 1, 8);
    }

    // 停顿瞬间的爆点：单次闪光 + 火花
    const pf = frac >= MOVE ? Math.max(0, 1 - (frac - MOVE) / .34) : 0;
    if (pf > 0) {
      const pr = 4 + 34 * (1 - pf);
      ctx.save();
      ctx.shadowColor = `hsla(${hueAt(head).toFixed(0)}, 95%, 68%, ${(.85 * pf).toFixed(2)})`;
      ctx.shadowBlur = 16 * pf;
      ctx.strokeStyle = `hsla(${hueAt(head).toFixed(0)}, 95%, 70%, ${(.9 * pf).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(head, hy + .5, pr, 0, 6.3); ctx.stroke();
      ctx.restore();
      for (let k = 0; k < 9; k++) {
        const ang = (k / 9) * 6.283 + idx * 1.7;
        const dist = (1 - pf) * (22 + (k % 3) * 12);
        const sx = head + Math.cos(ang) * dist;
        const sy = hy + Math.sin(ang) * dist * .8;
        ctx.fillStyle = `hsla(${(hueAt(head) + (k % 3) * 55).toFixed(0) % 360}, 95%, 70%, ${(.85 * pf).toFixed(2)})`;
        ctx.beginPath(); ctx.arc(sx, sy, 1.3 * pf + .4, 0, 6.3); ctx.fill();
      }
    }

    // 头部亮点
    const pulse = .55 + .45 * Math.sin(t * 6.0);
    ctx.save();
    ctx.shadowColor = `hsla(${hueAt(head).toFixed(0)}, 95%, 70%, .95)`; ctx.shadowBlur = 10 + 6 * pulse;
    ctx.fillStyle = hexA('#ffffff', .92);
    ctx.beginPath(); ctx.arc(head, hy + .5, 2.1 + .8 * pulse + 1.6 * pf, 0, 6.3); ctx.fill();
    ctx.restore();
    ctx.restore();
  }
}


/* 记忆库掉线时的一条明确提示（否则整屏都是 0，容易以为面板坏了） */
function dbBanner(t) {
  const x = NET.x + 16, y = NET.y + 56, w = NET.w - 32, h = 34;
  const pulse = .55 + .25 * Math.sin(t * 3);
  rr(x, y, w, h, 8);
  ctx.fillStyle = 'rgba(248,113,113,.10)'; ctx.fill();
  ctx.strokeStyle = hexA(C.red, .45 * pulse); ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = hexA(C.red, .95);
  ctx.beginPath(); ctx.arc(x + 18, y + h / 2, 3.4, 0, 6.3); ctx.fill();
  txt('记忆库未连接 · 数据源没有响应', x + 32, y + 22, F(400, 12.5), hexA(C.red, .95));
  const msg = '面板照常运行，恢复后自动补数据（检查 Hindsight API 或 PostgreSQL）';
  txt(msg, x + w - 16, y + 22, F(400, 11), hexA(C.mute, .9), 'right');
}

/* 记忆目录加载成功且为空时，显示空状态。 */
function emptyBanner(t) {
  const x = NET.x + 16, y = NET.y + 56, w = NET.w - 32, h = 34;
  const pulse = .55 + .25 * Math.sin(t * 2.2);
  rr(x, y, w, h, 8);
  ctx.fillStyle = 'rgba(251,191,36,.07)'; ctx.fill();
  ctx.strokeStyle = hexA(C.amber, .30 + .12 * pulse); ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = hexA(C.amber, .95);
  ctx.beginPath(); ctx.arc(x + 18, y + h / 2, 3.4, 0, 6.3); ctx.fill();
  const title = '暂无可展示的记忆';
  txt(title, x + 32, y + 22, F(600, 12.5), hexA(C.amber, .95));
  const msg = '可在「记忆总览」查看记忆目录';
  const room = w - 32 - measure(title, F(600, 12.5)) - 24;
  if (room > 60) txt(fitText(msg, room, F(400, 11)), x + w - 16, y + 22, F(400, 11), hexA(C.dim, .95), 'right');
}

/* 统一的呼吸相位：落点辉光与「正在被点亮的召回片段」共用同一个频率，
   这样球体上的光和卡片的微光看起来是同一口气。 */
function breath(t, ph) { return .5 + .5 * Math.sin(t * 3 + (ph || 0) * .7); }

/* ---------------- 召回片段轮换点亮 ----------------
   规则：
   - 只有在图里找得到本地节点的片段才有资格（Hindsight 片段没有本地节点，直接跳过）；
   - 每片点亮 3 秒：0.6s 淡入 + 1.8s 保持 + 0.6s 淡出，缓动曲线，不跳变；
   - 相邻片段不连续点亮（下一片与当前卡片序号至少差 2），避免并排一起闪；
   - 优先挑选「邻居里种子/1 跳/2 跳更多」的节点（rich 越大越优先）。 */
const SPOT = { key: '', list: [], cur: -1, nodeId: '', start: 0, level: 0 };
const SPOT_PERIOD = 3000, SPOT_IN = 600, SPOT_HOLD = 1800;
const easeInOut = (x) => { const v = clamp(x); return v * v * (3 - 2 * v); };

function updateSpotlight(now) {
  const a = S.anim;
  if (!a || !a.results || !a.results.length) {
    SPOT.cur = -1; SPOT.nodeId = ''; SPOT.level = 0; return;
  }
  const key = a.query + '|' + Math.round(a.t0 || 0);
  if (SPOT.key !== key) {
    // 节点还没做 3D 投影（sx 未生成）时先别建列表，否则这一帧会筛出空表、
    // 然后 key 已经锁住，就再也不会重建 —— 表现为"轮换完全不工作"。
    if (!nodes.length || nodes[0].sx === undefined) return;
    SPOT.key = key;
    const list = [];
    for (let i = 0; i < a.results.length; i++) {
      const r = a.results[i];
      if (!r || r.source === 'hindsight') continue;
      const n = r.id ? recallNode(String(r.id)) : null;
      if (!n) continue;
      // 轮换点亮的就是「这张片段自己在图里的那个节点」：
      // 它平时是暗点，轮到时被光晕临时点亮 —— 这才是"把召回片段点亮"的观感。
      // （Hindsight 片段没有本地节点，前面已经跳过。）
      // 只排除投影跑到星云可视区之外的节点，否则光环画在裁剪区外等于没画。
      const spread = Math.min(NET.w, NET.h) * .52;
      if (!(Math.hypot(n.sx - NET.cx, n.sy - NET.cy) <= spread)) continue;
      // 「种子/1 跳/2 跳 更多的优先」：看这个节点在点亮子图里的邻接权重
      let rs = 0, r1 = 0, r2 = 0;
      for (const [id] of (adj.get(n.id) || [])) {
        const k = nbyId.get(id);
        if (!k) continue;
        if (k.hop === 0) rs++;
        else if (k.hop === 1) r1++;
        else if (k.hop === 2) r2++;
      }
      const rich = 3 * rs + 2 * r1 + r2;
      list.push({ i, rich, nodeId: n.id });
    }
    list.sort((p2, q2) => q2.rich - p2.rich);
    SPOT.list = list;
    SPOT.cur = -1; SPOT.nodeId = ''; SPOT.start = now - SPOT_PERIOD; SPOT.level = 0;
  }
  if (!SPOT.list.length) {
    // 这一轮没有可点亮的片段（例如结果全是 Hindsight）：把 key 放开，后续帧再试
    SPOT.key = ''; SPOT.cur = -1; SPOT.nodeId = ''; SPOT.level = 0; return;
  }
  let el = now - SPOT.start;
  if (SPOT.cur < 0 || el >= SPOT_PERIOD) {
    const prev = SPOT.cur;
    // 候选 = 除当前这张以外的所有片段；相邻卡片降权到 30%（不是禁止）。
    // 因为同一时刻只会亮一张，"相邻不重叠"本来就不会同时闪；
    // 如果像之前那样硬性禁止相邻，3 张候选里中间那张永远轮不到。
    const use = prev < 0 ? SPOT.list : SPOT.list.filter((e) => e.i !== prev);
    let totalW = 0;
    for (const e of use) {
      const adj = prev >= 0 && Math.abs(e.i - prev) < 2;
      totalW += (1 + e.rich) * (adj ? .3 : 1);
    }
    let r = Math.random() * totalW;
    let pick = use[use.length - 1];
    for (const e of use) {
      const adj = prev >= 0 && Math.abs(e.i - prev) < 2;
      r -= (1 + e.rich) * (adj ? .3 : 1);
      if (r <= 0) { pick = e; break; }
    }
    SPOT.cur = pick.i;
    SPOT.nodeId = pick.nodeId;
    // 跨周期时把余量带过去，保持严格的 3s 节奏，不累积漂移
    SPOT.start = el >= SPOT_PERIOD ? SPOT.start + SPOT_PERIOD * Math.floor(el / SPOT_PERIOD) : now;
    el = now - SPOT.start;
  }
  let lv;
  if (el < SPOT_IN) lv = easeInOut(el / SPOT_IN);
  else if (el < SPOT_IN + SPOT_HOLD) lv = 1;
  else lv = 1 - easeInOut((el - SPOT_IN - SPOT_HOLD) / (SPOT_PERIOD - SPOT_IN - SPOT_HOLD));
  SPOT.level = clamp(lv);
}
/* 连线落点辉光：左栏与右侧共用同一套样式（呼吸光晕 + 小环 + 中心点）。
   之前右侧召回线走的是 PIPE 的另一套更大的光环，跟左边对不上，所以单独抽出来。 */
function drawLandingGlow(x, y, col, t, phase) {
  const pulse = breath(t, phase);
  const glowR = 17 + 5 * pulse;
  const g = ctx.createRadialGradient(x, y, 0, x, y, glowR);
  g.addColorStop(0, hexA(col, .36 + .22 * pulse));
  g.addColorStop(.38, hexA(col, .12 + .09 * pulse));
  g.addColorStop(1, hexA(col, 0));
  ctx.beginPath(); ctx.arc(x, y, glowR, 0, 6.283);
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = hexA(col, .28 + .14 * pulse); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 6.283); ctx.stroke();
  ctx.fillStyle = hexA(col, .70);
  ctx.beginPath(); ctx.arc(x, y, 1.4, 0, 6.283); ctx.fill();
}
/* ---------------- 主循环 ---------------- */

/* ===== 板块 → 星云 / 管线 / 证据 / 拼上下文：按 panel-links-preview 的方案渲染 =====
   写入：实线 + 彗尾粒子朝内 + 星云入口呼吸环
   召回：虚线 + 彗尾粒子朝外 + 球面切口弧
   query 芯片：左侧竖条 + 右侧输出点 + 呼吸外发光 */
function drawBoardLinks(t) {
  S.recallPins = [];
  if (!nodes.length) return;
  const TAU = 6.283185307;
  // 板块连线固定在动力学面板上，落点只随面板布局改变。
  const radius = Math.max(1, Math.min(NET.w, NET.h) * .40);
  // 平移左右圆弧，使最外侧距对应边框约为面板宽度的 20%。
  const sideOffset = NET.w * .30 - radius;
  const arcAt = (th, offsetX = 0) => ({
    x: NET.cx + offsetX + Math.cos(th) * radius,
    y: NET.cy + Math.sin(th) * radius,
  });
  const bez = (p0, p1, p2, p3, k) => {
    const mk = 1 - k;
    return {
      x: mk * mk * mk * p0.x + 3 * mk * mk * k * p1.x + 3 * mk * k * k * p2.x + k * k * k * p3.x,
      y: mk * mk * mk * p0.y + 3 * mk * mk * k * p1.y + 3 * mk * k * k * p2.y + k * k * k * p3.y,
    };
  };
  const polyPoint = (pts, u) => {
    const seg = []; let L = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      seg.push(d); L += d;
    }
    let target = u * L;
    for (let i = 0; i < seg.length; i++) {
      if (target <= seg[i] || i === seg.length - 1) {
        const k = seg[i] ? Math.min(1, target / seg[i]) : 0;
        return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k };
      }
      target -= seg[i];
    }
    return pts[pts.length - 1];
  };
  const ctrlFor = (lk, b) => {
    const A = lk.from, off = lk.dir === 'in' ? 0 : 12;
    if (lk.side === 'L') {
      const c1 = { x: A.x + 18 + off * .5, y: A.y + (b.y - A.y) * .14 };
      const c2 = { x: clamp(NET.x + 20 + off, NET.x + 4, b.x - 20), y: b.y };
      return [c1, c2];
    }
    if (lk.side === 'R') {
      // 右栏（数据链）→ 星云：两条线共用同一形状的控制点，
      // 只随端点整体上下平移 —— 这样它们全程等距，是真正的平行双线。
      const kx = clamp(Math.abs(A.x - b.x) * .38, 16, 96);
      const kx2 = clamp(Math.abs(A.x - b.x) * .24, 10, 56);
      const c1 = { x: A.x - kx, y: A.y + (b.y - A.y) * .12 };
      const c2 = { x: b.x + kx2, y: b.y };
      return [c1, c2];
    }
    const band = NET.y - 26 - off * .6;
    return [{ x: A.x + off * .3, y: band }, { x: b.x + off * .4, y: band }];
  };

  // ---- 左栏卡片的示意连线 ----
  const rail = S.railRects || [];
  const LINKS = [];
  rail.forEach(r => {
    const y = r.y + r.h / 2;
    const po = Math.min(16, Math.max(10, r.h * .2));
    LINKS.push({ from: { x: r.x + r.w, y: y - po }, title:`${r.title} → 动力学层`, col: r.col, side: 'L', dir: 'in' });
    LINKS.push({ from: { x: r.x + r.w, y: y + po }, title:`动力学层 → ${r.title}`, col: r.col, side: 'L', dir: 'out' });
  });

  /* ---- 右侧 8 条线统一排布 ----
     右侧同时有「数据链 4 张小卡」和「召回片段 4 张小卡」两组线（各 4 条）。
     之前两组各按自己的角度铺，落点混在一起就互相穿插。
     现在把所有右侧锚点**按源 y 排序**后，在右外壳上均匀分配角度：
     同一半径 → 同一弧长间距；源在上→落点在上，源在下→落点在下，8 条线不会交叉。 */
  const stepRad = 40 / radius;
  const rightPlan = (() => {
    const items = [];
    (S.chainRows || []).forEach((row) => items.push({ y:row.y, kind:'chain', col:row.col, title:row.k }));
    const viewport = cardGeom();
    for (const {result,y} of visibleRecallCards(viewport)) {
      const center = y + viewport.chh / 2;
      if (center < viewport.top || center >= viewport.top + viewport.height) continue;
      items.push({ y:center, kind:'recall', result, col:recallPath(result.arm).color });
    }
    items.sort((p, q) => p.y - q.y);
    const n = items.length;
    const half = clamp((stepRad * Math.max(0, n - 1)) / 2, .12, 1.1);
    items.forEach((it, k) => { it.theta = n > 1 ? -half + (2 * half * k) / (n - 1) : 0; });
    return items;
  })();
  // ---- 右栏「数据链」4 张小卡 ↔ 星云：每张卡一条**单向实线** ----
  // 卡片之间的数据关系是"这张图怎么铺出来的"（来源 / 分层 / 边 / 活性），
  // 按连线协议：单向通信只画一条实线；颜色取该卡自己的颜色。
  // 起点在每张小卡**自己的左缘**（不是框体边），落点吸到右外壳中线；
  // 4 个落点按行序扇开（-24°…+24°），出口/入口都水平，四条线不交叉。
  {
    // 落点回到「每张小卡左侧边缘的竖直中点」：卡片左缘 x = CHAIN_BOX.x + 12，
    // 竖直中点就是行中心 y。标签右侧那套空档锚点已撤销。
    rightPlan.filter((it) => it.kind === 'chain').forEach((it) => {
      LINKS.push({
        from: { x: CHAIN_BOX.x + 12, y: it.y },
        title:`引擎数据链 · ${it.title}`,
        col: it.col,
        side: 'R', dir: 'in',
        _target: arcAt(it.theta, sideOffset),
      });
    });
  }

  // ---- 顶部管线 / 证据 / 拼上下文：折线 ----
  const st = S.stageRects || [];
  const PIPE = [];
  let Q = null, lane1 = 0, lane2 = 0;
  if (st.length === 4) {
    const box = k => ({ x: st[k].x, w: st[k].w, cx: st[k].x + st[k].w / 2, top: st[k].y, bot: st[k].y + st[k].h, cy: st[k].y + st[k].h / 2 });
    const E = box(0), H = box(1), B = box(2), R = box(3);
    Q = { x: RET.x + 16, y: RET.y + 44, w: 78, h: 28 };   // 底边不动，上边界再上抬 5px
    lane1 = Q.y - 4;                   // 查询→EMBED 车道
    lane2 = Q.y + Q.h + 4;             // 查询→BM25 车道
    const busA = E.top - 8;            // 向量臂总线（HNSW→RRF）
    const busB = E.top - 16;           // 词法臂总线（BM25→RRF）
    // 两条线从芯片右缘出发，平行向右，再各自垂直落进 EMBED / BM25
    const qMid = Q.y + Q.h / 2;
    lane1 = Q.y + Q.h / 2; lane2 = RET.y + 60;
    PIPE.push({ pts: [{ x: Q.x + Q.w, y: lane1 }, { x: E.cx, y: lane1 }, { x: E.cx, y: E.top - 1 }], col: C.cyan });
    PIPE.push({ pts: [{ x: Q.x + Q.w, y: qMid }, { x: Q.x + Q.w + 14, y: lane2 }, { x: B.cx - 22, y: lane2 }, { x: B.cx - 22, y: B.top - 1 }], col: C.cyan });
    PIPE.push({ pts: [{ x: E.x + E.w + 1, y: E.cy - 2.6 }, { x: H.x - 1, y: H.cy - 2.6 }], col: C.cyan });
    PIPE.push({ pts: [{ x: H.x - 1, y: H.cy + 2.6 }, { x: E.x + E.w + 1, y: E.cy + 2.6 }], col: C.violet, rev: true });
    PIPE.push({ pts: [{ x: H.cx, y: H.top - 1 }, { x: H.cx, y: busA }, { x: R.cx - 22, y: busA }, { x: R.cx - 22, y: R.top - 1 }], col: C.violet });
    PIPE.push({ pts: [{ x: B.cx, y: B.top - 1 }, { x: B.cx, y: busB }, { x: R.cx, y: busB }, { x: R.cx, y: R.top - 1 }], col: C.lime });
    PIPE.push({ pts: [{ x: R.cx + 22, y: R.top - 1 }, { x: R.cx + 22, y: busB - 10 }, { x: B.cx + 22, y: busB - 10 }, { x: B.cx + 22, y: B.top - 1 }], col: C.amber });
    // 检索层的出口接在右侧圆弧上端，和下方的端点留一格间距。
    const entryAngle = Math.max(-Math.PI / 2, (rightPlan[0]?.theta ?? 0) - stepRad);
    LINKS.push({ from: { x: R.cx, y: R.bot }, title:'检索层 → 动力学层', col: C.amber, side: 'T', dir: 'in',
      _target:arcAt(entryAngle, sideOffset) });
  }

  // 星云 → 召回卡片：按**真实召回条数**连线（实线、粒子向内流；端点落在小卡左缘）
  rightPlan.filter((it) => it.kind === 'recall').forEach((it) => {
    const pt = arcAt(it.theta, sideOffset);
    const card = { x:CARDS.x + 12, y:it.y };
    S.recallPins.push({ ...pt, result:it.result }, { ...card, result:it.result });
    PIPE.push({ col: it.col, neb: pt, pts: [pt, card] });
  });
  // 召回片段 → 拼上下文：选中的片段拼进上下文（纵向汇流）
  PIPE.push({
    col: C.amber,
    pts: [
      { x: CARDS.x + CARDS.w - 46, y: CARDS.y + CARDS.h + 1 },
      { x: CARDS.x + CARDS.w - 46, y: CTX.y - 8 },
      { x: CTX.x + CTX.w - 46, y: CTX.y - 8 },
      { x: CTX.x + CTX.w - 46, y: CTX.y + 1 },
    ],
  });
  // 数据链 → 召回片段 / 拼上下文：库口统计是这两块的上游。
  // 走线按「从框体右侧出线」：右缘出来 → 沿右栏外侧的走线道（+12px）垂直向下
  // → 下面框体的右缘接入；不再从数据链框体正下方钻出来、也不压住卡片区。
  {
    const busX = CHAIN_BOX.x + CHAIN_BOX.w + 12;
    const y0 = CHAIN_BOX.y + Math.round(CHAIN_BOX.h * .55);   // 右缘出线高度
    const yIn = CARDS.y + 30;                                  // 并入召回片段
    const y1 = CTX.y + Math.round(CTX.h * .45);                // 汇入拼上下文
    PIPE.push({
      col: C.amber,
      pts: [
        { x: CHAIN_BOX.x + CHAIN_BOX.w, y: y0 },
        { x: busX, y: y0 },
        { x: busX, y: y1 },
        { x: CTX.x + CTX.w, y: y1 },
      ],
    });
    // 支路：在召回片段右侧并入（起点落在主干上，自动形成 T 形接点）
    PIPE.push({
      col: C.amber,
      pts: [
        { x: busX, y: yIn },
        { x: CARDS.x + CARDS.w, y: yIn },
      ],
    });
  }

  // ---- query 芯片 ----
  if (Q) {
    const pulse = .5 + .5 * Math.sin(t * 2.2);
    const cX = Q.x + Q.w / 2, cY = Q.y + Q.h / 2;
    const g = ctx.createRadialGradient(cX, cY, 2, cX, cY, 48);
    g.addColorStop(0, hexA(C.cyan, .16 + .10 * pulse)); g.addColorStop(1, hexA(C.cyan, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cX, cY, 48, 0, TAU); ctx.fill();
    rr(Q.x, Q.y, Q.w, Q.h, 6);
    ctx.fillStyle = 'rgba(11,20,31,.92)'; ctx.fill();
    ctx.strokeStyle = hexA(C.cyan, .55 + .25 * pulse); ctx.lineWidth = 1.2; ctx.stroke();
    // 左侧标记：带闪烁光晕的光点（原来是竖线）
    const dp = .5 + .5 * Math.sin(t * 3.2);
    const dX = Q.x + 12, dY = Q.y + Q.h / 2;
    const dR = 9 + 3 * dp;
    const dg = ctx.createRadialGradient(dX, dY, 0, dX, dY, dR);
    dg.addColorStop(0, hexA(C.cyan, .58 + .32 * dp));
    dg.addColorStop(.38, hexA(C.cyan, .18 + .14 * dp));
    dg.addColorStop(1, hexA(C.cyan, 0));
    ctx.fillStyle = dg; ctx.beginPath(); ctx.arc(dX, dY, dR, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(dX, dY, 2.6, 0, TAU);
    ctx.fillStyle = hexA(C.cyan, .78 + .22 * dp); ctx.fill();
    txt('H-C-D', Q.x + 25, Q.y + 18, MONO(600, 11.5), '#eaf2fb');
  }
  function w0(q) { return Math.max(80, RET.x + RET.w - 240 - (q.x + q.w + 10)); }

  // ---- 折线（管线 / 证据 / 拼上下文）----
  PIPE.forEach((p, i) => {
    const pts = p.pts.slice();
    if (p.horiz) {
      const refY = p.yRef !== undefined ? p.yRef : (p.rev ? pts[pts.length - 1].y : pts[0].y);
      for (let k = 0; k < pts.length; k++) pts[k] = { x: pts[k].x, y: refY };
    }
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    pts.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    if (p.dashed) ctx.setLineDash([7, 5]);
    ctx.strokeStyle = hexA(p.col, p.dashed ? .14 : .22);
    ctx.lineWidth = p.dashed ? 1.1 : 1.2; ctx.stroke();
    ctx.setLineDash([]);
    for (let j = 0; j < 2; j++) {
      const u0 = (t * .34 + j * .5 + i * .19) % 1;
      const u = p.rev ? 1 - u0 : u0;
      const pos = polyPoint(pts, u);
      for (let b = 4; b >= 1; b--) {
        const q = polyPoint(pts, p.rev ? Math.min(1, u + b * .012) : Math.max(0, u - b * .012));
        ctx.beginPath(); ctx.arc(q.x, q.y, 2.4 - b * .35, 0, TAU);
        ctx.fillStyle = hexA(p.col, .34 - b * .06); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(pos.x, pos.y, 3.2, 0, TAU);
      ctx.fillStyle = hexA(p.col, .14); ctx.fill();
      ctx.beginPath(); ctx.arc(pos.x, pos.y, 1.5, 0, TAU);
      ctx.fillStyle = hexA(p.col, .95); ctx.fill();
    }
    const ends = [pts[0], pts[pts.length - 1]];
    // 与星云接触的那一端：与左栏同一套呼吸光晕（不再用更大更亮的一版）
    if (p.neb) drawLandingGlow(p.neb.x, p.neb.y, p.col, t, i * .9);
    ends.forEach(pt => {
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.4, 0, TAU);
      ctx.fillStyle = hexA(p.col, .12); ctx.fill();
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 2.2, 0, TAU);
      ctx.fillStyle = hexA(p.col, .85); ctx.fill();
    });
    ctx.restore();
  });

  // 左栏落点按卡片上下顺序等距排在固定圆弧上。
  const railLinks = LINKS.filter(lk => lk.side === 'L');
  const halfArc = Math.min(40 * Math.max(0, railLinks.length - 1) / (2 * radius), 1.2);
  railLinks.forEach((lk, i) => {
    lk._target = arcAt(Math.PI + halfArc - 2 * halfArc * i / (railLinks.length - 1), -sideOffset);
  });

  LINKS.forEach((lk, i) => {
    ctx.save();
    if (lk.side === 'L') {
      ctx.beginPath();
      ctx.rect(0, RET.y - 6, CARDS.x - 2, CTX.y - RET.y + 12);
      ctx.clip();
    } else if (lk.side === 'R') {
      // 右走廊：从星云中心线到数据链卡左缘，别的区域一律不画
      ctx.beginPath();
      // 端点就在卡片左缘（CHAIN_BOX.x + 12），裁剪框必须把这一小段也包进去，
      // 否则线会被裁在框体外侧 10px，看起来"没接上卡片"。
      ctx.rect(NET.cx, RET.y - 6, CHAIN_BOX.x + 15 - NET.cx, CTX.y - RET.y + 12);
      ctx.clip();
    }
    const target = lk._target;
    const tip = { title:lk.title, detail:'板块连线端点', color:lk.col };
    S.recallPins.push({ ...target, ...tip }, { ...lk.from, ...tip });
    const c = ctrlFor(lk, target);
    const c1 = c[0], c2 = c[1];
    const isIn = lk.dir === 'in';
    // 板块侧的出/入端口：一个实心点 + 一圈淡光，两个端口上下分开、互不重叠
    ctx.beginPath(); ctx.arc(lk.from.x, lk.from.y, 7, 0, TAU);
    ctx.fillStyle = hexA(lk.col, .13); ctx.fill();
    ctx.beginPath(); ctx.arc(lk.from.x, lk.from.y, isIn ? 2.6 : 2.1, 0, TAU);
    ctx.fillStyle = hexA(lk.col, isIn ? .92 : .62); ctx.fill();
    if (!isIn) { ctx.beginPath(); ctx.arc(lk.from.x, lk.from.y, 4.2, 0, TAU); ctx.strokeStyle = hexA(lk.col, .5); ctx.lineWidth = 1; ctx.stroke(); }
    ctx.save();
    ctx.setLineDash(isIn ? [] : [7, 5]);
    ctx.beginPath();
    ctx.moveTo(lk.from.x, lk.from.y);
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, target.x, target.y);
    ctx.strokeStyle = hexA(lk.col, isIn ? .20 : .14);
    ctx.lineWidth = isIn ? 1.4 : 1.1;
    ctx.stroke();
    ctx.restore();

    const NP = isIn ? 4 : 3;
    for (let p = 0; p < NP; p++) {
      const raw = ((t * .22 + p / NP + i * .07) % 1);
      const k = isIn ? raw : 1 - raw;
      const pt = bez(lk.from, c1, c2, target, k);
      // 与四段管线上方同一套：4 段彗尾
      for (let b = 4; b >= 1; b--) {
        const kk = k - (isIn ? b : -b) * .012;
        if (kk < 0 || kk > 1) break;
        const q = bez(lk.from, c1, c2, target, kk);
        ctx.beginPath();
        ctx.arc(q.x, q.y, 2.4 - b * .35, 0, TAU);
        ctx.fillStyle = hexA(lk.col, .34 - b * .06); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.2, 0, TAU);
      ctx.fillStyle = hexA(lk.col, .14); ctx.fill();
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 1.5, 0, TAU);
      ctx.fillStyle = hexA(lk.col, .95); ctx.fill();
    }

    // 星云入口：写入呼吸环 / 召回球面切口弧
    ctx.save();
    ctx.translate(target.x, target.y);
    const pulse = .5 + .5 * Math.sin(t * 3 + i);
    // 接触光晕（左栏链路落点）
    const glowR = 17 + 5 * pulse;
    const glowG = ctx.createRadialGradient(0, 0, 0, 0, 0, glowR);
    glowG.addColorStop(0, hexA(lk.col, .36 + .22 * pulse));
    glowG.addColorStop(.38, hexA(lk.col, .12 + .09 * pulse));
    glowG.addColorStop(1, hexA(lk.col, 0));
    ctx.beginPath(); ctx.arc(0, 0, glowR, 0, TAU);
    ctx.fillStyle = glowG; ctx.fill();
    if (isIn) {
      drawLandingGlow(0, 0, lk.col, t, i);
    } else {
      const ea = Math.atan2(target.y - NET.cy, target.x - NET.cx);
      // 注意：此处 ctx 已 translate 到 target，圆弧圆心必须减掉该平移量，否则会画到面板外
      const acx = NET.cx - target.x, acy = NET.cy - target.y;
      const rr0 = Math.hypot(target.x - NET.cx, target.y - NET.cy);
      // 弧盖只做「贴着球面的小月牙」（约 12px 长），避免相邻触点的弧连成一条线
      const half = Math.min(.06, 4 / Math.max(1, rr0));
      ctx.strokeStyle = hexA(lk.col, .30 + .18 * pulse);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(acx, acy, rr0 - 3.2, ea - half, ea + half);
      ctx.strokeStyle = hexA(lk.col, .26 + .14 * pulse); ctx.lineWidth = 1.1; ctx.stroke();
      ctx.fillStyle = hexA(lk.col, .55);
      ctx.beginPath(); ctx.arc(0, 0, 1.3, 0, TAU); ctx.fill();
    }
    ctx.restore();
    ctx.restore();
  });
}
