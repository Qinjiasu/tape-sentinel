// TapeSentinel dashboard — no build step, no dependencies.
// 看板前端：原生 ES module，无构建、无依赖。

const $ = (id) => document.getElementById(id);
const state = {
  status: null,
  events: [],
  filter: 'all',
  lastCriticalSeq: 0,
  booted: false,
  testing: false,
};

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('en-US');
const fmtBlock = (n) => (Number.isFinite(n) ? `#${nf.format(n)}` : '#—');
const fmtInt = (n) => nf.format(Number(n) || 0);

const SEV_TEXT = { critical: '高危', warning: '风险', info: '动态' };
const SEV_CLASS = { critical: 'crit', warning: 'warn', info: '' };
const MODE_TEXT = {
  taperelay: { label: 'TapeRelay 在线', cls: 'ok', short: 'TapeRelay 在线' },
  local: { label: '本地加密演示', cls: 'local', short: '本地加密' },
  unavailable: { label: '不可用', cls: 'off', short: '不可用' },
  auto: { label: '检测中', cls: '', short: '检测中' },
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body;
}

let toastTimer = null;
function toast(message, kind = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3800);
}

function timeOf(ts) {
  if (!Number.isFinite(ts)) return ['—', ''];
  const date = new Date(ts * 1000);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return [`${hh}:${mm}:${ss}`, `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`];
}

const short = (value, head = 6, tail = 4) =>
  typeof value === 'string' && value.length > head + tail + 2 ? `${value.slice(0, head)}…${value.slice(-tail)}` : (value ?? '—');

/* ── stats ─────────────────────────────────────────────── */
function renderStats(status) {
  const chain = status.chain ?? {};
  const sentinel = status.sentinel ?? {};
  const channel = status.channel ?? {};

  $('headBlock').textContent = fmtBlock(chain.latestBlock);
  $('statBlock').textContent = fmtBlock(chain.latestBlock);
  const lag = chain.lagBlocks;
  $('statLag').textContent = lag == null ? '同步中…' : lag <= 2 ? `已同步 · ${chain.latencyMs ?? '—'}ms` : `落后 ${lag} 个区块`;
  $('statEvents').textContent = fmtInt(sentinel.totalEvents);
  $('statEventsFoot').textContent = `本次已扫 ${fmtInt(sentinel.scannedBlocks)} 个区块`;
  $('statAlerts').textContent = fmtInt(sentinel.alerts24h);
  $('statCritical').textContent = fmtInt(sentinel.critical24h);
  $('statCriticalFoot').textContent = `${fmtInt(sentinel.alertsPushed)} 条已加密推送`;

  const mode = MODE_TEXT[channel.mode] ?? MODE_TEXT.auto;
  $('statChannel').textContent = mode.short;
  $('statChannel').className = `stat-value channel-value ${channel.mode === 'taperelay' ? '' : channel.mode === 'local' ? 'warn' : 'danger'}`;
  $('statChannelFoot').textContent = channel.account ? short(channel.account, 10, 6) : 'SDK 未加载';

  const pill = $('chainPill');
  pill.classList.toggle('offline', sentinel.lastError != null);
  $('feedFoot').textContent = [
    `轮询 ${sentinel.pollMs ?? '—'}ms`,
    `tick ${sentinel.tickMs != null ? `${sentinel.tickMs}ms` : '—'}`,
    sentinel.lastError ? `⚠ ${sentinel.lastError.slice(0, 70)}` : 'X Layer RPC 正常',
  ].join(' · ');
}

/* ── watches ───────────────────────────────────────────── */
function renderWatches(status) {
  const watches = status.watches ?? [];
  $('watchCount').textContent = String(watches.length);
  const list = $('watchList');
  if (!watches.length) {
    list.innerHTML = '<li class="watch-empty hint" style="margin:0">还没有监控目标，添加一个代币合约或钱包开始。</li>';
    return;
  }
  list.innerHTML = watches.map((w) => {
    const badge = (w.symbol || (w.kind === 'wallet' ? 'WALLET' : 'TOKEN')).slice(0, 5).toUpperCase();
    const min = Number(w.minAmount) > 0 ? `≥ ${fmtInt(w.minAmount)} ${w.symbol ?? ''}`.trim() : '全部事件';
    return `
      <li class="watch-item" data-address="${esc(w.address)}">
        <span class="watch-badge ${w.kind === 'wallet' ? 'wallet' : ''}">${esc(badge)}</span>
        <div class="watch-main">
          <div class="watch-title">${esc(w.label)} <span class="tag">${w.kind === 'wallet' ? '钱包' : '代币'}</span></div>
          <div class="watch-sub">${esc(short(w.address, 8, 6))} · <b>${esc(min)}</b></div>
        </div>
        <button class="icon-btn" title="移除监控" data-remove="${esc(w.address)}" aria-label="移除 ${esc(w.label)}">×</button>
      </li>`;
  }).join('');
}

/* ── feed ──────────────────────────────────────────────── */
function matchesFilter(event) {
  if (state.filter === 'all') return true;
  if (state.filter === 'critical') return event.severity === 'critical';
  if (state.filter === 'transfer') return event.kind === 'transfer' || event.kind === 'native';
  if (state.filter === 'approval') return event.kind === 'approval' || event.kind === 'approval-for-all';
  return true;
}

function eventRow(event) {
  const [time, day] = timeOf(event.ts);
  const sev = SEV_TEXT[event.severity] ?? '';
  const sevClass = SEV_CLASS[event.severity] ?? '';
  const title = `${event.title ?? event.rule}`;
  const parts = [];
  if (event.token?.address) parts.push(esc(event.symbol));
  if (event.from || event.to) parts.push(`${esc(short(event.from, 6, 4))} → ${esc(short(event.to, 6, 4))}`);
  parts.push(`区块 ${fmtInt(event.block)}`);
  parts.push(esc(event.watch?.label ?? ''));
  const tx = event.explorer
    ? `<a class="e-link" href="${esc(event.explorer)}" target="_blank" rel="noreferrer noopener">tx ↗</a>`
    : `<span class="e-link">${event.kind === 'test' ? 'self-test' : '—'}</span>`;
  const push = event.push?.state ?? '';
  const pushText = { relayed: '已推送', sealed: '已封存', 'rate-limited': '限速', failed: '推送失败', skipped: '' }[push] ?? '';
  return `
    <li class="event sev-${esc(event.severity)}">
      <div class="e-time"><b>${esc(time)}</b>${esc(day)}</div>
      <div class="e-main">
        <div class="e-title"><span class="dot"></span><span class="amount">${esc(title)}</span></div>
        <div class="e-meta">${parts.join('<span class="sep">·</span>')}${pushText ? `<span class="sep">·</span>${esc(pushText)}` : ''}</div>
      </div>
      <div class="e-side">
        <span class="e-tag ${sevClass}">${esc(sev)}</span>
        ${tx}
      </div>
    </li>`;
}

function renderFeed() {
  const list = $('feed');
  const visible = state.events.filter(matchesFilter);
  list.innerHTML = visible.map(eventRow).join('');
  $('feedEmpty').hidden = visible.length > 0 || !state.booted;
}

/* ── channel ───────────────────────────────────────────── */
function renderChannel(status) {
  const ch = status.channel ?? {};
  const mode = MODE_TEXT[ch.mode] ?? MODE_TEXT.auto;
  const chip = $('modeChip');
  chip.textContent = mode.label;
  chip.className = `mode-chip ${mode.cls}`;
  $('chanAccount').textContent = ch.account ?? '—';
  $('chanAccount').title = ch.account ?? '';
  $('chanFingerprint').textContent = ch.fingerprint ?? '—';
  $('chanHost').textContent = ch.host ?? '—';
  $('chanRecipient').textContent = ch.recipient?.account ? short(ch.recipient.account, 12, 8) : '—';
  $('chanRecipient').title = ch.recipient?.account ?? '';
  $('chanOutbox').textContent = `${fmtInt(ch.outboxCount)} 封`;
  $('testAlertBtn').disabled = !ch.account || state.testing;
}

function renderReceipt(result) {
  const receipt = result.receipt ?? {};
  const verification = receipt.verification ?? {};
  $('receipt').hidden = false;
  $('receiptId').textContent = receipt.id ? `${String(receipt.id).slice(0, 10)}…` : '—';
  $('receiptMode').textContent = receipt.mode === 'taperelay' ? 'TapeRelay relay' : 'local envelope';
  $('receiptSize').textContent = `${receipt.envelope?.bytes ?? 0} B`;
  $('receiptHash').textContent = receipt.envelope?.sha256 ?? '—';
  $('receiptHash').title = receipt.envelope?.sha256 ?? '';
  $('receiptCipher').textContent = (receipt.envelope?.base64 ?? '').slice(0, 1200);
  $('receiptPlain').textContent = verification.text ?? '（加密信封只对收件人可读）';

  const badges = [
    ['badge ok', '✍️ 签名有效', verification.signature],
    ['badge ok', '🔓 收件人已解密', verification.decrypts],
    ['badge ok', '🛡️ 篡改被识别', verification.tamperDetected],
    [`badge ${result.receipt?.deliveries?.[0]?.transport === 'relay' ? 'ok' : 'bad'}`, result.receipt?.deliveries?.[0]?.transport === 'relay' ? '📡 节点已收下' : '💾 已封存本地', true],
  ];
  $('receiptBadges').innerHTML = badges
    .map(([cls, text, ok]) => `<span class="badge ${ok ? 'ok' : 'bad'}">${text}</span>`)
    .join('');
}

/* ── data refresh ──────────────────────────────────────── */
async function refreshStatus() {
  try {
    const status = await api('/api/status');
    state.status = status;
    renderStats(status);
    renderWatches(status);
    renderChannel(status);
    $('footVersion').textContent = `v${status.version ?? '1.0.0'}`;
  } catch (error) {
    $('feedFoot').textContent = `⚠ ${error.message}`;
  }
}

async function refreshEvents() {
  try {
    const data = await api('/api/events?limit=250');
    state.events = (data.items ?? []).slice().reverse();
    state.booted = true;
    renderFeed();

    const newest = state.events.find((e) => e.severity === 'critical');
    if (newest && newest.seq > state.lastCriticalSeq) {
      if (state.lastCriticalSeq !== 0) {
        toast(`🚨 新高危告警：${newest.title}`);
        document.title = '🚨 新高危告警 · TapeSentinel';
        setTimeout(() => { document.title = 'TapeSentinel · X Layer 实时安全哨兵'; }, 6000);
      }
      state.lastCriticalSeq = newest.seq;
    } else if (newest) {
      state.lastCriticalSeq = Math.max(state.lastCriticalSeq, newest.seq);
    }
  } catch (error) {
    $('feedFoot').textContent = `⚠ ${error.message}`;
  }
}

/* ── actions ───────────────────────────────────────────── */
$('watchForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('watchSubmit');
  button.disabled = true;
  button.textContent = '解析合约…';
  try {
    const payload = {
      address: $('wAddress').value.trim(),
      kind: $('wKind').value,
      minAmount: Number($('wMin').value) || 0,
      label: $('wLabel').value.trim(),
    };
    const result = await api('/api/watch', { method: 'POST', body: JSON.stringify(payload) });
    toast(`✅ 已${result.created ? '添加' : '更新'}：${result.watch.label}`);
    $('wAddress').value = '';
    $('wLabel').value = '';
    await refreshStatus();
    await refreshEvents();
  } catch (error) {
    toast(`添加失败：${error.message}`, 'err');
  } finally {
    button.disabled = false;
    button.textContent = '+ 开始监控';
  }
});

$('watchList').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-remove]');
  if (!button) return;
  const address = button.getAttribute('data-remove');
  try {
    await api(`/api/watch/${address}`, { method: 'DELETE' });
    toast('已移除监控目标');
    await refreshStatus();
    await refreshEvents();
  } catch (error) {
    toast(`移除失败：${error.message}`, 'err');
  }
});

$('filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  state.filter = button.getAttribute('data-filter');
  for (const chip of $('filters').querySelectorAll('.chip')) chip.classList.toggle('active', chip === button);
  renderFeed();
});

$('testAlertBtn').addEventListener('click', async () => {
  if (state.testing) return;
  state.testing = true;
  $('testAlertBtn').disabled = true;
  $('testAlertBtn').textContent = '正在封装加密信封…';
  try {
    const result = await api('/api/test-alert', { method: 'POST', body: JSON.stringify({}) });
    renderReceipt(result);
    await refreshEvents();
    await refreshStatus();
    toast(result.receipt?.deliveries?.[0]?.transport === 'relay' ? '✅ 已通过 TapeRelay 推送' : '✅ 信封已封好并签名');
  } catch (error) {
    toast(`测试告警失败：${error.message}`, 'err');
  } finally {
    state.testing = false;
    $('testAlertBtn').disabled = false;
    $('testAlertBtn').textContent = '🔐 发送一条加密测试告警';
  }
});

$('refreshBtn').addEventListener('click', async () => {
  $('refreshBtn').textContent = '扫描中…';
  try {
    await api('/api/scan', { method: 'POST', body: '{}' });
    await refreshStatus();
    await refreshEvents();
    toast('已扫描最新区块');
  } catch (error) {
    toast(`扫描失败：${error.message}`, 'err');
  } finally {
    $('refreshBtn').textContent = '立即扫描';
  }
});

for (const id of ['chanAccount', 'chanRecipient']) {
  $(id).addEventListener('click', async () => {
    const text = $(id).textContent;
    if (!text || text === '—') return;
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制身份地址');
    } catch {
      toast('复制失败，请手动选择');
    }
  });
  $(id).style.cursor = 'pointer';
}

/* ── boot ──────────────────────────────────────────────── */
renderFeed();
refreshStatus();
refreshEvents();
setInterval(refreshStatus, 4000);
setInterval(refreshEvents, 2500);
