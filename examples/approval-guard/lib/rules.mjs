// 分级规则：一条授权值不值得叫醒你。
// Grading: does this approval deserve a push?
//
// 规则故意只有三条，方便照着加：无限额度（critical）、超过你的阈值（warning）、撤销（不打扰）。
import { formatUnits, isUnlimited, shortAddress } from './decode.mjs';

export const SEVERITY = Object.freeze({ critical: 3, warning: 2, info: 1 });

export const RULE_TEXT = Object.freeze({
  'unlimited-approval': { zh: '无限额度授权', en: 'Unlimited approval' },
  'large-approval': { zh: '大额授权', en: 'Large approval' },
  'approval-revoked': { zh: '授权已撤销', en: 'Approval revoked' },
});

/**
 * @param {{ entry: object, minAmount?: number }} input  entry 来自 ledger.applyApproval
 * @returns {null | { rule: string, severity: 'critical'|'warning'|'info', symbol: string, amountText: string }}
 */
export function grade({ entry, minAmount = 0 }) {
  if (!entry) return null;
  const amount = BigInt(entry.amount ?? '0');
  if (amount === 0n) return { rule: 'approval-revoked', severity: 'info', symbol: entry.symbol, amountText: '0' };
  const amountText = isUnlimited(amount) ? '无限（2²⁵⁶−1）' : formatUnits(amount, entry.decimals);
  if (isUnlimited(amount)) {
    return { rule: 'unlimited-approval', severity: 'critical', symbol: entry.symbol, amountText };
  }
  if (Number(minAmount) > 0) {
    const scaled = BigInt(Math.round(Number(minAmount) * 1e6)) * 10n ** BigInt(entry.decimals) / 1_000_000n;
    if (amount >= scaled) return { rule: 'large-approval', severity: 'warning', symbol: entry.symbol, amountText };
  }
  return null;
}

/** 告警正文（≤ 2,800 字节；免费层一条消息加密后上限 4 KiB）。 */
export function alertText({ rule, severity, entry, wallet, explorer }) {
  const label = RULE_TEXT[rule]?.zh ?? rule;
  const icon = severity === 'critical' ? '🚨' : '⚠️';
  const lines = [
    `${icon} ${label} · ${entry.symbol}`,
    `钱包 ${shortAddress(wallet)} 把 ${entry.symbol} 授权给 ${shortAddress(entry.spender)}`,
    `额度：${isUnlimited(BigInt(entry.amount)) ? '无限（任何人都能拿光）' : formatUnits(BigInt(entry.amount), entry.decimals)}`,
  ];
  if (rule === 'approval-revoked') lines.splice(1, 1, `spender ${shortAddress(entry.spender)} 的 ${entry.symbol} 额度已归零`);
  if (entry.block) lines.push(`区块 #${entry.block}`);
  if (entry.txHash) lines.push(`${explorer}/tx/${entry.txHash}`);
  lines.push('— approval-guard · TapeRelay 免费消息层');
  return lines.join('\n');
}
