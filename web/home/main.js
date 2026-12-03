function frame() {
  // 冷启动加载态：分阶段文案，让用户区分「本地卡了」还是「在等外脑」。
  //   booted=false → 「正在唤醒本地记忆 …」
  //   booted=true 但 Hindsight 还没连上 → 「本地记忆已就绪，正在连接外脑 …」
  //   booted=true 且外脑连上（或纯 local 兜底超时）→ 淡出。
  if (!S.__ovDone) {
    const ov = document.getElementById('loading-overlay');
    if (ov) {
      const txt = document.getElementById('loading-text');
      const sub = document.getElementById('loading-sub');
      if (S.booted) {
        // 记录 booted 时刻，用于「外脑迟迟不来」时的强制淡出兜底
        if (!S.__ovBootAt) S.__ovBootAt = performance.now();
        const waitingHs = S.db === false;
        const tooLong = performance.now() - S.__ovBootAt > 3000;
        if (waitingHs && !tooLong) {
          // 本地已就绪，还在等 Hindsight 后台探测
          if (txt) txt.textContent = '本地记忆已就绪，正在连接外脑 …';
          if (sub) sub.textContent = 'Hindsight 语义服务';
        } else {
          // 外脑已连上，或纯 local 模式等满 3s 兜底，淡出
          ov.classList.add('done');
          S.__ovDone = true;
          setTimeout(() => { if (ov.parentNode) ov.parentNode.removeChild(ov); }, 500);
        }
      }
    } else {
      S.__ovDone = true;
    }
  }
  const t = (performance.now() - S.lastT) / 1000;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  // 网格
  ctx.strokeStyle = 'rgba(90,150,190,.05)'; ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

  // 每一块单独兜底：任何一块抛错都不该让整屏变黑（曾经因为 layers 缺失把画面清空过）
  // err 同时存下完整堆栈，后面会画到面板上，免得只能靠 DevTools 才能看到
  const safe = (fn, name) => {
    try { fn(t); } catch (err) {
      if (!S.errs[name]) {
        S.errs[name] = 1;
        S.errDetail[name] = (err && err.stack) || String(err);
        console.error('[panel] ' + name, err);
      }
    }
  };
  // 召回片段轮换点亮：先推进状态，dynamics/cards 都在同一帧读到同一 level
  const camera = VIEW.recallCamera;
  if (S.anim && !VIEW.recallFocus && camera.scale === 1 && camera.x === 0 && camera.y === 0) {
    try { updateSpotlight(performance.now()); } catch (e) { SPOT.level = 0; }
  } else { SPOT.level = 0; SPOT.cur = -1; }
  safe(header, 'header');
  safe(storage, 'storage');
  safe(dynamics, 'dynamics');
  safe(pipeline, 'pipeline');
  safe(chainCards, 'chain');
  safe(cards, 'cards');
  safe(context, 'context');
  if (!document.body.classList.contains('galaxy-view')) safe(drawBoardLinks, 'links');
  // 提示条必须画在星云之后：先前放在 dynamics 之前，会被星图的底色整块盖掉（等于没画）。
  // 注意 S.db 的语义是「Hindsight 可用」，不是「数据库连上了」：
  // 纯本地模式（mode=local）本来就没有 Hindsight，不该弹红色"库未连接"吓人，
  // 只在 hybrid 掉线时才报错。
  if (S.mode !== 'local' && S.db === false) safe(dbBanner, 'dbBanner');
  else if (catalogGraph && !catalogUnavailable && !catalogGraph.items.length) safe(emptyBanner, 'emptyBanner');
  safe(footer, 'footer');
  safe(diagBanner, 'diag');
  requestAnimationFrame(frame);
}

/* 渲染异常面板：哪个区块抛错就把它画出来（带前几行堆栈），不用开 DevTools 也能定位 */
function diagBanner(t) {
  const keys = Object.keys(S.errs);
  if (!keys.length) return;
  const x = NET.x + 14, w = NET.w - 28;
  let y = NET.y + 62;
  const PL = 11;
  for (const name of keys.slice(0, 4)) {
    const detail = String(S.errDetail[name] || '(无堆栈)').split('\n').slice(0, 6).map(s => s.trim()).filter(Boolean);
    const bh = 30 + detail.length * 14;
    rr(x, y, w, bh, 8);
    ctx.fillStyle = 'rgba(248,113,113,.10)'; ctx.fill();
    ctx.strokeStyle = hexA(C.red, .55); ctx.lineWidth = 1; ctx.stroke();
    txt(`渲染异常 · ${name}`, x + 12, y + 19, F(700, 12), hexA(C.red, .98));
    txt('该区块已跳过绘制', x + w - 12, y + 19, F(400, 10), hexA(C.dim, .95), 'right');
    detail.forEach((s, i) => {
      txt(s.slice(0, 150), x + 12, y + 36 + i * 14, MONO(400, PL - 1.5), hexA(C.dim, .9));
    });
    y += bh + 8;
  }
  txt('F12 → Console 可看完整 trace', x + 12, y + 4, F(400, 10), hexA(C.faint, .9));
}

fit();
new ResizeObserver(fit).observe(cv.parentElement);
requestAnimationFrame(frame);

/* 交互 */
// ESC 关闭 / 双击全屏已在页脚撤掉：面板跑在 iframe 里，window.close() 是空操作，
// requestFullscreen 又会被 permissions policy 拒（client.js 的 allow 列表没有 fullscreen）。
// 留着监听器只会让人以为有快捷键。
cv.addEventListener('click', async ev => {
  const r = cv.getBoundingClientRect();
  const px = (ev.clientX - r.left) / r.width * W;
  const py = (ev.clientY - r.top) / r.height * H;
  // 点「试一次召回」按钮：从记忆总览的检索历史中抽题
  const qb = S.qbtn || { x: 1460, y: 96, w: 116, h: 42 };
  if (px > qb.x && px < qb.x + qb.w && py > qb.y && py < qb.y + qb.h) {
    runOneRecall();
  }
  // 点「🧹 压缩库」按钮：POST /api/engine/compactions
  const cb = S.cbtn;
  if (cb && px > cb.x && px < cb.x + cb.w && py > cb.y && py < cb.y + cb.h) {
    runCompact();
  }
});

/* 手动试跑从历史查询池里抽题。 */
async function runOneRecall() {
  if (S.recalling) return false;
  // 冷却期内直接忽略：连点会让一串召回连续打 DB 连接池（01:17 池满超时就是这么来的）
  if (performance.now() < (S.recallCoolUntil || 0)) return false;
  S.recalling = true;
  try {
    const response = await fetch('/api/search-history/suggestions', { signal:AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('无法读取召回查询池');
    const { queries:pool } = await response.json();
    if (!pool.length) throw new Error('没有可用的历史查询');
    // 查询长短直接决定种子数量：「我叫什么」这种 4 字查询只有 4 个起点，
    // 召回结果看着就像“数据不见了”。这里优先从前一半（信息量更大的）里随机挑，
    // 兼顾随机性和演示时能看到的线索数量。
    const ranked = pool.slice().sort((x, y) => String(y).length - String(x).length);
    const attempts = Math.min(3, ranked.length);
    const signal = AbortSignal.timeout(60000);
    S.pendingAt = performance.now();
    for (let attempt = 0; attempt < attempts; attempt++) {
      const headSize = Math.ceil(ranked.length / 2);
      const [q] = ranked.splice(Math.floor(Math.random() * headSize), 1);
      const params = new URLSearchParams({ query:q, client_source:'web', homepage_sample:'true' });
      const resp = await fetch('/api/memories/search?scope=global&' + params, { signal });
      if (!resp.ok) throw new Error(await resp.text());
      const { hits, recall, recall_run, profile_access, unavailable, query_analysis } = await resp.json();
      // 历史命中可能已失效。换题时保留上一轮的展示。
      if (!hits.length) continue;
      historyRequest?.abort();
      historyRequest = null;
      showRecallSnapshot({
        query:q, at:new Date().toISOString(), client:'web', scope:{kind:'all'}, options:{mode:'hybrid'},
        total:hits.length, status:unavailable?.length ? 'partial' : 'hit', hits, recall, recall_run,
        profile_access, unavailable, analysis:query_analysis
      }, true, performance.now() - S.pendingAt);
      renderHomeList(document.getElementById('home-recall-rows'), 'recall');
      return true;
    }
    return false;
  } catch (err) {
    S.lastRecallError = err.message || String(err);
    alert('召回失败：' + S.lastRecallError);
    return false;
  } finally {
    S.pendingAt = 0;
    S.recalling = false;
    // 无论成败都留 2s 冷却：给连接池喘息，也给按钮一个明确的「稍候」反馈
    S.recallCoolUntil = performance.now() + 2000;
  }
}

/* 手动压缩：POST /api/engine/compactions。旧版服务没有该路由（404）时提示重启插件生效。
   另外引擎自带自动压缩（追加行数超过存活×2.5 时延迟 5s 自动清理），按钮只是手动兜底。 */
async function runCompact() {
  if (S.compacting) return;
  if (!confirm('压缩记忆库文件？\n\n清理追加历史：磁盘显著变小、下次启动明显变快。\n压缩只重写存活集（亚秒级），期间读写不受影响。')) return;
  S.compacting = true;
  try {
    const resp = await fetch('/api/engine/compactions', { method: 'POST' });
    if (resp.status === 404) {
      alert('当前运行的服务还是旧版本，没有 /api/engine/compactions 接口。\n请更新并重启星云服务后重试。');
      return;
    }
    if (!resp.ok) throw new Error(await resp.text());
    const r = await resp.json();
    const b = r.before || {}, a = r.after || {};
    alert(`压缩完成（${r.durationMs}ms）\n\n节点文件行数：${b.nodeLines} → ${a.nodeLines}\n节点文件大小：${b.nodesMB}MB → ${a.nodesMB}MB\n\n下次启动会明显变快。`);
  } catch (err) {
    alert('压缩失败：' + (err.message || err));
  } finally {
    S.compacting = false;
  }
}

window.__S = S;
S.lastT = performance.now();
connect();
requestAnimationFrame(frame);
