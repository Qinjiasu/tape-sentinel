// 本地「授权账本」：把每次 Approval 落成一张 (代币, spender) → 当前额度 的表。
// Local allowance ledger: every Approval updates one row keyed by (token, spender).
//
// 这是本示例与「每条日志推一条消息」的机器人的区别：
// 日志只说明「发生了什么」，账本才能回答「现在谁还能动我的钱」。
// The ledger is the point: logs say what happened, the ledger says what is still open.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isUnlimited } from './decode.mjs';

const empty = (wallet) => ({ version: 1, wallet, updatedAt: null, entries: {} });

export const entryKey = (token, spender) => `${String(token).toLowerCase()}:${String(spender).toLowerCase()}`;

export function loadLedger(file, wallet) {
  if (!existsSync(file)) return empty(wallet);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.version !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null) return empty(wallet);
    return { ...empty(wallet), ...parsed, wallet: wallet ?? parsed.wallet };
  } catch {
    // 账本坏了就当空的，不让它挡住监控 / a corrupt ledger must not stop the watcher
    return empty(wallet);
  }
}

/** 备份式写入：先写临时文件再改名，进程被杀也不会留下半个 JSON。 */
export function saveLedger(file, ledger, { now = Date.now() } = {}) {
  const next = { ...ledger, updatedAt: now };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
  Object.assign(ledger, next);
  return next;
}

/**
 * 应用一条解码后的 Approval。
 * 返回 { action: 'opened' | 'updated' | 'closed', entry }，调用方据此决定要不要提醒。
 * Apply one decoded Approval; `closed` means the allowance was set back to zero.
 */
export function applyApproval(ledger, { token, symbol, decimals, spender, amount, block, txHash, at = Date.now() }) {
  const key = entryKey(token, spender);
  const previous = ledger.entries[key] ?? null;

  if (amount === 0n) {
    if (ledger.entries[key]) delete ledger.entries[key];
    ledger.lastBlock = Math.max(ledger.lastBlock ?? 0, block ?? 0);
    return { action: 'closed', entry: previous ? { ...previous, amount: '0' } : null };
  }

  const entry = {
    token: String(token).toLowerCase(),
    symbol: symbol ?? previous?.symbol ?? `${String(token).slice(0, 6)}…`,
    decimals: Number.isFinite(decimals) ? decimals : previous?.decimals ?? 18,
    spender: String(spender).toLowerCase(),
    amount: amount.toString(),
    unlimited: isUnlimited(amount),
    block: block ?? null,
    txHash: txHash ?? null,
    at,
  };
  ledger.entries[key] = entry;
  ledger.lastBlock = Math.max(ledger.lastBlock ?? 0, block ?? 0);
  return { action: previous ? 'updated' : 'opened', entry, previous };
}

/** 尚未撤销的授权，无限额度排前面，再按最近更新排序。 */
export function openAllowances(ledger, { unlimitedOnly = false } = {}) {
  return Object.values(ledger.entries)
    .filter((entry) => (unlimitedOnly ? entry.unlimited : true))
    .sort((a, b) => Number(b.unlimited) - Number(a.unlimited) || (b.at ?? 0) - (a.at ?? 0));
}
