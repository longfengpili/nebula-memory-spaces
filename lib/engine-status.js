(() => {
'use strict';

const fmt = n => n == null ? '—' : n.toLocaleString('en-US');
const summaryTime = value => value ? new Date(value).toLocaleString('zh-CN', {hour12:false}) : '—';
let latestLayers;
const readStatus = path => fetch(path).then(r => r.ok ? r.json() : null).catch(() => null);

function applyState(state) {
  setPluginVersion(state.version);
  if (state.layers) latestLayers = state.layers;
  applyHindsightUI(Boolean(state.hindsightAvailable || state.db), state.mode, state.bank);
}
window.NebulaEngineStatus = { applyState };

document.getElementById('open-engine-diagnostics').addEventListener('click', () => {
  const layers = latestLayers || {};
  const {sessions, conversation, ingest, retrieval, llm} = layers;
  const put = (id, value) => { document.getElementById('diagnostic-' + id).textContent = value; };
  put('sessions', sessions ? `${sessions.count} 个会话文件 · ${sessions.mb} MB · 活跃 ${sessions.active} · 最近 ${summaryTime(sessions.last_ts * 1000)}` : '暂无会话统计');
  put('conversation', conversation ? `用户 ${conversation.users} · 助手 ${conversation.assistants} · ${conversation.turns} 轮 / ${conversation.steps} 步` : '暂无对话统计');
  put('tools', conversation ? `${conversation.tool_calls} 次调用 · 待办 ${conversation.todos} · 子代理 ${conversation.subagents} · 主力 ${conversation.tool_top?.[0]?.join(' ') ?? '—'}` : '暂无工具统计');
  put('extraction', ingest ? `${layers.engines?.hindsight?.ok ? '已接入' : '未接入'} · 文档 ${fmt(ingest.documents)} · 分块 ${fmt(ingest.chunks)} · 去重实体 ${fmt(ingest.entities)} · 累计提及 ${fmt(ingest.unit_entities)}` : '暂无抽取统计');
  put('retrieval', retrieval ? `${fmt(retrieval.traces)} 次召回 · 本地 ${fmt(retrieval.local_traces)} · 兼容计数 ${fmt(retrieval.legacy_traces)} · 推理 ${fmt(llm?.requests)} · 最近耗时 ${retrieval.last_latency == null ? '—' : retrieval.last_latency + ' ms'}` : '暂无召回统计');
  put('activity', conversation?.tail?.length ? conversation.tail.slice(-3).map(item => item.text).join(' · ') : '暂无近期活动');
  document.getElementById('engine-diagnostics').showModal();
});

const $ = id => document.getElementById(id);
function setDot(id, cls) { const el = $(id); if (el) el.className = 'dot ' + cls; }
// Hindsight 指示：由 SSE 帧即时驱动（不等 60s 轮询），也不受其它端点失败影响。
function applyHindsightUI(up, mode, bank) {
  const m = mode || (up ? 'hybrid' : 'local');
  const mb = $('tb-mode');
  if (mb) { mb.textContent = m; mb.className = 'badge ' + (m === 'hybrid' ? 'hybrid' : 'local'); }
  const hb = $('tb-hindsight');
  if (hb) { hb.textContent = up ? 'HINDSIGHT 已叠加' : 'Hindsight: 未接入'; hb.className = 'badge ' + (up ? 'hybrid' : 'off'); }
  if ($('tb-bank')) $('tb-bank').textContent = bank || '';
  if ($('sc-apc')) $('sc-apc').textContent = up ? '已连接' : '未接入';
  setDot('sc-apc-dot', up ? 'green' : 'gray');
}
// 顶栏使用服务端版本号。
function setPluginVersion(v) {
  if (!v) return;
  const el = document.getElementById('tb-ver');
  if (el && el.textContent !== 'v' + v) el.textContent = 'v' + v;
}

async function refreshTopbar() {
  const engine = readStatus('/engine-status').then(state => { if (state) applyState(state); });
  const [ws, wrt, q] = await Promise.all([
    readStatus('/worker-settings'), readStatus('/worker-status'), readStatus('/quota-status'), engine
  ]);
  try {
    // worker 状态（配置缺失显示未知，不能把 null 当开启）
    // 三态：已停用(灰) / 已启用·时段外待机(黄常亮) / 运行中(绿闪)
    // 用户选「手动时段」时，schedulerEnabled=true 只表示已启用；当前是否真在
    // 运行时段要看 on/off。auto 档脱离时段约束，视为随时可能运行。
    if (!ws || ws.available === false) {
      if ($('sc-worker')) $('sc-worker').textContent = '未知';
      setDot('sc-worker-dot', 'gray');
    } else if (ws.schedulerEnabled === false) {
      if ($('sc-worker')) $('sc-worker').textContent = '已停用';
      setDot('sc-worker-dot', 'gray');
    } else {
      const inWindow = (hhmm) => {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
        return m ? (Number(m[1]) * 60 + Number(m[2])) : null;
      };
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const onMin = inWindow(ws.on), offMin = inWindow(ws.off);
      // 四态（2026-11-24）：关(灰常亮)/定时待机(黄闪)/自动待机(绿常亮)/运行(绿闪)
      // auto 档以 /worker-status.active（Hindsight processing>0）为准，
      // 端点不可用时回退为绿闪（旧行为），避免误报空闲。
      // worker 状态灯（2026-11-26 起 7 态）：
      //   关掉·调度器  灰常亮   schedulerEnabled=false
      //   关掉·时段    灰常亮   WORKER_ENABLED=false（调度器开着但把 worker 关了）
      //   定时         黄常亮   manual 时段外等待
      //   auto 运行    绿闪     auto + processing>0
      //   auto 待机    绿常亮   auto + 空闲
      //   manual 运行  粉闪     manual 时段内 + processing>0
      //   manual 待机  粉常亮   manual 时段内 + 空闲
      // 颜色区分模式：绿=auto，粉=manual；闪烁=正在处理，常亮=空闲。
      //
      // 2026-11-26 加的第七态「已关」：worker-window.ps1 会在时段外把
      // run-hindsight.ps1 的 WORKER_ENABLED 改成 false，此时调度器仍开着
      // （schedulerEnabled=true），但 worker 根本不处理任何队列。
      // 旧逻辑只看 mode + processing，于是显示「待机」+绿点 —— 用户以为记忆在写，
      // 实际 retain 全堆在队列里（实测曾积压 15 条、3 小时没落库）。
      // 以服务端读到的实际值为准；读不到（null）时保持原判定，不猜。
      const workerEnabled = wrt ? wrt.workerEnabled : null;
      const liveActive = Boolean(wrt && wrt.available && wrt.active);
      let state;
      if (workerEnabled === false) {
        state = 'off';
      } else if (ws.mode === 'auto') {
        state = liveActive ? 'auto-running' : 'auto-standby';
      } else if (onMin != null && offMin != null) {
        const inWin = onMin <= offMin
          ? (nowMin >= onMin && nowMin < offMin)      // 同一天时段
          : (nowMin >= onMin || nowMin < offMin);     // 跨午夜时段（如 23:00-08:00）
        state = !inWin ? 'scheduled' : (liveActive ? 'manual-running' : 'manual-standby');
      } else {
        state = liveActive ? 'manual-running' : 'manual-standby';
      }
      const LABEL = { off: '已关', scheduled: '定时', 'auto-running': '运行中', 'auto-standby': '待机',
                      'manual-running': '运行中', 'manual-standby': '待机' };
      const DOT = { off: 'dot gray steady', scheduled: 'dot amber', 'auto-running': 'dot green', 'auto-standby': 'dot green steady',
                    'manual-running': 'dot pink', 'manual-standby': 'dot pink steady' };
      if ($('sc-worker')) $('sc-worker').textContent = LABEL[state] || '未知';
      const wd = $('sc-worker-dot');
      if (wd) wd.className = DOT[state] || 'dot gray';
    }

    // 额度状态：把「本地熔断」和「上游拒付」分开说，避免让人以为要充值
    if (q && q.available) {
      const free = q.errorsFreeHour || 0;
      const kind = q.kind || (free >= 3 ? 'quota' : (q.tripped ? 'trip' : null));
      if ($('sc-quota')) $('sc-quota').textContent =
        kind === 'quota' ? ('拒付 ' + free) : (kind === 'trip' ? '本地熔断' : '正常');
      // 额度灯三态：正常绿闪 / 拒付红闪 / 熔断红常亮（red.steady 双类优先于 red 的闪烁）
      const quotaDotCls = kind === 'quota' ? 'red' : kind === 'trip' ? 'red steady' : 'green';
      setDot('sc-quota-dot', quotaDotCls);
      const banner = $('quota-banner');
      if (banner) {
        if (!kind) {
          banner.style.display = 'none';
        } else {
          banner.className = kind === 'quota' ? 'kind-quota' : 'kind-trip';
          banner.textContent = kind === 'quota'
            ? ('⚠ Hindsight 额度/凭证异常：本小时上游拒付 ' + free + ' 次，后台 worker 已自动停止。充值或更换 key 后会自动恢复，无需手动操作。')
            : '⚠ 本地成本熔断：本小时/今日用量超过自设上限，后台 worker 已自动停止。这不是额度或 key 的问题，不需要充值；用量回落到上限内会自动恢复。';
          banner.style.display = 'block';
        }
      }
    } else {
      if ($('sc-quota')) $('sc-quota').textContent = '未知';
      setDot('sc-quota-dot', 'gray');
    }
  } catch {}
}
refreshTopbar();
setInterval(refreshTopbar, 60000);

// ── worker 调度设置面板 ──
let wsSettings = { available:false, schedulerEnabled:null, mode:'manual', on:'23:00', off:'08:00', autoThreshold:20 };
function renderWs() {
  // 只有服务端确认「这套 Hindsight 能被安全操作」才显示入口。
  // 分发包不带 worker-window.ps1 / run-hindsight.ps1|.vbs，所以用户那边整个下拉会隐藏，
  // 而不是留一个点了报错的按钮。注意必须是 === true：字段缺失时不能当成可用。
  const available = wsSettings.available === true;
  const entry = $('ws-entry');
  if (entry) entry.style.display = available ? '' : 'none';
  if (!available) return;
  const enabled = wsSettings.schedulerEnabled !== false;
  const m = wsSettings.mode === 'auto' ? 'auto' : 'manual';
  for (const id of ['ws-disable','ws-save','ws-manual','ws-auto']) { const el=$(id); if(el) el.disabled = !available; }
  if ($('ws-disable')) $('ws-disable').checked = available ? !enabled : false;
  if ($('ws-schedule-body')) $('ws-schedule-body').style.display = enabled ? 'block' : 'none';
  if ($('ws-manual')) $('ws-manual').classList.toggle('active', m === 'manual');
  if ($('ws-auto')) $('ws-auto').classList.toggle('active', m === 'auto');
  if ($('ws-on')) $('ws-on').value = wsSettings.on || '23:00';
  if ($('ws-off')) $('ws-off').value = wsSettings.off || '08:00';
  if ($('ws-thr')) $('ws-thr').value = wsSettings.autoThreshold || 20;
  if ($('ws-warn')) $('ws-warn').style.display = (m === 'auto') ? 'block' : 'none';
  const warn = $('ws-disable-warn');
  if (warn) {
    if (!available) { warn.style.display='block'; warn.textContent='worker 状态未知：请配置 MEMORY_NEBULA_HINDSIGHT_DIR 后重启服务。'; }
    else if (!enabled) { warn.style.display='block'; warn.textContent='已停用后台 worker：不再调度/烧钱；手动召回仍可用。'; }
    else warn.style.display='none';
  }
}
async function loadWs() {
  try { const r = await fetch('/worker-settings'); if (r.ok) { const j = await r.json(); if (j && j.mode) wsSettings = j; } } catch {}
  renderWs();
}
loadWs();
if ($('ws-btn')) $('ws-btn').addEventListener('click', () => $('ws-panel').classList.toggle('open'));

// ── Hindsight 连接设置（地址 + API Key；key 用 DPAPI 加密存本机，重启自动恢复）──
async function loadConn() {
  try {
    const r = await fetch('/connection-settings')
    if (!r.ok) return
    const j = await r.json()
    if ($('cn-url')) $('cn-url').value = j.hindsightUrl || ''
    if ($('cn-key')) $('cn-key').placeholder = j.hasKey ? `已保存 ${j.keyHint}（留空不修改）` : '仅用于检测，测完即清除'
    const hint = $('cn-hint')
    if (hint) {
      // 这把 key 的作用容易被误解成「模型调用的 key」，所以每条状态都带上完整说明。
      // 注意：本函数每次都会覆盖静态文案，改文案请改这里。
      const base = '此 key 只用于访问本机 Hindsight 服务，不参与模型调用、不产生费用；跑模型用的是服务侧的 HINDSIGHT_API_LLM_API_KEY。点「检测」不会保存 key。'
      if (!j.hasKey) hint.textContent = '尚未配置 key。' + base + '需要长期保存请点「保存并测试连接」（加密存本机，仅当前 Windows 用户可解密）。'
      else if (j.source === 'env') hint.textContent = '当前 key 来自环境变量 MEMORY_NEBULA_HINDSIGHT_KEY（优先级最高）。' + base
      else if (j.source === 'vault') hint.textContent = `已加密保存在本机（${j.keyHint}），重启后自动填充。` + base
      else hint.textContent = 'key 仅本次运行有效（DPAPI 不可用），重启后需重新输入。' + base
    }
  } catch {}
}
loadConn();
if ($('cn-save')) $('cn-save').addEventListener('click', async () => {
  const hint = $('cn-hint')
  const keyEl = $('cn-key')
  const keyVal = (keyEl?.value || '').trim()
  const body = { hindsightUrl: ($('cn-url')?.value || '').trim() }
  // 有输入 → 保存新 key；留空且用户点了"清除"才提交空串。默认留空=不修改。
  if (keyVal) body.hindsightKey = keyVal
  try {
    const r = await fetch('/connection-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json()
    if (j.ok) {
      if (hint) {
        const conn = j.connected ? '连接正常' : '连接测试失败（检查地址/key）'
        hint.textContent = j.persisted
          ? `✅ 已加密保存到本机，${conn}。重启后自动填充。`
          : `⚠ ${conn}；保存未持久化：${j.persistError || 'DPAPI 不可用'}`
      }
      if (keyEl) keyEl.value = ''
      loadConn(); refreshTopbar()
    } else if (hint) hint.textContent = '保存失败：' + (j.error || 'unknown')
  } catch (e) { if (hint) hint.textContent = '保存失败：' + e.message }
});
// 清除已保存的 key（显式提交空串 → 服务端删掉 DPAPI 文件并清内存）
if ($('cn-clear')) $('cn-clear').addEventListener('click', async () => {
  if (!window.confirm('确认清除已保存的 Hindsight API Key？清除后需重新输入。')) return
  const hint = $('cn-hint')
  try {
    const r = await fetch('/connection-settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hindsightKey: '' }),
    })
    const j = await r.json()
    if (j.ok) {
      if ($('cn-key')) $('cn-key').value = ''
      if (hint) hint.textContent = '已清除保存的 key。'
      loadConn(); refreshTopbar()
    } else if (hint) hint.textContent = '清除失败：' + (j.error || 'unknown')
  } catch (e) { if (hint) hint.textContent = '清除失败：' + e.message }
});

// ── 「检测 Hindsight」向导：三步探测（端口 / API / LLM）──
// 为什么单独探测 LLM：Hindsight 没配 LLM 时服务照样能起、/health 照样 healthy、
// banks 列表照样能拉，但 retain 会失败 —— 面板全绿却一条记忆也写不进去。
// 这是最难自查的故障态，所以第③步会真的调一次 LLM（dry-run-extract，不落库）。
const _probeSteps = [
  { key: 'port', label: '端口可达' },
  { key: 'api', label: 'API 可用' },
  { key: 'llm', label: 'LLM 可用' },
];

function _probeRow(icon, color, text) {
  return `<div style="color:#9fb6c9;margin:1px 0"><span style="color:${color};font-weight:700">${icon}</span> ${text}</div>`;
}

function renderProbe(out) {
  const box = $('cn-probe-out');
  if (!box) return;
  box.style.display = 'block';
  let html = '';
  for (const s of _probeSteps) {
    const st = (out.steps && out.steps[s.key]) || {};
    if (st.skipped) { html += _probeRow('○', '#64748b', `${s.label}：跳过（${st.detail || '前置步骤未通过'}）`); continue }
    const ok = !!st.ok;
    html += _probeRow(ok ? '✓' : '✗', ok ? '#4ade80' : (s.key === 'llm' && out.steps.port.ok && out.steps.api.ok ? '#fbbf24' : '#fb7185'),
      `${s.label}：${st.detail || (ok ? '正常' : '失败')}`);
  }
  if (out.steps.api && out.steps.api.chosen) {
    html += `<div style="color:#64748b;margin-top:4px">选用的 bank：${out.steps.api.chosen}</div>`;
  }
  if (out.ok) {
    html += _probeRow('●', '#4ade80', '三步全通过，语义增强可用（local ↔ hybrid 自动切换）');
  } else if (out.steps.port.ok && out.steps.api.ok && !out.steps.llm.ok) {
    // 最需要显眼警告的一种：服务在跑，但记忆写不进去
    html += `<div style="color:#fbbf24;margin-top:6px;padding:6px 8px;background:rgba(251,191,36,.10);border-radius:6px;line-height:1.6">
      ⚠ Hindsight 服务是通的，但 <b>LLM 不可用</b>。<br>
      这是 <b>Hindsight 服务侧</b>的配置问题，<b>不是</b>上面那把 key 的问题——那把 key 只管本机访问。
      请在 Hindsight 的启动环境里设置 <code>HINDSIGHT_API_LLM_PROVIDER</code> /
      <code>_MODEL</code> / <code>_API_KEY</code>（都不设时默认 <code>openai</code> / <code>gpt-4o-mini</code>）后重启服务。<br>
      这种状态下记忆<b>写得进去但抽不出事实</b>，本插件已自动回退到<b>本地四臂</b>，所有功能照常可用。</div>`;
  } else {
    html += `<div style="color:#64748b;margin-top:6px">已回退到本地四臂，所有功能照常可用。</div>`;
  }
  if (out._inputCleared) {
    html += `<div style="color:#64748b;margin-top:6px">本次输入的 key 仅用于检测，已从输入框清除，未写入磁盘。如需长期保存请点「保存并测试连接」。</div>`;
  }
  box.innerHTML = html;
}

async function runProbe() {
  const btn = $('cn-probe');
  const box = $('cn-probe-out');
  if (btn) { btn.disabled = true; btn.textContent = '检测中…（约 2 秒）' }
  if (box) { box.style.display = 'block'; box.innerHTML = '<div style="color:#64748b">正在探测：端口 → API → LLM …</div>' }
  try {
    // 检测是只读操作，绝不保存：key 只随本次请求发出，结束后立刻从输入框清除，
    // 不写入磁盘、也不改动已保存的那把。想长期保存请点「保存并测试连接」。
    // 地址不敏感且探测必须用到，仍然即时保存。
    const url = ($('cn-url')?.value || '').trim();
    const keyVal = ($('cn-key')?.value || '').trim();
    const saveBody = {};
    if (url) saveBody.hindsightUrl = url;
    if (Object.keys(saveBody).length) {
      await fetch('/connection-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(saveBody) });
    }
    const probeBody = {};
    if (keyVal) probeBody.hindsightKey = keyVal;
    const r = await fetch('/hindsight-probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(probeBody),
    });
    // 无论探测成败都清空输入框，避免明文停留在页面上
    if ($('cn-key')) $('cn-key').value = '';
    const j = await r.json();
    j._inputCleared = Boolean(keyVal);
    renderProbe(j);
    loadConn(); refreshTopbar();
  } catch (e) {
    if ($('cn-key')) $('cn-key').value = '';
    if (box) box.innerHTML = _probeRow('✗', '#fb7185', '检测失败：' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '检测 Hindsight（三步）' }
  }
}
if ($('cn-probe')) $('cn-probe').addEventListener('click', runProbe);

if ($('ws-manual')) $('ws-manual').addEventListener('click', () => { wsSettings.mode='manual'; renderWs(); });
if ($('ws-auto')) $('ws-auto').addEventListener('click', () => { wsSettings.mode='auto'; renderWs(); });
if ($('ws-disable')) $('ws-disable').addEventListener('change', async () => {
  const disable = $('ws-disable').checked;
  const msg = disable
    ? '确认完全停用后台 worker？\n\n停用后不再调度/消耗额度；手动召回仍可用。'
    : '确认重新启用后台 worker 调度？';
  if (!window.confirm(msg)) { $('ws-disable').checked = !disable; return; }
  wsSettings.schedulerEnabled = !disable;
  try {
    const r = await fetch('/worker-settings', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(wsSettings) });
    const j = await r.json();
    if (j.ok) { wsSettings = j.settings; renderWs(); }
    else { $('ws-disable').checked = !disable; if($('ws-disable-warn')){$('ws-disable-warn').textContent='保存失败：'+(j.error||'unknown');$('ws-disable-warn').style.display='block';} }
  } catch (e) { $('ws-disable').checked = !disable; }
});
if ($('ws-save')) $('ws-save').addEventListener('click', async () => {
  wsSettings.on = ($('ws-on')?.value||'').trim();
  wsSettings.off = ($('ws-off')?.value||'').trim();
  wsSettings.autoThreshold = parseInt(($('ws-thr')?.value||'20'),10) || 20;
  try {
    const r = await fetch('/worker-settings', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(wsSettings) });
    const j = await r.json();
    if (j.ok) { wsSettings = j.settings; renderWs(); if($('ws-hint'))$('ws-hint').textContent='✅ 已保存'; }
    else if($('ws-hint')) $('ws-hint').textContent='保存失败：'+(j.error||'unknown');
  } catch (e) { if($('ws-hint')) $('ws-hint').textContent='保存失败：'+e.message; }
});
})();
