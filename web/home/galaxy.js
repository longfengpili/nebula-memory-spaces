function updateRecallCamera(target, route) {
  const {x,y,w,h,cx,cy} = NET;
  const camera = VIEW.recallCamera;
  let scale = 1, dx = 0, dy = 0;
  if (target) {
    const points = route || [target];
    const xs = [0, ...points.map(node => node.sx - cx)];
    const ys = [0, ...points.map(node => node.sy - cy)];
    const left = x + 44, right = x + w - 44, top = y + 86, bottom = y + h - 44;
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    scale = Math.min(1.36, (right-left)/Math.max(1,maxX-minX), (bottom-top)/Math.max(1,maxY-minY));
    dx = clamp(x + w*.60 - cx - (target.sx-cx)*scale, left-cx-minX*scale, right-cx-maxX*scale);
    dy = clamp((top+bottom)/2 - cy - (target.sy-cy)*scale, top-cy-minY*scale, bottom-cy-maxY*scale);
  }
  const now = performance.now();
  const step = reducedMotion.matches ? 1 : 1 - Math.exp(-(now-camera.at)/85);
  camera.at = now;
  const approach = (value, goal, threshold) => Math.abs(value-goal) < threshold ? goal : lerp(value, goal, step);
  camera.x = approach(camera.x, dx, .25);
  camera.y = approach(camera.y, dy, .25);
  camera.scale = approach(camera.scale, scale, .001);
  return camera;
}

function recallFocusLabel(title, px, py, color) {
  const font = F(600, 10.5);
  const label = fitText(title, Math.min(290, NET.w - 52), font);
  const width = measure(label,font) + 16;
  const left = clamp(px, NET.x + 10, NET.x + NET.w - width - 10);
  rr(left,py,width,23,5);
  ctx.fillStyle = '#101c2a'; ctx.fill();
  ctx.strokeStyle = hexA(color,.65); ctx.lineWidth = 1; ctx.stroke();
  txt(label,left+8,py+16,font,hexA(color,.98));
}

// 星尘只生成一次；画布缩放和召回动画都复用同一张背景。
const spiralDust = (() => {
  const layer = document.createElement('canvas');
  layer.width = 900; layer.height = 600;
  const dust = layer.getContext('2d');
  let state = 6173;
  const random = () => ((state = (Math.imul(state,1664525) + 1013904223) >>> 0) / 4294967296);
  dust.translate(450,300); dust.rotate(.24); dust.scale(1,.46);
  const haze = dust.createRadialGradient(0,0,0,0,0,380);
  haze.addColorStop(0,'rgba(171,121,152,.13)');
  haze.addColorStop(.44,'rgba(137,96,151,.065)');
  haze.addColorStop(1,'rgba(137,96,151,0)');
  dust.fillStyle = haze; dust.fillRect(-400,-400,800,800);
  for (let i=0; i<18000; i++) {
    const r = Math.sqrt(random()) * 445;
    const spread = (random()+random()+random()-1.5) * .45;
    const angle = (i % 3) * Math.PI*2/3 + r/160 + spread;
    const px = Math.cos(angle)*r, py = Math.sin(angle)*r;
    const opacity = (.09 + random()*.25) * Math.sin(Math.PI*r/460);
    dust.fillStyle = hexA(i%4 ? '#ba87bd' : '#e6afc4',opacity);
    dust.beginPath(); dust.arc(px,py,.6+random()*2.2,0,Math.PI*2); dust.fill();
  }
  return layer;
})();

function dynamics(t) {
  const { x, y, w, h, cx, cy } = NET;
  const a = S.anim;
  const el = a && !reducedMotion.matches ? (performance.now() - a.t0) / 1000 : 99;
  panel(x, y, w, h, C.blue, .20);
  borderPulse(x, y, w, h, C.blue, active('dynamics', 2.8), 1.1, 'pulse');
  zoneTitle(x + 16, y + 24, '③', '动力学层', 'DYNAMICS', C.blue);
  const visibleNodes = displayedRecallNodes();
  const displayStatus = visibleNodes.length ? '本次显示 ' + visibleNodes.length + ' 个记忆点' :
    S.recalling ? '正在召回…' : !a ? '等待召回' :
    !a.results.length ? '本次召回没有命中' : '本次召回没有可定位的记忆点';
  txt(displayStatus, x + w - 16, y + 24, MONO(400, 10), hexA(C.dim, .95), 'right');

  const profileText = homeProfileStatus.textContent;
  const profileFont = F(400, 10.5);
  txt(profileText,x + 18,y + 47,profileFont,hexA(memoryCategoryColors.profile,.95));
  // 其他图例继续统计本次在图内可见的记忆点。
  const lg = Object.entries(memoryCategoryColors).filter(([category])=>category!=='profile').map(([category, color]) =>
    [NebulaGalaxy.categoryLabels[category], color, visibleNodes.filter(node => node.category === category).length]);
  let lx = x + 36 + measure(profileText,profileFont);
  lg.forEach(([s, col, n]) => {
    ctx.fillStyle = hexA(col, .95); ctx.beginPath(); ctx.arc(lx, y + 44, 3, 0, 6.3); ctx.fill();
    txt(s, lx + 7, y + 47, F(400, 10.5), hexA(C.dim, .9));
    const nameW = measure(s, F(400, 10.5));
    // 数字用对应颜色，紧跟名称，一眼能对上色点
    const numTxt = fmt(n);
    txt(numTxt, lx + 7 + nameW + 5, y + 47, MONO(600, 10.5), hexA(col, .95));
    lx += 7 + nameW + 5 + measure(numTxt, MONO(600, 10.5)) + 14;
  });

  // 裁到面板内，禁止节点/边溢出
  ctx.save();
  rr(x, y + 56, w, h - 76, 10); ctx.clip();

  // ===== 3D：缓慢环绕 + 透视投影（相机在 +z 前方，远处更小更淡）=====
  // 手动旋转：只有拖拽才转，页面静止时不动
  const rotY = .22 + VIEW.yaw, rotX = -.15 + VIEW.pitch;
  const cY = Math.cos(rotY), sY = Math.sin(rotY), cX = Math.cos(rotX), sX = Math.sin(rotX);
  const CAM = 1500 / VIEW.zoom, FOC = 1520;
  for (const n of nodes) {
    const x1 = n.x * cY - n.z * sY, z1 = n.x * sY + n.z * cY;
    const y1 = n.y * cX - z1 * sX, z2 = n.y * sX + z1 * cX;
    const sc = FOC / (CAM + z2) * 1.02;
    n.sx = cx + x1 * sc; n.sy = cy + y1 * sc; n.z2 = z2; n.rel = sc * CAM / FOC;
  }
  const target = VIEW.recallFocus && recallNode(VIEW.recallFocus.id);
  const route = S.recallGraph?.routes.get(VIEW.recallFocus);
  const focusNodes = route || (target ? [target] : []);
  const camera = updateRecallCamera(target, route);
  const originX = cx + camera.x, originY = cy + camera.y;
  for (const node of visibleNodes) {
    node.sx = originX + (node.sx - cx) * camera.scale;
    node.sy = originY + (node.sy - cy) * camera.scale;
  }
  const dA = dz => clamp(1.12 - (dz + 260) / 520 * .72, .32, 1);   // 深度衰减

  ctx.fillStyle = '#000'; ctx.fillRect(x, y+56, w, h-76);
  const dustWidth = Math.min(w, (h-76)*1.65);
  ctx.drawImage(spiralDust, cx-dustWidth/2, cy-dustWidth/3, dustWidth, dustWidth*2/3);
  // 实线只绘制核验过的扩展路径；中心只指向直接命中点或记录中的扩展起点。
  const seeds = S.recallGraph?.seeds ?? [];
  for (const seed of seeds) line(originX, originY, seed.sx, seed.sy, C.amber, 1, target ? .12 : .28);
  for (const [from,to] of S.recallGraph?.edges ?? []) line(from.sx, from.sy, to.sx, to.sy, C.lime, 1.3, target ? .17 : .65);
  const focusSeed = route?.[0] ?? (seeds.includes(target) ? target : null);
  if (focusSeed) line(originX, originY, focusSeed.sx, focusSeed.sy, C.amber, 2, .88);
  route?.slice(1).forEach((node,index) => {
    const parent = route[index];
    line(parent.sx, parent.sy, node.sx, node.sy, C.lime, 2.3, .93);
  });
  if (a?.pathStarted != null && !reducedMotion.matches) {
    const progress = (performance.now() - a.pathStarted) / 1200;
    if (progress < 1) for (const path of S.recallGraph.routes.values()) {
      const along = progress * (path.length - 1);
      const index = Math.floor(along);
      const u = along - index;
      const from = path[index], to = path[index+1];
      ctx.fillStyle = '#ffe5ef';
      ctx.beginPath();
      ctx.arc(lerp(from.sx,to.sx,u),lerp(from.sy,to.sy,u),2.5,0,Math.PI*2);
      ctx.fill();
    }
  }
  // 节点（按深度从远到近绘制，近处更大更亮）
  // 排序先看 hop：休眠点全部先画（当暗底），命中点后画 —— 否则一个近处的休眠点
  // 会盖在种子/1 跳/2 跳上，把本就偏小的彩色光点压成一片灰白（"颜色没出来"）。
  const orderKey = (n) => (n.hop > 2 ? 0 : 4 - n.hop);   // 眠 0 → 2跳 2 → 1跳 3 → 种子 4
  const drawOrder = visibleNodes.slice().sort((p, q) => (orderKey(p) - orderKey(q)) || (q.z2 - p.z2));
  for (const n of drawOrder) {
    const pop = n.seen ? 1 : clamp((performance.now() - (n.born || performance.now())) / 900);
    n.seen = 1;
    const asleep = n.hop > 2;
    const categoryColor = memoryCategoryColors[n.category] ?? C.dim;
    // 结果节点与对应召回片段同色；只出现在路径上的中间点用 GRAPH 色。
    const arm = S.recallGraph.paths.get(n.id) ?? (n.hop === 1 ? 'graph' : 'unknown');
    const col = S.recallGraph.paths.has(n.id) ? '#f3a9c4' : recallPath(arm).color;
    const act = asleep ? 0 : n.act * (a ? clamp((el - .9 - n.hop * .4) / .4) : 1);
    const da = dA(n.z2) * (target && !focusNodes.includes(n) ? .43 : 1);
    const rel = clamp(n.rel, .55, 1.35);
    // 小而亮的光点：光晕只到 2.5~7px，靠高对比而非大面积发亮
    // 自身亮度呼吸：点本体（填充 + 白芯 + 尺寸）随相位明暗，而不是只让外圈动
    // 命中点的呼吸下限从 .18 提到 .45：原来看不清种子/1跳/2跳的点，
    // 一半原因是它们正处在呼吸最暗相、面板再缩放一档就直接消失。
    const tw = !reducedMotion.matches && act > .04 ? (.45 + .55 * Math.pow(.5 + .5 * Math.sin(t * 3.4 + n.ph * 1.9 + n.hop * .9), 1.5)) : 1;
    const baseR = NEB.minRadius + (NEB.maxRadius - NEB.minRadius) * Math.sqrt(n.wn || .3);
    const hi = (VIEW.hover && VIEW.hover.id === n.id) ? 1.6 : (VIEW.pick && VIEW.pick.id === n.id ? 1.4 : 1);
    const coreBase = (baseR * 0.5 + act * 1.2 * (.82 + .34 * tw)) * hi * (.4 + .6 * pop) * rel;
    // 休眠点：原先放 1.55 倍且偏亮，2.8 万点铺满整屏显得又密又白。
    // 收到 0.78 倍（相对常规点略小），配合下方更低的亮度，让「亮的是少数命中、其余是暗底」。
    // 命中点整体放大一档（种子 2.0 / 1 跳 1.75 / 2 跳 1.5）：DSH 面板 iframe 只有
    // ~1030px 宽，1:1 光栅化后 2~3px 的点会被缩到 1.5px 几乎看不见。
    const core = n.business ? Math.max(3.5, coreBase * 1.5) :
      coreBase * (n.hop === 0 ? 2.0 : n.hop === 1 ? 1.75 : n.hop === 2 ? 1.5 : (asleep ? 0.78 : 1));
    if (act > .10) {
      // 点芯及其内侧光晕表示召回路径。
      const boost = asleep ? 1 : (n.hop === 0 ? 1.5 : n.hop === 1 ? 1.35 : 1.2);
      const rad = (2.5 + act * 4.5 * (.6 + .5 * tw)) * 0.82 * rel * (asleep ? 1 : 1.15);
      const g2 = ctx.createRadialGradient(n.sx, n.sy, 0, n.sx, n.sy, rad);
      g2.addColorStop(0, hexA(col, clamp(.55 * boost, 0, 1) * act * da * (.35 + .65 * tw)));
      g2.addColorStop(.45, hexA(col, clamp(.22 * boost, 0, 1) * act * da * (.35 + .65 * tw)));
      g2.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(n.sx, n.sy, rad, 0, 6.3); ctx.fill();
    }
    ctx.save();
    ctx.globalAlpha = (.5 + .5 * pop) * (.55 + .45 * da);
    const brightness = act > .04 ? clamp((.18 + .82 * tw) * (.55 + .45 * act), .15, 1) : .5;
    ctx.fillStyle = hexA(col, .62 + .30 * brightness);
    ctx.beginPath(); ctx.arc(n.sx, n.sy, core, 0, 6.3); ctx.fill();
    if (act > .20) {
      // 白芯只用来点出"亮点"，命中点上收小一档，否则纯白会把臂色洗掉
      const wb = clamp(.08 + .30 * act * (.3 + .7 * tw), .05, .62) * (asleep ? 1 : .5);
      ctx.fillStyle = hexA('#ffffff', wb);
      ctx.beginPath(); ctx.arc(n.sx, n.sy, core * ((asleep ? .30 : .18) + .14 * tw), 0, 6.3); ctx.fill();
    }
    ctx.restore();
    if ((VIEW.hover && VIEW.hover.id === n.id) || (VIEW.pick && VIEW.pick.id === n.id)) {
      ctx.strokeStyle = hexA('#ffffff', .55); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, core + 4.5, 0, 6.3); ctx.stroke();
    }
    if (a) {
      // 外圈与上方图例共用记忆分类色，路径未知的记忆也保留分类色。
      const rr2 = core + 2.4;
      ctx.strokeStyle = hexA(categoryColor, .8 * clamp((el - .9) / .4) * da);
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, rr2, 0, 6.3); ctx.stroke();
    }
    // 轮换点亮：当前那张召回片段对应的本地节点加一圈白环 + 外晕，
    // 呼吸相位与落点辉光一致（breath(t,0)），亮度走 SPOT.level 的淡入淡出。
    if (focusNodes.includes(n)) {
      ctx.strokeStyle = hexA(n === target ? '#eaf6ff' : C.lime, n === target ? .96 : .62);
      ctx.lineWidth = n === target ? 2 : 1.2;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, core + (n === target ? 8 : 5), 0, 6.3); ctx.stroke();
    }
    if (!target && SPOT.nodeId && n.id === SPOT.nodeId && SPOT.level > .02) {
      const ph = breath(t, 0);
      const k = SPOT.level * (.35 + .65 * ph);
      const haloR = core + 5.5 + 2.6 * ph;
      const hg = ctx.createRadialGradient(n.sx, n.sy, 0, n.sx, n.sy, haloR + 9);
      hg.addColorStop(0, hexA('#ffffff', .16 * k));
      hg.addColorStop(.45, hexA(col, .12 * k));
      hg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.beginPath(); ctx.arc(n.sx, n.sy, haloR + 9, 0, 6.3);
      ctx.fillStyle = hg; ctx.fill();
      ctx.strokeStyle = hexA('#ffffff', .30 + .34 * k);
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, haloR, 0, 6.3); ctx.stroke();
    }
  }
  if (target) {
    recallFocusLabel('本次检索',originX-42,originY+10,C.cyan);
    recallFocusLabel(target.text,target.sx+12,target.sy-32,recallPath(VIEW.recallFocus.arm).color);
  }
  ctx.restore(); // 结束裁切
  // 悬停命中：取离鼠标最近的投影点
  if (VIEW.mouse) {
    let best = null, bd = 14;
    for (const n of visibleNodes) {
      const d = Math.hypot((n.sx || 0) - VIEW.mouse.x, (n.sy || 0) - VIEW.mouse.y);
      if (d < bd) { bd = d; best = n; }
    }
    VIEW.hover = best;
  }
  const foot = y + h - 16;
  {
    const lit = visibleNodes.filter(n => n.hop === 0).length;
    const h1 = visibleNodes.filter(n => n.hop === 1).length;
    const h2 = visibleNodes.filter(n => n.hop === 2).length;
    // footer 遮罩：避免连线/粒子从文字上穿过
    const mg = ctx.createLinearGradient(0, foot - 15, 0, foot + 5);
    mg.addColorStop(0, 'rgba(8,12,20,0)');
    mg.addColorStop(.55, 'rgba(8,12,20,.86)');
    mg.addColorStop(1, 'rgba(8,12,20,.96)');
    ctx.save(); ctx.fillStyle = mg;
    ctx.fillRect(x + 10, foot - 15, w - 20, 20); ctx.restore();

    const unresolved = S.recallGraph?.unresolved ?? 0;
    const summary = a ? `起点 ${lit} · 1 跳 ${h1} · 2 跳 ${h2}` +
      (unresolved ? ' · ' + unresolved + ' 条路径未定位' : '') : '点击「试一次召回」查看命中';
    txt(summary, x + 18, foot, MONO(400, 10.5), hexA(C.dim, .85));
  }
  txt(diffusionFormula, x + w - 18, foot, diffusionFormulaFont, hexA(C.violet, .95), 'right');
}
