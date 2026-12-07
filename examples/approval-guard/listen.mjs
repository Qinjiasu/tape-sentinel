#!/usr/bin/env node
// 订阅者（收件人）：建身份 → 批准发件人 → 在本机核对签名并解密每一条告警。
// Subscriber: create an identity, allow the sender, then verify and decrypt every notice locally.
//
//   npm run listen                              # 打印自己的地址，然后实时收（SSE）
//   npm run listen -- --allow <发件人身份>       # 先批准发件人（一次即可）
//   npm run listen -- --pull                   # 只拉一次收件箱再退出（CI / 排障用）
//
// 免费层的反垃圾规则：收件人没批准的发件人，节点不会把消息投进来。
import * as sdk from '@taperelay/client';
import { DEFAULT_HOST, ensurePublishedKey, loadOrCreateIdentity, normalizeAddress, nowSec } from './lib/identity.mjs';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : null;
};

const host = process.env.TAPERELAY_HOST || DEFAULT_HOST;
const dataDir = process.env.DATA_DIR || new URL('./.data', import.meta.url).pathname;
const http = (url, options = {}) => fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(15000) });
const client = sdk.createClient({ fetch: http });

const me = loadOrCreateIdentity(`${dataDir}/listener-identity.json`, { host });
console.log(`\n我的地址 / my address:\n  ${me.account}\n`);
console.log('把它填进 guard 的 SUBSCRIBERS，然后让 guard 重启。');
console.log('Put it in SUBSCRIBERS for the guard, then restart the guard.\n');

try {
  await ensurePublishedKey(me, { http, sdk });
  console.log('🔑 加密公钥已公开在节点上（发件人才能给你加密）/ encryption key published\n');
} catch (error) {
  console.warn(`⚠️  暂时挂不上加密公钥（${error?.code ?? error?.message}）：先看下面能不能收到。`);
  console.warn('    Could not publish the encryption key yet; sending/receiving may fail until it can.\n');
}

const allow = valueOf('--allow');
if (allow) {
  const who = normalizeAddress(allow);
  if (!sdk.isSelfAccount(who)) {
    console.error('--allow 后面要跟 key:0x…@host:port 形式的身份 / expected key:0x…@host:port');
    process.exit(2);
  }
  await sdk.updateSenders(http, me.auth, { allow: [who], now: nowSec() });
  console.log(`✓ 已批准发件人 / allowed ${who}\n`);
}

function print(notice) {
  const when = new Date((notice.createdAt ?? notice.receivedAt ?? nowSec()) * 1000).toLocaleString('zh-CN', { hour12: false });
  const from = notice.notice?.from ?? notice.from ?? '(unknown)';
  console.log(`───── ${when}  from ${from}`);
  console.log(`${notice.text ?? `(${notice.message?.length ?? 0} bytes binary)`}\n`);
}

if (has('--pull')) {
  const inbox = await sdk.pullInbox(client, [host], me.auth, {});
  if (inbox.errors?.length) console.warn('部分节点报错 / some servers refused:', JSON.stringify(inbox.errors));
  console.log(`收件箱里 ${inbox.items.length} 条 / ${inbox.items.length} item(s)`);
  for (const item of inbox.items) {
    const opened = sdk.openSelfNotice(item, me.keyPair, { me: me.account });
    if (!opened.ok) {
      console.warn(`✖ 核对不过 / verification failed: ${opened.reason}`);
      continue;
    }
    print({ ...opened, id: item.id, receivedAt: item.receivedAt });
  }
  process.exit(0);
}

console.log('📡 等待加密告警…（Ctrl+C 退出）/ waiting for encrypted notices…\n');
const stop = sdk.subscribeNotices(http, me.auth, {
  keyPair: me.keyPair,
  now: nowSec,
  onNotice: print,
  onError: (error) => console.warn(`⚠ ${error.message ?? error}（会自动重连 / reconnecting）`),
});
process.on('SIGINT', () => {
  stop();
  process.exit(0);
});
