// Live test suite: real X Layer mainnet RPC + real scanning + real encrypted envelope.
// 联网测试：真实 X Layer 主网 RPC、真实扫描、真实加密信封。
// Set SKIP_LIVE=1 to skip when there is no network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, X_LAYER, DEFAULT_WATCHES } from '../src/config.mjs';
import { createRpc } from '../src/rpc.mjs';
import { parseLog, decodeAbiString, decodeAbiUint, formatUnits, TRANSFER_TOPIC, SELECTOR } from '../src/decode.mjs';
import { createServer } from '../server.mjs';

if (process.env.SKIP_LIVE === '1') {
  console.log('⏭  跳过联网测试 / live tests skipped (SKIP_LIVE=1)');
  process.exit(0);
}

let passed = 0;
const ok = (name, detail = '') => {
  passed += 1;
  console.log(`✓ ${String(passed).padStart(2, '0')}. ${name}${detail ? ` — ${detail}` : ''}`);
};
const started = Date.now();

const env = { ...process.env };
const cfg = loadConfig(env);
const rpc = createRpc({ urls: cfg.rpcs, timeoutMs: 20000 });

try {
  const chainId = await rpc.chainId();
  assert.equal(chainId, X_LAYER.chainId);
  ok('X Layer 主网 RPC 连通，chainId = 196', rpc.endpoint);

  const first = await rpc.blockNumber();
  assert.ok(first > 1_000_000);
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const second = await rpc.blockNumber();
  assert.ok(second >= first + 1, `block did not advance: ${first} → ${second}`);
  ok('最新区块高度真实且在出块', `#${first} → #${second}（${second - first} 块 / 5s）`);

  const block = await rpc.getBlock(second, false);
  const ts = Number.parseInt(block.timestamp, 16);
  assert.ok(Math.abs(Date.now() / 1000 - ts) < 3600);
  ok('区块头时间戳正常', new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false }));

  const wokb = DEFAULT_WATCHES[0].address;
  const [symbolHex, decimalsHex] = await Promise.all([
    rpc.ethCall(wokb, SELECTOR.symbol),
    rpc.ethCall(wokb, SELECTOR.decimals),
  ]);
  assert.equal(decodeAbiString(symbolHex), 'WOKB');
  assert.equal(decodeAbiUint(decimalsHex), 18);
  ok('eth_call 读到 WOKB 元数据（symbol / decimals）');

  const logs = await rpc.getLogs({
    addresses: [wokb],
    topics: [TRANSFER_TOPIC],
    fromBlock: Math.max(0, second - 99),
    toBlock: second,
  });
  assert.ok(Array.isArray(logs));
  let decoded = 0;
  let biggest = 0n;
  for (const log of logs) {
    const parsed = parseLog(log);
    if (parsed.kind !== 'transfer' || parsed.standard !== 'erc20') continue;
    assert.match(parsed.from, /^0x[0-9a-f]{40}$/);
    assert.match(parsed.to, /^0x[0-9a-f]{40}$/);
    decoded += 1;
    if (parsed.amount > biggest) biggest = parsed.amount;
  }
  ok('真实 Transfer 日志解码', `${logs.length} 条日志 / ${decoded} 条可解码，最大 ${formatUnits(biggest, 18)} WOKB`);

  // Full server against mainnet.
  const dir = mkdtempSync(join(tmpdir(), 'tapesentinel-live-'));
  const liveCfg = {
    ...cfg,
    port: 0,
    dataDir: dir,
    backfillBlocks: 40,
    channel: { ...cfg.channel, mode: 'local' },
    seedDefaults: true,
  };
  const app = await createServer({ cfg: liveCfg, rpc, log: () => {} });
  await app.channel.init();
  await app.sentinel.start();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const status = await (await fetch(`${base}/api/status`)).json();
    assert.equal(status.chain.chainId, 196);
    assert.ok(status.chain.latestBlock >= second - 200);
    assert.equal(status.watches.length, 3);
    assert.equal(status.watches[0].symbol, 'WOKB');
    ok('/api/status 返回真实区块高度与解析好的监控目标', `#${status.chain.latestBlock}，已扫 ${status.sentinel.scannedBlocks} 块，捕获 ${status.sentinel.totalEvents} 条`);

    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    ok('看板首页 200');

    const receipt = (await (await fetch(`${base}/api/test-alert`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).receipt;
    assert.equal(receipt.verification.signature, true);
    assert.equal(receipt.verification.decrypts, true);
    assert.equal(receipt.verification.tamperDetected, true);
    ok('测试告警：加密 → 签名 → 解密 → 防篡改全部通过', `${receipt.envelope.bytes} B 密文`);

    const events = await (await fetch(`${base}/api/events?limit=50`)).json();
    assert.ok(Array.isArray(events.items));
    const real = events.items.filter((e) => e.kind !== 'test');
    for (const e of real) assert.match(e.explorer ?? '', /oklink\.com\/xlayer\/tx\/0x/);
    if (real.length) {
      ok('捕获到真实链上事件（含区块浏览器链接）', `${real.length} 条，例如 ${real[0].title}`);
    } else {
      ok('事件接口正常（本次回溯窗口内无超阈值事件，链上清淡）', `${events.items.length} 条（含测试告警）`);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n全部通过 / all ${passed} live checks passed in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
} catch (error) {
  console.error('\n✗ 联网测试失败 / live test failed:', error.message);
  console.error('  检查网络或换一个 RPC：XLAYER_RPC=https://xlayerrpc.okx.com npm run test:live\n');
  process.exit(1);
}
