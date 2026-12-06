#!/usr/bin/env node
// Subscriber CLI: create an identity, allow the sentinel, then print every
// end-to-end encrypted alert it receives — verified and decrypted locally.
//
// 订阅者命令行：建身份、批准哨兵，然后在本机逐条核对签名并解密打印。
//
//   node scripts/listener.mjs                          # 打印地址并开始收
//   node scripts/listener.mjs --allow <哨兵身份>        # 先批准哨兵（一次即可）
import * as sdk from '@taperelay/client';
import { loadOrCreateIdentity, normalizeAddress } from '../src/channel.mjs';

const host = process.env.TAPERELAY_HOST || 'relay1.taperelay.com:4246';
const dataDir = process.env.DATA_DIR || new URL('../.data', import.meta.url).pathname;
const now = () => Math.floor(Date.now() / 1000);

const me = await loadOrCreateIdentity(sdk, `${dataDir}/listener-identity.json`, { host, log: console.log });
console.log(`\n我的地址 / my address:\n  ${me.account}\n`);
console.log('把这个地址加到哨兵的 SUBSCRIBERS（或 .env）里，并让哨兵重启。');
console.log('Add it to SUBSCRIBERS in .env so the sentinel knows where to deliver.\n');

const allowIndex = process.argv.indexOf('--allow');
if (allowIndex > 0) {
  const who = normalizeAddress(process.argv[allowIndex + 1]);
  if (!sdk.isSelfAccount(who)) {
    console.error('--allow 后面要跟 key:0x…@host:port 形式的身份');
    process.exit(2);
  }
  await sdk.updateSenders(fetch, me.auth, { allow: [who], now: now() });
  console.log(`✓ 已批准发件人 / allowed ${who}\n`);
}

console.log('📡 等待加密告警…（Ctrl+C 退出）/ listening for encrypted alerts…\n');
const seen = new Set();
const stop = sdk.subscribeNotices(fetch, me.auth, {
  keyPair: me.keyPair,
  now,
  onNotice: (notice) => {
    if (seen.has(notice.id)) return;
    seen.add(notice.id);
    const when = new Date(notice.createdAt * 1000).toLocaleString('zh-CN', { hour12: false });
    console.log(`───── ${when}  from ${notice.from}`);
    console.log(`${notice.text ?? `(${notice.message?.length ?? 0} bytes binary)`}\n`);
  },
  onError: (error) => console.warn(`⚠ ${error.message ?? error}（会自动重连 / reconnecting）`),
});
process.on('SIGINT', () => {
  stop();
  process.exit(0);
});
