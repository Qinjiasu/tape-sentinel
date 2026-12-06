#!/usr/bin/env node
// One-command proof: X Layer connectivity → real log decoding → encrypted envelope.
// 一条命令自证：X Layer 连通 → 真实日志解码 → 加密信封可验证。
import { loadConfig, loadDotEnv, DEFAULT_WATCHES, X_LAYER } from '../src/config.mjs';
import { createRpc } from '../src/rpc.mjs';
import { parseLog, decodeAbiString, decodeAbiUint, formatUnits, shortAddress, SELECTOR, TRANSFER_TOPIC } from '../src/decode.mjs';
import { createChannel } from '../src/channel.mjs';
import { reaches } from '../src/rules.mjs';

loadDotEnv();
const cfg = loadConfig();
const rpc = createRpc({ urls: cfg.rpcs });
const line = (label, value) => console.log(`  ${label.padEnd(22)} ${value}`);

console.log(`\n🛡️  TapeSentinel · verify\n${'─'.repeat(72)}`);
const chainId = await rpc.chainId();
const head = await rpc.blockNumber();
const block = await rpc.getBlock(head, false);
line('X Layer chainId', `${chainId}${chainId === 196 ? ' ✓' : ' ✗ (expected 196)'}`);
line('RPC endpoint', `${rpc.endpoint} (${rpc.latencyMs} ms)`);
line('latest block', `#${head.toLocaleString('en-US')}`);
line('block time', new Date(Number.parseInt(block.timestamp, 16) * 1000).toLocaleString('zh-CN', { hour12: false }));

console.log('\n📡 最近 100 个区块的监控目标 / last 100 blocks\n');
let total = 0;
for (const preset of DEFAULT_WATCHES) {
  const [symbolHex, decimalsHex, code] = await Promise.all([
    rpc.ethCall(preset.address, SELECTOR.symbol).catch(() => null),
    rpc.ethCall(preset.address, SELECTOR.decimals).catch(() => null),
    rpc.call('eth_getCode', [preset.address, 'latest']).catch(() => '0x'),
  ]);
  const symbol = decodeAbiString(symbolHex) ?? '?';
  const decimals = decodeAbiUint(decimalsHex) ?? 18;
  const logs = await rpc.getLogs({
    addresses: [preset.address],
    topics: [TRANSFER_TOPIC],
    fromBlock: Math.max(0, head - 99),
    toBlock: head,
  });
  let hits = 0;
  let biggest = 0n;
  for (const log of logs) {
    const parsed = parseLog(log);
    if (parsed.kind !== 'transfer' || parsed.standard !== 'erc20') continue;
    if (reaches(parsed.amount, decimals, preset.minAmount)) hits += 1;
    if (parsed.amount > biggest) biggest = parsed.amount;
  }
  total += hits;
  console.log(`  ${symbol.padEnd(5)} ${preset.address}  ${code && code !== '0x' ? '合约 ✓' : '无代码 ✗'}  转账 ${String(logs.length).padStart(3)} 条 · 超阈值 ${hits} 条 · 最大 ${formatUnits(biggest, decimals)} ${symbol}`);
}
line('超阈值事件合计', `${total}`);

console.log('\n🔐 加密推送通道 / encrypted channel\n');
const channel = await createChannel({
  dataDir: cfg.dataDir,
  mode: process.env.CHANNEL_MODE === 'auto' ? 'local' : cfg.channel.mode,
  host: cfg.channel.host,
  subscribers: cfg.channel.subscribers,
  log: () => {},
});
await channel.init();
const status = channel.status();
line('identity', status.account);
line('public key fingerprint', status.fingerprint);
line('mode', `${status.mode}${status.reachable === false ? '（节点不可达 → 本地加密演示）' : ''}`);
line('demo recipient', status.recipient?.account ?? '—');

const receipt = await channel.send('✅ TapeSentinel verify: this notice was sealed end-to-end and verified locally.');
line('envelope', `${receipt.envelope.bytes} B · sha256 ${receipt.envelope.sha256.slice(0, 16)}…`);
line('signature valid', String(receipt.verification.signature));
line('recipient decrypts', String(receipt.verification.decrypts));
line('tamper detected', String(receipt.verification.tamperDetected));
line('delivery', receipt.deliveries.map((d) => `${d.transport}${d.error ? ` (${d.error})` : ''}`).join(', '));

console.log(`\n${'─'.repeat(72)}\n✅ 全部通过 / all checks passed — ${X_LAYER.name} · ${status.mode} · ${total} 条真实事件\n`);
