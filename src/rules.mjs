// Risk rules: turn a decoded on-chain observation into a graded alert.
// 风险规则：把一条解码后的链上观察变成分级告警。
import {
  isUnlimited, isZeroAddress, formatUnits, compactAmount, shortAddress, formatTimestamp,
} from './decode.mjs';
import { X_LAYER } from './config.mjs';

export const SEVERITY = Object.freeze({ critical: 3, warning: 2, info: 1 });

export const RULE_TEXT = Object.freeze({
  'whale-transfer': { zh: '大额转账', en: 'Large transfer' },
  'token-mint': { zh: '增发（铸币）', en: 'Token mint' },
  'token-burn': { zh: '销毁（燃烧）', en: 'Token burn' },
  'unlimited-approval': { zh: '无限额度授权', en: 'Unlimited approval' },
  'large-approval': { zh: '大额授权', en: 'Large approval' },
  'approval-for-all': { zh: '全权授权（NFT）', en: 'Approval for all' },
  'wallet-activity': { zh: '监控地址活动', en: 'Wallet activity' },
  'native-whale': { zh: 'OKB 大额转账', en: 'Large OKB transfer' },
  'test-alert': { zh: '测试告警', en: 'Test alert' },
});

export const ruleLabel = (rule) => RULE_TEXT[rule]?.zh ?? rule;

/** Compare a raw amount to a human-readable threshold at `decimals`. */
export function reaches(amount, decimals, min) {
  if (!(Number(min) > 0)) return false;
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const scaled = BigInt(Math.round(Number(min) * 1e6)) * 10n ** BigInt(d) / 1_000_000n;
  return amount >= scaled;
}

const directionOf = (watch, from, to) => {
  if (to && to.toLowerCase() === watch.address) return 'in';
  if (from && from.toLowerCase() === watch.address) return 'out';
  return 'flow';
};

/**
 * Evaluate one observation and return a graded decision, or null when the
 * event is below every threshold (noise).
 *
 * observation: { source: 'log'|'native', watch, token, parsed, value, cfg }
 */
export function evaluate(observation) {
  const { source, watch, token, parsed, cfg } = observation;
  if (!watch) return null;
  if (source === 'native') return evaluateNative(observation);

  if (!parsed) return null;
  if (parsed.kind === 'transfer') return evaluateTransfer(observation);
  if (parsed.kind === 'approval') return evaluateApproval(observation);
  if (parsed.kind === 'approval-for-all') {
    if (!parsed.approved) return null;
    const isWallet = watch.kind === 'wallet';
    if (isWallet && parsed.owner !== watch.address) return null;
    return decision(observation, {
      kind: 'approval-for-all',
      severity: isWallet ? 'warning' : 'warning',
      rule: 'approval-for-all',
      symbol: token?.symbol ?? 'NFT',
      decimals: 0,
      amount: 0n,
      note: `operator ${shortAddress(parsed.operator, { head: 8, tail: 6 })}`,
      direction: directionOf(watch, parsed.owner, parsed.operator),
    });
  }
  return null;
}

function decision(observation, extra) {
  const { watch, token } = observation;
  const min = Number(watch.minAmount) || 0;
  return {
    ...extra,
    watch,
    token: extra.token ?? token ?? null,
    limit: min,
  };
}

function evaluateTransfer(observation) {
  const { watch, token, parsed } = observation;
  const decimals = token?.decimals ?? 18;
  const symbol = token?.symbol ?? 'TOKEN';
  const isWallet = watch.kind === 'wallet';

  if (parsed.standard === 'erc721') {
    if (!isWallet) return null;
    return decision(observation, {
      kind: 'transfer',
      severity: 'info',
      rule: 'wallet-activity',
      symbol,
      decimals: 0,
      amount: 1n,
      note: `Token #${parsed.tokenId}`,
      direction: directionOf(watch, parsed.from, parsed.to),
    });
  }

  const amount = parsed.amount ?? 0n;
  if (amount === 0n) return null;
  const min = Number(watch.minAmount) || 0;
  const big = reaches(amount, decimals, min);
  const huge = reaches(amount, decimals, min * 10);

  if (!isWallet) {
    if (!big) return null;
    const mint = isZeroAddress(parsed.from);
    const burn = isZeroAddress(parsed.to);
    return decision(observation, {
      kind: 'transfer',
      severity: huge ? 'critical' : 'warning',
      rule: mint ? 'token-mint' : burn ? 'token-burn' : 'whale-transfer',
      symbol,
      decimals,
      amount,
      direction: 'flow',
    });
  }

  return decision(observation, {
    kind: 'transfer',
    severity: big ? (huge ? 'critical' : 'warning') : 'info',
    rule: big ? 'whale-transfer' : 'wallet-activity',
    symbol,
    decimals,
    amount,
    direction: directionOf(watch, parsed.from, parsed.to),
  });
}

function evaluateApproval(observation) {
  const { watch, token, parsed } = observation;
  const decimals = token?.decimals ?? 18;
  const symbol = token?.symbol ?? 'TOKEN';
  const isWallet = watch.kind === 'wallet';
  const min = Number(watch.minAmount) || 0;

  if (isWallet) {
    const ownerIsMe = parsed.owner === watch.address;
    const spenderIsMe = parsed.spender === watch.address;
    if (!ownerIsMe && !spenderIsMe) return null;
    if (ownerIsMe && isUnlimited(parsed.amount)) {
      return decision(observation, {
        kind: 'approval',
        severity: 'critical',
        rule: 'unlimited-approval',
        symbol,
        decimals,
        amount: parsed.amount,
        direction: 'out',
      });
    }
    return decision(observation, {
      kind: 'approval',
      severity: reaches(parsed.amount, decimals, min) ? 'warning' : 'info',
      rule: reaches(parsed.amount, decimals, min) ? 'large-approval' : 'wallet-activity',
      symbol,
      decimals,
      amount: parsed.amount,
      direction: ownerIsMe ? 'out' : 'in',
    });
  }

  if (isUnlimited(parsed.amount)) {
    return decision(observation, {
      kind: 'approval',
      severity: 'critical',
      rule: 'unlimited-approval',
      symbol,
      decimals,
      amount: parsed.amount,
      direction: 'flow',
    });
  }
  if (reaches(parsed.amount, decimals, min)) {
    return decision(observation, {
      kind: 'approval',
      severity: 'warning',
      rule: 'large-approval',
      symbol,
      decimals,
      amount: parsed.amount,
      direction: 'flow',
    });
  }
  return null;
}

function evaluateNative(observation) {
  const { watch, value, cfg } = observation;
  const amount = value ?? 0n;
  if (amount === 0n) return null;
  const min = Number(watch.minAmount) > 0 ? Number(watch.minAmount) : Number(cfg?.minOkb ?? 500);
  const big = reaches(amount, 18, min);
  return decision(observation, {
    kind: 'native',
    severity: big ? (reaches(amount, 18, min * 10) ? 'critical' : 'warning') : 'info',
    rule: big ? 'native-whale' : 'wallet-activity',
    symbol: 'OKB',
    decimals: 18,
    amount,
    token: null,
    direction: directionOf(watch, observation.txFrom, observation.txTo),
  });
}

/** Human amount for an alert, e.g. "1,234.5 USDC" or "∞ 无限". */
export function amountText(alert) {
  if (alert.rule === 'unlimited-approval' && (alert.kind === 'approval' || alert.kind === 'approval-for-all')) {
    return '∞ 无限额度';
  }
  if (alert.kind === 'approval-for-all') return alert.symbol;
  const text = formatUnits(alert.amount ?? 0n, alert.decimals ?? 18, { maxFraction: (alert.decimals ?? 18) > 8 ? 4 : 2 });
  return `${text} ${alert.symbol}`;
}

export const amountCompact = (alert) => compactAmount(formatUnits(alert.amount ?? 0n, alert.decimals ?? 18));

/** One-line title for the dashboard feed. */
export function alertTitle(alert) {
  return `${ruleLabel(alert.rule)} · ${amountText(alert)}`;
}

/**
 * The encrypted push body. Kept well under TapeRelay's ~2,800-byte plaintext
 * limit; a notice is one sealed envelope of at most 4 KiB.
 */
export function composeMessage(alert) {
  const lines = [];
  const icon = alert.severity === 'critical' ? '🚨' : alert.severity === 'warning' ? '⚠️' : '🔔';
  const level = alert.severity === 'critical' ? '高危告警' : alert.severity === 'warning' ? '风险提示' : '动态播报';
  lines.push(`${icon} TapeSentinel · ${level}`);
  lines.push(`规则：${ruleLabel(alert.rule)} (${alert.rule})`);

  if (alert.kind === 'native') {
    lines.push(`金额：${amountText(alert)}`);
    lines.push(`${alert.direction === 'in' ? '转入' : alert.direction === 'out' ? '转出' : '流转'}：${shortAddress(alert.from, { head: 8, tail: 6 })} → ${shortAddress(alert.to, { head: 8, tail: 6 })}`);
  } else {
    if (alert.token) {
      lines.push(`代币：${alert.symbol} (${shortAddress(alert.token.address, { head: 8, tail: 6 })})`);
    } else {
      lines.push(`代币：${alert.symbol}`);
    }
    if (alert.kind === 'approval' || alert.kind === 'approval-for-all') {
      lines.push(`持有者：${shortAddress(alert.from, { head: 8, tail: 6 })}`);
      lines.push(`授权给：${shortAddress(alert.to, { head: 8, tail: 6 })}`);
      lines.push(`额度：${amountText(alert)}`);
    } else {
      lines.push(`金额：${amountText(alert)}`);
      lines.push(`路径：${shortAddress(alert.from, { head: 8, tail: 6 })} → ${shortAddress(alert.to, { head: 8, tail: 6 })}`);
    }
  }

  if (alert.note) lines.push(`备注：${alert.note}`);
  if (alert.direction && alert.kind !== 'native' && alert.direction !== 'flow') {
    const zh = alert.direction === 'in' ? '转入监控地址' : alert.direction === 'out' ? '转出监控地址' : '目标合约内流转';
    lines.push(`方向：${zh}`);
  }
  lines.push(`区块：${alert.block} · ${formatTimestamp(alert.ts)}`);
  lines.push(`交易：${X_LAYER.txUrl(alert.tx)}`);
  lines.push(`监控：${alert.watch.label}`);
  return lines.join('\n');
}
