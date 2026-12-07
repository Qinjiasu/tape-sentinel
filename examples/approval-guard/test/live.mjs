#!/usr/bin/env node
// 联网实测：X Layer 主网 + 官方 TapeRelay 节点，一次跑完「读链 → 加密 → 真发 → 收件箱解密」。
// Live test against X Layer mainnet and an official TapeRelay node.
//
//   npm run test:live
//
// 说明：会临时建两个免费层身份（不花 gas、不需要电路），发一条测试消息到 relay1。
// 每次运行都是新身份，跑完即弃，不影响任何人的收件箱。
import assert from 'node:assert/strict';
import * as sdk from '@taperelay/client';

import { X_LAYER, createRpc, createTokenMeta } from '../lib/rpc.mjs';
import { APPROVAL_TOPIC, parseApproval } from '../lib/decode.mjs';

const HOST = process.env.TAPERELAY_HOST || 'relay1.taperelay.com:443';
const WOKB = '0xe538905cf8410324e03A5A23C1c177a474D59b2b';
const now = () => Math.floor(Date.now() / 1000);
const http = (url, options = {}) => fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(15000) });
const client = sdk.createClient({ fetch: http });
const rpc = createRpc();

let passed = 0;
let failed = 0;
async function check(label, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    passed += 1;
    console.log(`✓ ${String(passed).padStart(2, '0')}. ${label}${detail ? ` — ${detail}` : ''} [${Date.now() - started}ms]`);
  } catch (error) {
    failed += 1;
    console.error(`✗ ${label}\n   ${error.message}`);
  }
}

const makeId = () => {
  const { privateKey, account } = sdk.newSelfIdentity({ host: HOST });
  const enc = sdk.generateKeyPair();
  return { account, auth: sdk.selfAuth(privateKey, HOST), keyPair: enc };
};

await check('X Layer 主网 RPC 连通，chainId = 196', async () => {
  const chainId = await rpc.chainId();
  assert.equal(chainId, X_LAYER.chainId);
  return `${rpc.endpoint}`;
});

await check('区块在出块（隔 3 秒两个高度）', async () => {
  const first = await rpc.blockNumber();
  await new Promise((r) => setTimeout(r, 3000));
  const second = await rpc.blockNumber();
  assert.ok(second >= first, '高度不回退');
  assert.ok(second > first, '确实出了新块');
  return `#${first} → #${second}`;
});

await check('eth_call 读到 WOKB 的 symbol / decimals', async () => {
  const meta = await createTokenMeta({ rpc })(WOKB);
  assert.equal(meta.symbol, 'WOKB');
  assert.equal(meta.decimals, 18);
  return `${meta.symbol}/${meta.decimals}`;
});

await check('最近 100 块里的真实 Approval 日志全部能解码（含 ERC-721 那种）', async () => {
  const head = await rpc.blockNumber();
  const logs = await rpc.getLogs({ topics: [APPROVAL_TOPIC], fromBlock: head - 99, toBlock: head });
  const decoded = logs.map(parseApproval).filter(Boolean);
  assert.equal(decoded.length, logs.length, '每条都能解');
  for (const item of decoded) assert.match(item.owner, /^0x[0-9a-f]{40}$/);
  const erc20 = decoded.filter((d) => d.kind === 'erc20').length;
  const erc721 = decoded.filter((d) => d.kind === 'erc721').length;
  return `${logs.length} 条：ERC-20 ${erc20} / ERC-721 ${erc721}`;
});

await check(`官方节点 ${HOST} 上真发一条加密消息，收件箱能解开`, async () => {
  const sender = makeId();
  const recipient = makeId();

  await sdk.publishSelfKey(http, sender.auth, sender.keyPair.publicKey, { now: now() });
  await sdk.publishSelfKey(http, recipient.auth, recipient.keyPair.publicKey, { now: now() });
  await sdk.updateSenders(http, recipient.auth, { allow: [sender.account], now: now() });

  const { key } = await sdk.fetchSelfKey(http, recipient.account);
  const message = `approval-guard live check ${new Date().toISOString()}`;
  const notice = sdk.makeSelfNotice({
    from: sender.account, to: recipient.account, message,
    recipientKey: key, ownKey: sender.keyPair.publicKey, createdAt: now(),
  });
  const signed = await sdk.signSelfNotice(sender.auth, notice);
  const receipt = await sdk.submitSelfNotice(http, sender.auth, signed, { now: now() });
  assert.match(receipt.id, /^[0-9a-f]{64}$/, '节点回了消息编号');

  let opened = null;
  for (let attempt = 0; attempt < 6 && !opened; attempt += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    const inbox = await sdk.pullInbox(client, [HOST], recipient.auth, {});
    const item = inbox.items.find((it) => it.id === receipt.id);
    if (item) opened = sdk.openSelfNotice(item, recipient.keyPair, { me: recipient.account });
  }
  assert.ok(opened?.ok, '收件箱里能拉到并解开');
  assert.equal(opened.text, message, '解出来的正文与发出的一致');
  return `回执 ${receipt.id.slice(0, 16)}… @ ${receipt.server}`;
});

if (failed) {
  console.error(`\n有 ${failed} 项没过 / ${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`\n全部通过 / all ${passed} live checks passed`);
}
