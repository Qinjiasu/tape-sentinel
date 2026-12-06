// Offline test suite: decoding, rules, storage, end-to-end encryption and the HTTP API.
// 离线测试：解码、规则、存储、端到端加密信封与 HTTP API。不依赖外网。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import {
  parseLog, formatUnits, parseAmount, decodeAbiString, decodeAbiUint, isUnlimited,
  TRANSFER_TOPIC, APPROVAL_TOPIC, APPROVAL_FOR_ALL_TOPIC, ZERO_ADDRESS,
} from '../src/decode.mjs';
import { evaluate, composeMessage, amountText } from '../src/rules.mjs';
import { EventStore } from '../src/store.mjs';
import { createChannel, normalizeAddress, clip, MAX_TEXT_BYTES } from '../src/channel.mjs';
import { createServer } from '../server.mjs';

let passed = 0;
const ok = (name, detail = '') => {
  passed += 1;
  console.log(`✓ ${String(passed).padStart(2, '0')}. ${name}${detail ? ` — ${detail}` : ''}`);
};

const tmp = () => mkdtempSync(join(tmpdir(), 'tapesentinel-'));
const topicOf = (address) => `0x${'0'.repeat(24)}${address.slice(2).toLowerCase()}`;

/* ── 1. decoding ───────────────────────────────────────────── */
{
  const log = {
    address: '0x74b7f16337b8972027f6196a17a631ac6de26d22',
    blockNumber: '0x10',
    transactionHash: `0x${'ab'.repeat(32)}`,
    logIndex: '0x2',
    data: `0x${(1234567890123456789n).toString(16).padStart(64, '0')}`,
    topics: [TRANSFER_TOPIC, topicOf('0x1111111111111111111111111111111111111111'), topicOf('0x2222222222222222222222222222222222222222')],
  };
  const parsed = parseLog(log);
  assert.equal(parsed.kind, 'transfer');
  assert.equal(parsed.standard, 'erc20');
  assert.equal(parsed.from, '0x1111111111111111111111111111111111111111');
  assert.equal(parsed.to, '0x2222222222222222222222222222222222222222');
  assert.equal(parsed.amount, 1234567890123456789n);
  ok('ERC-20 Transfer 解码（from / to / amount）', formatUnits(parsed.amount, 18));

  const nft = parseLog({ ...log, topics: [...log.topics, `0x${'0'.repeat(63)}5`] });
  assert.equal(nft.standard, 'erc721');
  assert.equal(nft.tokenId, '5');
  ok('ERC-721 Transfer 解码（tokenId）');

  const approval = parseLog({
    ...log,
    topics: [APPROVAL_TOPIC, topicOf('0x3333333333333333333333333333333333333333'), topicOf('0x4444444444444444444444444444444444444444')],
    data: `0x${'f'.repeat(64)}`,
  });
  assert.equal(approval.kind, 'approval');
  assert.equal(approval.owner, '0x3333333333333333333333333333333333333333');
  assert.ok(isUnlimited(approval.amount));
  ok('Approval 解码 + 无限额度识别');

  const forAll = parseLog({
    ...log,
    topics: [APPROVAL_FOR_ALL_TOPIC, topicOf('0x3333333333333333333333333333333333333333'), topicOf('0x4444444444444444444444444444444444444444')],
    data: `0x${'0'.repeat(63)}1`,
  });
  assert.equal(forAll.kind, 'approval-for-all');
  assert.equal(forAll.approved, true);
  ok('ApprovalForAll（NFT 全权授权）解码');

  assert.equal(formatUnits(1234567890123456789n, 18), '1.234567');
  assert.equal(formatUnits(2n ** 100n, 18).includes(','), true);
  assert.equal(parseAmount('12.5', 6), 12_500_000n);
  ok('定点数格式化 / 解析', formatUnits(2n ** 100n, 18));

  const usdcSymbol = '0x000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000045553444300000000000000000000000000000000000000000000000000000000';
  assert.equal(decodeAbiString(usdcSymbol), 'USDC');
  assert.equal(decodeAbiUint('0x0000000000000000000000000000000000000000000000000000000000000006'), 6);
  ok('代币元数据 ABI 解码（symbol / decimals）');

  assert.equal(normalizeAddress('0xAB' + 'c'.repeat(38) + '@relay1.taperelay.com:4246'), `key:0xab${'c'.repeat(38)}@relay1.taperelay.com:4246`);
  ok('免费层身份地址补全 key: 前缀');
}

/* ── 2. rules ──────────────────────────────────────────────── */
{
  const tokenWatch = { address: '0x74b7f16337b8972027f6196a17a631ac6de26d22', label: 'USDC 大额', kind: 'token', minAmount: 10000 };
  const token = { address: tokenWatch.address, symbol: 'USDC', decimals: 6 };
  const base = { source: 'log', watch: tokenWatch, token, cfg: { minOkb: 500 }, block: 100, ts: 1796566696, tx: `0x${'cd'.repeat(32)}`, logIndex: 1 };

  const small = evaluate({ ...base, parsed: { kind: 'transfer', standard: 'erc20', from: '0x' + '1'.repeat(40), to: '0x' + '2'.repeat(40), amount: 5_000_000n } });
  assert.equal(small, null);
  ok('低于阈值的转账被静默（不打扰）');

  const big = evaluate({ ...base, parsed: { kind: 'transfer', standard: 'erc20', from: '0x' + '1'.repeat(40), to: '0x' + '2'.repeat(40), amount: 50_000_000000n } });
  assert.equal(big.rule, 'whale-transfer');
  assert.equal(big.severity, 'warning');
  ok('达到阈值的转账 → warning 大额转账', amountText(big));

  const huge = evaluate({ ...base, parsed: { kind: 'transfer', standard: 'erc20', from: '0x' + '1'.repeat(40), to: '0x' + '2'.repeat(40), amount: 500_000_000000n } });
  assert.equal(huge.severity, 'critical');
  ok('10× 阈值 → critical');

  const mint = evaluate({ ...base, parsed: { kind: 'transfer', standard: 'erc20', from: ZERO_ADDRESS, to: '0x' + '2'.repeat(40), amount: 50_000_000000n } });
  assert.equal(mint.rule, 'token-mint');
  ok('零地址转出 → 识别为增发（mint）');

  const unlimited = evaluate({ ...base, parsed: { kind: 'approval', owner: '0x' + '3'.repeat(40), spender: '0x' + '4'.repeat(40), amount: 2n ** 256n - 1n } });
  assert.equal(unlimited.rule, 'unlimited-approval');
  assert.equal(unlimited.severity, 'critical');
  ok('无限额度授权 → critical');

  const wallet = { ...tokenWatch, address: '0x' + '9'.repeat(40), kind: 'wallet', label: '冷钱包', minAmount: 0 };
  const inflow = evaluate({ ...base, watch: wallet, parsed: { kind: 'transfer', standard: 'erc20', from: '0x' + '1'.repeat(40), to: wallet.address, amount: 1_000000n } });
  assert.equal(inflow.severity, 'info');
  assert.equal(inflow.direction, 'in');
  ok('钱包监控：任意进出记为 info，方向正确');

  const native = evaluate({ source: 'native', watch: wallet, cfg: { minOkb: 500 }, value: 1200n * 10n ** 18n, txFrom: '0x' + '5'.repeat(40), txTo: wallet.address });
  assert.equal(native.rule, 'native-whale');
  assert.equal(native.severity, 'warning');
  ok('原生 OKB 大额转账 → native-whale', amountText(native));

  const message = composeMessage({ ...big, block: 77798045, ts: 1796566696, tx: `0x${'ab'.repeat(32)}`, watch: tokenWatch, from: '0x' + '1'.repeat(40), to: '0x' + '2'.repeat(40) });
  assert.ok(Buffer.byteLength(message) < 2800);
  assert.match(message, /oklink\.com\/xlayer\/tx\/0x/);
  assert.match(message, /USDC/);
  ok('加密推送文案 < 2,800 字节且含区块浏览器链接', `${Buffer.byteLength(message)} B`);
}

/* ── 3. store ──────────────────────────────────────────────── */
{
  const dir = tmp();
  const store = new EventStore({ dataDir: dir, maxEvents: 5 });
  const { watch } = store.addWatch({ address: '0x' + 'a'.repeat(40), label: 'A', kind: 'token', minAmount: 10, symbol: 'TST', decimals: 6 });
  assert.equal(store.listWatches().length, 1);
  store.addWatch({ ...watch, label: 'A2' });
  assert.equal(store.getWatch(watch.address).label, 'A2');
  ok('监控名单增改查');

  const event = { id: '1-1-whale-transfer-x', severity: 'warning', kind: 'transfer', watch: { address: watch.address, label: 'A' }, at: Date.now() };
  assert.ok(store.addEvent(event));
  assert.equal(store.addEvent(event), null);
  assert.equal(store.stats().totalEvents, 1);
  ok('事件去重（同一日志只记一次）');

  for (let i = 0; i < 8; i += 1) {
    store.addEvent({ id: `e${i}`, severity: 'info', kind: 'transfer', watch: { address: watch.address }, at: Date.now() });
  }
  assert.equal(store.listEvents({ limit: 100 }).length, 5);
  ok('环形缓冲上限生效（maxEvents）');

  const reloaded = new EventStore({ dataDir: dir, maxEvents: 5 });
  assert.equal(reloaded.listWatches().length, 1);
  assert.equal(reloaded.listEvents({ limit: 100 }).length, 5);
  ok('重启后名单与事件从磁盘恢复');

  assert.ok(reloaded.removeWatch(watch.address));
  assert.equal(reloaded.listWatches().length, 0);
  rmSync(dir, { recursive: true, force: true });
  ok('移除监控目标');
}

/* ── 4. encrypted channel ──────────────────────────────────── */
{
  const dir = tmp();
  const channel = await createChannel({ dataDir: dir, mode: 'local', host: 'relay1.taperelay.com:4246', subscribers: [] });
  await channel.init();
  const status = channel.status();
  assert.match(status.account, /^key:0x[0-9a-f]{40}@relay1\.taperelay\.com:4246$/);
  assert.equal(status.mode, 'local');
  ok('免费消息层身份生成（key:0x…@节点）', status.fingerprint);

  const receipt = await channel.send('测试告警 test alert');
  assert.equal(receipt.verification.signature, true);
  assert.equal(receipt.verification.addressedToRecipient, true);
  assert.equal(receipt.verification.decrypts, true);
  assert.equal(receipt.verification.text, '测试告警 test alert');
  assert.equal(receipt.verification.tamperDetected, true);
  assert.ok(receipt.envelope.bytes > 200);
  ok('信封：签名有效 / 收件人解密 / 篡改被识别', `${receipt.envelope.bytes} B sealed`);

  const other = await createChannel({ dataDir: join(dir, 'other'), mode: 'local', host: 'relay1.taperelay.com:4246' });
  const item = { id: receipt.id, ...JSON.parse(Buffer.from(receipt.envelope.base64, 'base64').toString('utf8')) };
  const opened = other.sdk.openSelfNotice(item, other.recipient.keyPair, { me: other.recipient.account });
  assert.equal(opened.ok, false);
  ok('第三个身份打不开别人的信封（端到端加密成立）');

  assert.equal(channel.recent(1)[0].id, receipt.id);
  const long = '链'.repeat(5000);
  assert.ok(Buffer.byteLength(clip(long)) <= MAX_TEXT_BYTES);
  ok('超长文案按 2,800 字节截断，不破坏 UTF-8');
  rmSync(dir, { recursive: true, force: true });
}

/* ── 5. HTTP API (mock RPC, no network) ────────────────────── */
{
  const dir = tmp();
  const cfg = {
    ...loadConfig({}),
    port: 0,
    dataDir: dir,
    pollMs: 3600_000,
    backfillBlocks: 0,
    seedDefaults: false,
    publicDir: new URL('../public/', import.meta.url).pathname,
  };
  const testToken = '0x' + '7'.repeat(40);
  const tokenMeta = {
    '0xe538905cf8410324e03a5a23c1c177a474d59b2b': { symbol: 'WOKB', decimals: 18 },
    '0x74b7f16337b8972027f6196a17a631ac6de26d22': { symbol: 'USDC', decimals: 6 },
    [testToken]: { symbol: 'TEST', decimals: 8 },
  };
  const encodeString = (text) => {
    const hex = Buffer.from(text, 'utf8').toString('hex');
    return `0x${'20'.padStart(64, '0')}${(text.length).toString(16).padStart(64, '0')}${hex.padEnd(64, '0')}`;
  };
  const rpc = {
    endpoint: 'mock://xlayer',
    latencyMs: 7,
    async chainId() { return 196; },
    async blockNumber() { return 77798045; },
    async getBlock(n) { return { number: `0x${n.toString(16)}`, timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, transactions: [] }; },
    async getLogs() { return []; },
    async ethCall(to, data) {
      const meta = tokenMeta[to.toLowerCase()] ?? { symbol: 'TOKEN', decimals: 18 };
      if (data === '0x95d89b41') return encodeString(meta.symbol);
      if (data === '0x313ce567') return `0x${meta.decimals.toString(16).padStart(64, '0')}`;
      if (data === '0x06fdde03') return encodeString(meta.symbol);
      return '0x';
    },
    async call(method) {
      if (method === 'eth_getCode') return '0x60806040';
      if (method === 'eth_blockNumber') return '0x4a3191d';
      return '0x0';
    },
  };

  const app = await createServer({ cfg, rpc, log: () => {} });
  await app.channel.init();
  await app.sentinel.start();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const get = async (path) => {
    const res = await fetch(base + path);
    return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
  };
  const post = async (path, body) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /TapeSentinel/);
  const css = await get('/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.type, /text\/css/);
  ok('首页与静态资源 200');

  const status = (await get('/api/status')).text;
  const st = JSON.parse(status);
  assert.equal(st.chain.chainId, 196);
  assert.equal(st.chain.latestBlock, 77798045);
  assert.equal(st.channel.mode, 'local');
  ok('/api/status 返回实时区块与通道状态');

  const bad = await post('/api/watch', { address: '0x1234' });
  assert.equal(bad.status, 400);
  ok('非法地址被 400 拒绝');

  const added = await post('/api/watch', { address: testToken, label: '测试代币', kind: 'token', minAmount: 5 });
  assert.equal(added.status, 201);
  assert.equal(added.body.watch.symbol, 'TEST');
  assert.equal(added.body.watch.decimals, 8);
  ok('/api/watch 添加并解析代币元数据（symbol / decimals）');

  const list = JSON.parse((await get('/api/watch')).text).items;
  assert.equal(list.length, 1);
  ok('/api/watch 列表');

  const alert = await post('/api/test-alert', {});
  assert.equal(alert.status, 201);
  assert.equal(alert.body.receipt.verification.signature, true);
  assert.equal(alert.body.receipt.verification.decrypts, true);
  ok('/api/test-alert 走完整加密信封');

  const events = JSON.parse((await get('/api/events?limit=10')).text);
  assert.ok(events.items.some((e) => e.kind === 'test'));
  ok('/api/events 能看到测试告警');

  const scan = await post('/api/scan', {});
  assert.equal(scan.status, 200);
  ok('/api/scan 手动触发扫描');

  const del = await fetch(`${base}/api/watch/${testToken}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  ok('DELETE /api/watch/:address 移除目标');

  const missing = await get('/api/nope');
  assert.equal(missing.status, 404);
  ok('未知 API 路由返回 404');

  // UI contract: every id app.js reaches for exists in index.html.
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const ids = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  const missingIds = [...ids].filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missingIds, []);
  ok('前端 DOM 契约：app.js 引用的元素都存在于 index.html', `${ids.size} ids`);

  const cssText = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.equal((cssText.match(/{/g) ?? []).length, (cssText.match(/}/g) ?? []).length);
  ok('CSS 花括号配平');

  await app.close();
  rmSync(dir, { recursive: true, force: true });
  ok('测试服务已关闭，临时数据已清理');
}

console.log(`\n全部通过 / all ${passed} checks passed\n`);
