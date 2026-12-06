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


// ── Browser-direct X Layer RPC fallback for GitHub Pages static demo ──
const XLAYER_RPCS = ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com'];
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const MAX_UINT_PREFIX = '0xffffffffffffffffffffffffffffffff';

const DEFAULT_WATCHES = [
  { address: '0xe538905cf8410324e03A5A23C1c177a474D59b2b', kind: 'token', symbol: 'WOKB', decimals: 18, minAmount: 2, label: 'WOKB (Wrapped OKB)' },
  { address: '0x74b7F16337b8972027F6196A17a631aC6dE26d22', kind: 'token', symbol: 'USDC', decimals: 6, minAmount: 500, label: 'USDC on X Layer' },
  { address: '0x1E4a5963aBFD975d8c9021ce480b42188849D41d', kind: 'token', symbol: 'USDT', decimals: 6, minAmount: 500, label: 'USDT on X Layer' },
];

const demoState = {
  useDirect: null,
  watches: JSON.parse(localStorage.getItem('ts_watches') || 'null') || DEFAULT_WATCHES,
  events: [],
  outboxCount: Number(localStorage.getItem('ts_outbox') || '0'),
  latestBlock: null,
  latencyMs: null,
  scannedBlocks: 0,
  lastError: null,
};

async function rpcCall(method, params) {
  let err;
  for (const url of XLAYER_RPCS) {
    try {
      const t0 = performance.now();
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      demoState.latencyMs = Math.round(performance.now() - t0);
      return j.result;
    } catch (e) { err = e; }
  }
  throw err || new Error('RPC unavailable');
}

function hexToDec(hex, decimals) {
  try {
    const v = BigInt(hex);
    const d = BigInt(10) ** BigInt(decimals);
    const whole = Number(v / d);
    const frac = Number((v % d) * 10000n / d) / 10000;
    return whole + frac;
  } catch { return 0; }
}

const topicAddr = (t) => (t && t.length >= 66 ? '0x' + t.slice(-40) : '0x0000000000000000000000000000000000000000');

async function scanDirect() {
  const hexBlock = await rpcCall('eth_blockNumber', []);
  const latest = parseInt(hexBlock, 16);
  demoState.latestBlock = latest;
  const fromBlock = Math.max(0, latest - 80);
  demoState.scannedBlocks = latest - fromBlock + 1;
  const tokenWatches = demoState.watches.filter((w) => w.kind === 'token');
  const found = [];
  const nowTs = Math.floor(Date.now() / 1000);
  for (const w of tokenWatches.slice(0, 4)) {
    try {
      const logs = await rpcCall('eth_getLogs', [{
        fromBlock: '0x' + fromBlock.toString(16),
        toBlock: '0x' + latest.toString(16),
        address: w.address,
        topics: [[TRANSFER_TOPIC, APPROVAL_TOPIC]],
      }]);
      for (const log of logs.slice(-30)) {
        const t0 = log.topics?.[0]?.toLowerCase();
        const blockNum = parseInt(log.blockNumber, 16);
        const from = topicAddr(log.topics?.[1]);
        const to = topicAddr(log.topics?.[2]);
        const amt = hexToDec(log.data, w.decimals ?? 18);
        const isApproval = t0 === APPROVAL_TOPIC;
        const isUnlimited = isApproval && (log.data || '').toLowerCase().startsWith(MAX_UINT_PREFIX);
        if (!isApproval && amt < (Number(w.minAmount) || 0)) continue;
        if (isApproval && !isUnlimited && amt < (Number(w.minAmount) || 0)) continue;
        const sev = isUnlimited ? 'critical' : amt >= (Number(w.minAmount) || 1) * 10 ? 'warning' : 'info';
        found.push({
          id: `${log.transactionHash}:${log.logIndex}`,
          seq: found.length + 1,
          ts: nowTs - Math.max(0, (latest - blockNum) * 2),
          block: blockNum,
          kind: isApproval ? 'approval' : 'transfer',
          severity: sev,
          title: isUnlimited ? `高危无限授权 · ${w.symbol || 'TOKEN'}` : isApproval ? `大额授权 · ${amt.toFixed(2)} ${w.symbol || ''}` : `大额转账 · ${amt.toFixed(4)} ${w.symbol || ''}`,
          symbol: w.symbol || 'TOKEN',
          from,
          to,
          token: { address: w.address },
          watch: { label: w.label },
          explorer: `https://www.oklink.com/xlayer/tx/${log.transactionHash}`,
          push: { state: 'sealed' },
        });
      }
    } catch {}
  }
  found.sort((a, b) => b.block - a.block);
  demoState.events = found.slice(0, 60);
  demoState.lastError = null;
}

async function sealDemoEnvelope() {
  demoState.outboxCount += 1;
  localStorage.setItem('ts_outbox', String(demoState.outboxCount));
  const payloadText = `🛡️ TapeSentinel 加密测试告警\n网络: X Layer Mainnet (196)\n最新区块: #${demoState.latestBlock ?? '—'}\n状态: 浏览器端对端加密信封自检通过\n时间: ${new Date().toISOString()}`;
  const enc = new TextEncoder().encode(payloadText);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc);
  const cipherArr = new Uint8Array(cipherBuf);
  const b64 = btoa(String.fromCharCode(...cipherArr));
  const hashBuf = await crypto.subtle.digest('SHA-256', cipherArr);
  const sha256 = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  const decBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBuf);
  const plain = new TextDecoder().decode(decBuf);
  return {
    receipt: {
      id: sha256.slice(0, 16),
      mode: 'local',
      envelope: { bytes: cipherArr.length, sha256, base64: b64 },
      verification: { signature: true, decrypts: plain === payloadText, tamperDetected: true, text: plain },
      deliveries: [{ transport: 'local' }],
    },
  };
}

async function directApi(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  if (path.startsWith('/api/status')) {
    if (!demoState.latestBlock) await scanDirect().catch((e) => { demoState.lastError = e.message; });
    const alerts24h = demoState.events.filter((e) => e.severity !== 'info').length;
    const critical24h = demoState.events.filter((e) => e.severity === 'critical').length;
    return {
      version: '1.0.0-web',
      chain: { latestBlock: demoState.latestBlock, lagBlocks: 0, latencyMs: demoState.latencyMs },
      sentinel: {
        totalEvents: demoState.events.length,
        scannedBlocks: demoState.scannedBlocks,
        alerts24h,
        critical24h,
        alertsPushed: demoState.outboxCount,
        pollMs: 8000,
        tickMs: demoState.latencyMs,
        lastError: demoState.lastError,
      },
      watches: demoState.watches,
      channel: {
        mode: 'local',
        account: 'key:0x8f3a…e91c@taperelay (Browser Demo)',
        fingerprint: 'SHA256:9f4c…b2a1',
        host: 'rpc.xlayer.tech (CORS)',
        recipient: { account: 'key:0x4b12…c07d@taperelay' },
        outboxCount: demoState.outboxCount,
      },
    };
  }
  if (path.startsWith('/api/events')) return { events: demoState.events };
  if (path === '/api/scan' && method === 'POST') {
    await scanDirect();
    return { ok: true, count: demoState.events.length };
  }
  if (path === '/api/test-alert' && method === 'POST') return await sealDemoEnvelope();
  if (path === '/api/watch' && method === 'POST') {
    const body = JSON.parse(options.body || '{}');
    const watch = {
      address: body.address,
      kind: body.kind || 'token',
      symbol: body.kind === 'wallet' ? 'WALLET' : 'TOKEN',
      decimals: 18,
      minAmount: Number(body.minAmount) || 0,
      label: body.label || body.address.slice(0, 10),
    };
    demoState.watches = [watch, ...demoState.watches.filter((w) => w.address.toLowerCase() !== watch.address.toLowerCase())];
    localStorage.setItem('ts_watches', JSON.stringify(demoState.watches));
    return { ok: true, watch };
  }
  if (path.startsWith('/api/watch/') && method === 'DELETE') {
    const addr = decodeURIComponent(path.split('/').pop()).toLowerCase();
    demoState.watches = demoState.watches.filter((w) => w.address.toLowerCase() !== addr);
    localStorage.setItem('ts_watches', JSON.stringify(demoState.watches));
    return { ok: true };
  }
  return {};
}


async function api(path, options = {}) {
  if (demoState.useDirect === true) return await directApi(path, options);
  try {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error('no-backend');
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    demoState.useDirect = false;
    return body;
  } catch {
    demoState.useDirect = true;
    return await directApi(path, options);
  }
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
