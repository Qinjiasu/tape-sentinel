#!/usr/bin/env node
// approval-guard：盯住一个钱包的 ERC-20 授权，把「无限额度 / 大额授权」用 TapeRelay
// 免费消息层加密推给自己，并在本地留下一本随时可查的授权账本。
//
// approval-guard: watch one wallet's ERC-20 approvals, push unlimited/large ones
// as end-to-end encrypted notices over the TapeRelay free layer, and keep a local
// ledger you can query at any time.
//
//   npm run watch              # 常驻盯链（默认 relay 模式）
//   npm run watch -- --once    # 只跑一轮（适合 cron / 演示）
//   npm run watch -- --local   # 不连节点：封真实信封、落本地 outbox，可当场验证
//   npm run report             # 打印当前还开着的授权
//
// 环境变量见 .env.example。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as sdk from '@taperelay/client';

import { APPROVAL_TOPIC, addressTopic, formatUnits, isUnlimited, parseApproval, shortAddress } from './lib/decode.mjs';
import { X_LAYER, createRpc, createTokenMeta } from './lib/rpc.mjs';
import { applyApproval, loadLedger, openAllowances, saveLedger } from './lib/ledger.mjs';
import { alertText, grade, RULE_TEXT } from './lib/rules.mjs';
import { DEFAULT_HOST, ensurePublishedKey, loadOrCreateIdentity, normalizeAddress, nowSec } from './lib/identity.mjs';
import { buildNotice, clip, createKeyCache } from './lib/notice.mjs';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);

const env = process.env;
const dataDir = env.DATA_DIR || new URL('./.data', import.meta.url).pathname;
const wallet = String(env.GUARD_WALLET || '').trim().toLowerCase();
const tokens = String(env.GUARD_TOKENS || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const subscribers = String(env.SUBSCRIBERS || '')
  .split(',').map((s) => normalizeAddress(s)).filter(Boolean);
const host = env.TAPERELAY_HOST || DEFAULT_HOST;
const pollMs = Math.max(2000, Number(env.POLL_MS) || 8000);
const lookback = Math.max(0, Number(env.LOOKBACK_BLOCKS ?? 50));
const minAmount = Number(env.GUARD_MIN_APPROVAL) || 0;
const mode = has('--local') || env.CHANNEL === 'local' ? 'local' : 'relay';
const http = (url, options = {}) => fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(12000) });

const log = (...parts) => console.log(...parts);
const fail = (message) => {
  console.error(`✖ ${message}`);
  process.exit(2);
};

const report = has('--report');
if (!report && !/^0x[0-9a-f]{40}$/.test(wallet)) fail('请设置 GUARD_WALLET（要盯的钱包地址）/ set GUARD_WALLET to the wallet to watch');
if (!report && !tokens.length) fail('请设置 GUARD_TOKENS（逗号分隔的代币合约）/ set GUARD_TOKENS to comma-separated token contracts');

mkdirSync(dataDir, { recursive: true });
const ledgerFile = join(dataDir, 'allowance-ledger.json');
const stateFile = join(dataDir, 'state.json');

if (report) {
  const saved = loadLedger(ledgerFile, wallet || undefined);
  const rows = openAllowances(saved);
  const unlimited = rows.filter((r) => r.unlimited).length;
  log(`📒 未撤销的授权：${rows.length} 条（其中无限额度 ${unlimited} 条）`);
  if (!rows.length) log('   没有。要么还没扫到，要么都已经撤销了。');
  for (const [i, entry] of rows.entries()) {
    const amount = BigInt(entry.amount ?? '0');
    const text = isUnlimited(amount) ? '无限（2²⁵⁶−1）' : formatUnits(amount, entry.decimals);
    log(`   ${i + 1}. ${entry.symbol} → ${shortAddress(entry.spender, { head: 10, tail: 6 })}  ${text}`);
    if (entry.txHash) log(`      ${X_LAYER.explorer}/tx/${entry.txHash}`);
  }
  process.exit(0);
}
const outboxFile = join(dataDir, 'outbox.jsonl');
const me = loadOrCreateIdentity(join(dataDir, 'guard-identity.json'), { host });
const rpc = createRpc();
const tokenMeta = createTokenMeta({ rpc });

const ledger = loadLedger(ledgerFile, wallet);

// ── 本地演示收件人：不连节点时也有一个真实可解密的收件对象 ──────────────────
const demo = mode === 'local' ? loadOrCreateIdentity(join(dataDir, 'demo-subscriber.json'), { host }) : null;
const keyOf = createKeyCache({ http });

function loadState() {
  if (!existsSync(stateFile)) return { lastBlock: 0 };
  try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return { lastBlock: 0 }; }
}
function saveState(state) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(stateFile, `${JSON.stringify(state)}\n`);
}

/** 把一条告警推出去；返回 { transport, id, bytes } 或 { transport: 'failed', error }。 */
async function push(text) {
  if (mode === 'local') {
    const signed = await buildNotice(me, demo.account, text, demo.keyPair.publicKey);
    const item = { id: signed.id, ...JSON.parse(signed.body) };
    const envelope = Buffer.from(signed.body, 'utf8');
    const verification = sdk.verifySelfNotice(item);
    const opened = sdk.openSelfNotice(item, demo.keyPair, { me: demo.account });
    const tampered = structuredClone(item);
    tampered.notice.createdAt += 1;
    appendFileSync(outboxFile, `${JSON.stringify({
      id: signed.id, at: nowSec(), to: demo.account, bytes: envelope.length,
      sha256: createHash('sha256').update(envelope).digest('hex'), body: signed.body,
    })}\n`);
    return {
      transport: 'local',
      id: signed.id,
      bytes: envelope.length,
      verification: { signature: verification.ok, decrypts: opened.ok, tamperDetected: !sdk.verifySelfNotice(tampered).ok },
    };
  }

  const targets = subscribers.length ? subscribers : [];
  if (!targets.length) return { transport: 'skipped', reason: '没有 SUBSCRIBERS / no subscribers configured' };
  const delivered = [];
  for (const to of targets) {
    try {
      const recipientKey = await keyOf(to);
      const signed = await buildNotice(me, to, text, recipientKey);
      const receipt = await sdk.submitSelfNotice(http, me.auth, signed, { now: nowSec() });
      delivered.push({ to, id: receipt.id, server: receipt.server });
    } catch (error) {
      delivered.push({ to, error: error?.code ?? error?.message ?? String(error) });
    }
  }
  const ok = delivered.filter((d) => d.id);
  return ok.length
    ? { transport: 'relay', id: ok[0].id, server: ok[0].server, delivered }
    : { transport: 'failed', error: delivered[0]?.error ?? 'unknown', delivered };
}

function ledgerLine(entry, action) {
  const amount = BigInt(entry.amount ?? '0');
  const text = isUnlimited(amount) ? '无限' : formatUnits(amount, entry.decimals);
  const verb = action === 'closed' ? '撤销' : action === 'updated' ? '更新' : '新增';
  const tail = action === 'closed' ? '额度归零' : `额度 ${text}`;
  return `  ${verb} ${entry.symbol} → ${shortAddress(entry.spender)}  ${tail}${entry.block ? ` · 区块 #${entry.block}` : ''}`;
}

/** 跑一轮：读链 → 更新账本 → 分级 → 推送。返回这一轮的统计。 */
async function tick({ catchUp = true } = {}) {
  const head = await rpc.blockNumber();
  const state = loadState();
  const from = Math.max(1, state.lastBlock ? state.lastBlock + 1 : head - lookback);
  const to = catchUp ? head : Math.min(head, from + X_LAYER.maxLogRange - 1);
  if (from > to) return { head, from, to, scanned: 0, alerts: 0, entries: 0 };

  let scanned = 0;
  let alerts = 0;
  let entries = 0;
  const changes = [];

  for (let start = from; start <= to; start += X_LAYER.maxLogRange) {
    const end = Math.min(to, start + X_LAYER.maxLogRange - 1);
    const logs = await rpc.getLogs({
      addresses: tokens,
      topics: [APPROVAL_TOPIC, addressTopic(wallet)],
      fromBlock: start,
      toBlock: end,
    });
    for (const raw of logs) {
      const parsed = parseApproval(raw);
      if (!parsed || parsed.owner !== wallet) continue;
      scanned += 1;
      // NFT 的 Approval 也是同一个事件签名（第 4 个 topic 是 tokenId），额度账本只管 ERC-20。
      // NFT approvals share the event signature; the allowance ledger only tracks ERC-20.
      if (parsed.kind !== 'erc20') continue;
      const meta = await tokenMeta(parsed.token);
      const { action, entry } = applyApproval(ledger, {
        token: parsed.token, symbol: meta.symbol, decimals: meta.decimals,
        spender: parsed.spender, amount: parsed.amount, block: parsed.block, txHash: parsed.txHash,
      });
      if (!entry) continue;
      entries += 1;
      const verdict = grade({ entry, minAmount });
      changes.push({ action, entry, verdict: verdict && verdict.severity !== 'info' ? verdict : null });
    }
  }

  // 按链上顺序逐条说：先记账，再决定要不要叫醒人。
  for (const { action, entry, verdict } of changes) {
    if (!verdict) {
      log(ledgerLine(entry, action));
      continue;
    }
    const text = clip(alertText({ ...verdict, entry, wallet, explorer: X_LAYER.explorer }));
    const receipt = await push(text);
    const mark = receipt.transport === 'relay' ? `📡 已加密推送 ${receipt.id?.slice(0, 12)}…` : receipt.transport === 'local' ? '🔒 本地信封（签名/解密/防篡改已验证）' : `⚠️ 推送未完成：${receipt.error ?? receipt.reason}`;
    log(`${verdict.severity === 'critical' ? '🚨' : '⚠️'} ${RULE_TEXT[verdict.rule].zh} · ${entry.symbol} ${verdict.amountText}`);
    log(ledgerLine(entry, action));
    log(`  ${mark}`);
    if (receipt.transport === 'local' && receipt.verification) {
      log(`  信封 ${receipt.bytes} B · 签名 ${receipt.verification.signature ? '有效' : '无效'} · 解密 ${receipt.verification.decrypts ? '成功' : '失败'} · 篡改检测 ${receipt.verification.tamperDetected ? '有效' : '失效'}`);
    }
    alerts += receipt.transport === 'relay' || receipt.transport === 'local' ? 1 : 0;
  }

  saveLedger(ledgerFile, ledger);
  saveState({ lastBlock: to, head, at: nowSec() });
  return { head, from, to, scanned, alerts, entries };
}

function printIdentity() {
  log(`🛡️  approval-guard  ·  ${mode === 'local' ? '本地信封模式' : 'TapeRelay 免费消息层'}`);
  log(`   我的地址 / my address：${me.account}`);
  log(`   盯的钱包 / wallet   ：${wallet}`);
  log(`   代币 / tokens       ：${tokens.join(', ')}`);
  log(`   节点 / relay host   ：${host}`);
  log(`   账本 / ledger       ：${ledgerFile}`);
  if (mode === 'relay') {
    log(`   收件人 / subscribers：${subscribers.length ? subscribers.join(', ') : '（未配置，本轮只记账不推送）'}`);
  }
  log('');
}


printIdentity();

if (mode === 'relay') {
  try {
    const published = await ensurePublishedKey(me, { http });
    log(published === 'published' ? '🔑 加密公钥已挂到节点 / encryption key published' : '🔑 加密公钥已在节点上 / encryption key already published');
  } catch (error) {
    log(`⚠️  连不上节点（${error?.code ?? error?.message}）。改用 --local 在本地验证，或换 TAPERELAY_HOST。`);
    process.exitCode = 1;
    if (!has('--once')) process.exit(1);
  }
}

if (has('--once')) {
  const result = await tick({ catchUp: true });
  log(`\n一轮结束：#${result.from} → #${result.to}（链头 #${result.head}）· 授权 ${result.scanned} 条 · 变更 ${result.entries} 条 · 推送 ${result.alerts} 条`);
  process.exit(process.exitCode ?? 0);
}

log(`📡 开始盯链，每 ${Math.round(pollMs / 1000)} 秒一轮（Ctrl+C 退出）`);
for (;;) {
  try {
    const result = await tick({ catchUp: true });
    if (result.scanned) log(`… #${result.from}→#${result.to} · 授权 ${result.scanned} 条 · 推送 ${result.alerts} 条 · 账本 ${openAllowances(ledger).length} 条`);
  } catch (error) {
    log(`⚠️  这一轮失败（${error.message}），${Math.round(pollMs / 1000)} 秒后重试`);
  }
  await new Promise((resolve) => setTimeout(resolve, pollMs));
}
