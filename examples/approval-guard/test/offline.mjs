#!/usr/bin/env node
// 离线自测：不联网、不需要私钥、不需要节点。
// Offline self-test: no network, no keys, no relay.
//
//   npm test
//
// 覆盖三件事：日志能不能解对、账本与分级对不对、信封是不是真的「只有收件人能看」。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@taperelay/client';

import {
  APPROVAL_TOPIC, addressTopic, decodeAbiString, formatUnits, isUnlimited, parseAmount, parseApproval,
} from '../lib/decode.mjs';
import { applyApproval, loadLedger, openAllowances, saveLedger } from '../lib/ledger.mjs';
import { alertText, grade } from '../lib/rules.mjs';
import { clip, MAX_TEXT_BYTES } from '../lib/notice.mjs';

const dir = mkdtempSync(join(tmpdir(), 'approval-guard-'));
const HOST = 'relay1.taperelay.com:443';
const WALLET = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x74b7F16337b8972027F6196A17a631aC6dE26d22';

let passed = 0;
let failed = 0;
async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`✓ ${String(passed).padStart(2, '0')}. ${label}`);
  } catch (error) {
    failed += 1;
    console.error(`✗ ${label}\n   ${error.message}`);
  }
}

const topicOf = (address) => `0x000000000000000000000000${address.slice(2)}`;
const approvalLog = ({ owner = WALLET, spender = SPENDER, amount, block = 100, logIndex = 3, token = TOKEN } = {}) => ({
  address: token,
  topics: [APPROVAL_TOPIC, topicOf(owner), topicOf(spender)],
  data: `0x${BigInt(amount).toString(16).padStart(64, '0')}`,
  blockNumber: `0x${block.toString(16)}`,
  logIndex: `0x${logIndex.toString(16)}`,
  transactionHash: `0x${'ab'.repeat(32)}`,
});

await check('Approval 日志解码：owner / spender / amount / 区块 / 交易', () => {
  const parsed = parseApproval(approvalLog({ amount: 1_500_000n, block: 77889026 }));
  assert.equal(parsed.owner, WALLET);
  assert.equal(parsed.spender, SPENDER);
  assert.equal(parsed.amount, 1_500_000n);
  assert.equal(parsed.block, 77889026);
  assert.equal(parsed.token, TOKEN.toLowerCase());
  assert.equal(parsed.txHash, `0x${'ab'.repeat(32)}`);
});

await check('不是 Approval 的日志返回 null（Transfer 不会被误吞）', () => {
  const transfer = {
    ...approvalLog({ amount: 1n }),
    topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topicOf(WALLET), topicOf(SPENDER)],
  };
  assert.equal(parseApproval(transfer), null);
});

await check('同一个事件签名下的 ERC-721 Approval 被单独认出来（不能当成代币额度）', () => {
  const nft = {
    ...approvalLog({ amount: 0n }),
    topics: [APPROVAL_TOPIC, topicOf(WALLET), topicOf(SPENDER), `0x${'0'.repeat(60)}015df9`],
    data: '0x',
  };
  const parsed = parseApproval(nft);
  assert.equal(parsed.kind, 'erc721');
  assert.equal(parsed.tokenId, '89593');
  assert.equal(parseApproval(approvalLog({ amount: 5n })).kind, 'erc20');
});

await check('无限额度判定：2²⁵⁵ 与 uint256 max 都算无限，10³⁰ 不算', () => {
  assert.equal(isUnlimited(2n ** 255n), true);
  assert.equal(isUnlimited(2n ** 256n - 1n), true);
  assert.equal(isUnlimited(10n ** 30n), false);
});

await check('owner 过滤用的 topic 是 32 字节（eth_getLogs 里不能少补零）', () => {
  const topic = addressTopic(WALLET);
  assert.equal(topic.length, 66);
  assert.equal(topic, topicOf(WALLET));
});

await check('账本：新授权 → 更新 → 撤销归零（不残留）', () => {
  const ledger = loadLedger(join(dir, 'ledger-a.json'), WALLET);
  const first = applyApproval(ledger, { token: TOKEN, symbol: 'USDC', decimals: 6, spender: SPENDER, amount: 500_000_000n, block: 10, txHash: '0x1' });
  assert.equal(first.action, 'opened');
  assert.equal(openAllowances(ledger).length, 1);

  const second = applyApproval(ledger, { token: TOKEN, symbol: 'USDC', decimals: 6, spender: SPENDER, amount: 2n ** 256n - 1n, block: 11, txHash: '0x2' });
  assert.equal(second.action, 'updated');
  assert.equal(openAllowances(ledger).length, 1, '同一个 spender 只占一行');
  assert.equal(openAllowances(ledger)[0].unlimited, true);

  const closed = applyApproval(ledger, { token: TOKEN, symbol: 'USDC', decimals: 6, spender: SPENDER, amount: 0n, block: 12 });
  assert.equal(closed.action, 'closed');
  assert.equal(openAllowances(ledger).length, 0, '撤销后账本里不再有这一行');
});

await check('账本落盘后可读回，无限额度排在前面', () => {
  const file = join(dir, 'ledger-b.json');
  const ledger = loadLedger(file, WALLET);
  applyApproval(ledger, { token: TOKEN, symbol: 'USDC', decimals: 6, spender: SPENDER, amount: 12_000_000n, block: 20 });
  applyApproval(ledger, { token: TOKEN, symbol: 'USDC', decimals: 6, spender: '0x3333333333333333333333333333333333333333', amount: 2n ** 256n - 1n, block: 21 });
  saveLedger(file, ledger);
  assert.equal(existsSync(file), true);

  const reloaded = loadLedger(file, WALLET);
  const rows = openAllowances(reloaded);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].unlimited, true, '无限额度先列出来');
  assert.equal(openAllowances(reloaded, { unlimitedOnly: true }).length, 1);
});

await check('分级：无限额度 critical / 超过阈值 warning / 低于阈值不打扰 / 撤销 info', () => {
  const unlimited = grade({ entry: { amount: (2n ** 256n - 1n).toString(), decimals: 6, symbol: 'USDC' } });
  assert.equal(unlimited.rule, 'unlimited-approval');
  assert.equal(unlimited.severity, 'critical');

  const large = grade({ entry: { amount: '5000000000', decimals: 6, symbol: 'USDC' }, minAmount: 1000 });
  assert.equal(large.rule, 'large-approval');
  assert.equal(large.severity, 'warning');

  assert.equal(grade({ entry: { amount: '10000000', decimals: 6, symbol: 'USDC' }, minAmount: 1000 }), null, '低于阈值安静');

  const revoked = grade({ entry: { amount: '0', decimals: 6, symbol: 'USDC' } });
  assert.equal(revoked.rule, 'approval-revoked');
  assert.equal(revoked.severity, 'info');
});

await check('告警正文：含代币、spender、区块浏览器链接，且 < 2,800 字节', () => {
  const entry = {
    token: TOKEN.toLowerCase(), symbol: 'USDC', decimals: 6, spender: SPENDER,
    amount: (2n ** 256n - 1n).toString(), unlimited: true, block: 77889026, txHash: `0x${'cd'.repeat(32)}`,
  };
  const text = alertText({ ...grade({ entry }), entry, wallet: WALLET, explorer: 'https://www.oklink.com/xlayer' });
  assert.match(text, /USDC/);
  assert.match(text, /0x2222…2222/);
  assert.match(text, /无限/);
  assert.match(text, /oklink\.com\/xlayer\/tx\/0xcdcd/);
  assert.ok(Buffer.byteLength(text) < MAX_TEXT_BYTES);
});

await check('超长正文按字节截断，UTF-8 不被切坏', () => {
  const text = clip('告警'.repeat(2000));
  assert.ok(Buffer.byteLength(text) <= MAX_TEXT_BYTES);
  assert.equal(text.includes('\uFFFD'), false);
  assert.equal(clip('短消息'), '短消息');
});

await check('金额格式化与解析：1,234.5 USDC 往返一致', () => {
  assert.equal(formatUnits(1_234_500_000n, 6), '1,234.5');
  assert.equal(parseAmount('1,234.5', 6), 1_234_500_000n);
  assert.equal(formatUnits(2n ** 256n - 1n, 18, { maxFraction: 2 }), '115,792,089,237,316,195,423,570,985,008,687,907,853,269,984,665,640,564,039,457.58');
});

await check('ABI symbol 解码（string 返回）', () => {
  const real = `0x${(32).toString(16).padStart(64, '0')}${(4).toString(16).padStart(64, '0')}5553444300000000000000000000000000000000000000000000000000000000`;
  assert.equal(decodeAbiString(real), 'USDC');
});

await check('信封：签名有效 / 收件人能解密 / 改一个字节被发现 / 第三个人打不开', async () => {
  const make = () => {
    const { privateKey, account } = sdk.newSelfIdentity({ host: HOST });
    const enc = sdk.generateKeyPair();
    return { account, auth: sdk.selfAuth(privateKey, HOST), keyPair: enc };
  };
  const sender = make();
  const recipient = make();
  const stranger = make();

  const notice = sdk.makeSelfNotice({
    from: sender.account,
    to: recipient.account,
    message: '🚨 无限额度授权 · USDC',
    recipientKey: recipient.keyPair.publicKey,
    ownKey: sender.keyPair.publicKey,
    createdAt: Math.floor(Date.now() / 1000),
  });
  const signed = await sdk.signSelfNotice(sender.auth, notice);

  assert.ok(signed.id, '有消息编号');
  assert.ok(Buffer.byteLength(signed.body) < 4096, '密文 < 4 KiB');

  const item = { id: signed.id, ...JSON.parse(signed.body) };
  assert.equal(sdk.verifySelfNotice(item).ok, true, '签名有效');
  assert.equal(item.notice.to, recipient.account, '地址就是收件人');

  const opened = sdk.openSelfNotice(item, recipient.keyPair, { me: recipient.account });
  assert.equal(opened.ok, true);
  assert.equal(opened.text, '🚨 无限额度授权 · USDC');

  assert.equal(sdk.openSelfNotice(item, stranger.keyPair, { me: stranger.account }).ok, false, '别人打不开');

  const tampered = structuredClone(item);
  tampered.notice.createdAt += 1;
  assert.equal(sdk.verifySelfNotice(tampered).ok, false, '篡改被识别');
});

if (failed) {
  console.error(`\n有 ${failed} 项没过 / ${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`\n全部通过 / all ${passed} checks passed (offline, no network)`);
}

rmSync(dir, { recursive: true, force: true });
