// EVM log decoding, amount formatting and token metadata helpers.
// EVM 日志解码、金额格式化与代币元数据。

export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
export const APPROVAL_FOR_ALL_TOPIC = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const MAX_UINT256 = 2n ** 256n - 1n;
/** Everything at or above 2^255 is treated as an unlimited allowance in practice. */
export const UNLIMITED_THRESHOLD = 2n ** 255n;

const TOPIC_SELECTORS = {
  symbol: '0x95d89b41',
  name: '0x06fdde03',
  decimals: '0x313ce567',
};

export const SELECTOR = Object.freeze(TOPIC_SELECTORS);

export const isUnlimited = (amount) => typeof amount === 'bigint' && amount >= UNLIMITED_THRESHOLD;
export const isZeroAddress = (address) => typeof address === 'string' && address.toLowerCase() === ZERO_ADDRESS;

/** 32-byte topic → 20-byte address (lowercase). */
export function topicAddress(topic) {
  if (typeof topic !== 'string' || topic.length < 42) return null;
  const tail = topic.slice(-40);
  if (!/^[0-9a-fA-F]{40}$/.test(tail)) return null;
  return `0x${tail.toLowerCase()}`;
}

/**
 * Decode one eth_getLogs entry.
 * Returns { kind: 'transfer' | 'approval' | 'approval-for-all' | 'unknown', ... }
 */
export function parseLog(log) {
  const topics = Array.isArray(log?.topics) ? log.topics : [];
  const topic0 = (topics[0] || '').toLowerCase();
  const data = typeof log?.data === 'string' && log.data !== '0x' ? log.data : '0x';

  if (topic0 === TRANSFER_TOPIC && topics.length >= 3) {
    const isNft = topics.length === 4;
    const base = {
      kind: 'transfer',
      standard: isNft ? 'erc721' : 'erc20',
      from: topicAddress(topics[1]),
      to: topicAddress(topics[2]),
      data,
    };
    if (isNft) return { ...base, tokenId: BigInt(topics[3]).toString(), amount: 1n };
    if (data.length < 66) return { ...base, amount: 0n, malformed: true };
    return { ...base, amount: BigInt(data.slice(0, 66)) };
  }

  if (topic0 === APPROVAL_TOPIC && topics.length >= 3) {
    const amount = data.length >= 66 ? BigInt(data.slice(0, 66)) : 0n;
    return {
      kind: 'approval',
      owner: topicAddress(topics[1]),
      spender: topicAddress(topics[2]),
      amount,
      data,
    };
  }

  if (topic0 === APPROVAL_FOR_ALL_TOPIC && topics.length >= 3) {
    return {
      kind: 'approval-for-all',
      owner: topicAddress(topics[1]),
      operator: topicAddress(topics[2]),
      approved: data !== '0x' ? BigInt(data.slice(0, 66)) !== 0n : false,
      data,
    };
  }

  return { kind: 'unknown', topic0, data };
}

/** Fixed-point bigint → human string with grouping, e.g. 1234567890n / 1e6 → "1,234.567890". */
export function formatUnits(value, decimals = 18, { maxFraction = 6 } = {}) {
  let v = typeof value === 'bigint' ? value : BigInt(value ?? 0);
  const negative = v < 0n;
  if (negative) v = -v;
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const base = 10n ** BigInt(d);
  const whole = v / base;
  const fractionRaw = v % base;
  let fraction = d === 0 ? '' : fractionRaw.toString().padStart(d, '0');
  if (fraction) {
    fraction = fraction.slice(0, Math.max(0, maxFraction)).replace(/0+$/, '');
  }
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = fraction ? `${wholeText}.${fraction}` : wholeText;
  return negative ? `-${text}` : text;
}

/** "1,234.56" style → compact "1.23M" for cards. */
export function compactAmount(text) {
  const n = Number(String(text).replace(/,/g, ''));
  if (!Number.isFinite(n)) return String(text);
  const abs = Math.abs(n);
  const scaled = (div, suffix) => `${(n / div).toFixed(abs / div >= 100 ? 0 : 2).replace(/\.?0+$/, '')}${suffix}`;
  if (abs >= 1e12) return scaled(1e12, 'T');
  if (abs >= 1e9) return scaled(1e9, 'B');
  if (abs >= 1e6) return scaled(1e6, 'M');
  if (abs >= 1e4) return scaled(1e3, 'K');
  return String(text);
}

/** Human amount ("1000", "12.5") → raw bigint at the given decimals. */
export function parseAmount(text, decimals = 18) {
  const cleaned = String(text ?? '').replace(/,/g, '').trim();
  if (!/^\d*(\.\d*)?$/.test(cleaned) || cleaned === '' || cleaned === '.') throw new Error('amount must be a number');
  const [whole = '0', fraction = ''] = cleaned.split('.');
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const padded = (fraction + '0'.repeat(d)).slice(0, d);
  return BigInt(whole || '0') * 10n ** BigInt(d) + BigInt(padded || '0');
}

export const shortAddress = (address, { head = 6, tail = 4 } = {}) =>
  typeof address === 'string' && address.length > head + tail + 2
    ? `${address.slice(0, head)}…${address.slice(-tail)}`
    : address;

export const shortHash = (hash) => (typeof hash === 'string' && hash.length > 18 ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash);

/** ABI string return: offset(32) | length(32) | utf8 bytes. Also accepts bytes32 symbols (old tokens). */
export function decodeAbiString(hex) {
  if (typeof hex !== 'string' || !hex.startsWith('0x') || hex.length < 66) return null;
  const body = hex.slice(2);
  const offset = Number.parseInt(body.slice(0, 64), 16);
  if (Number.isFinite(offset) && offset >= 32 && body.length >= (offset + 32) * 2) {
    const length = Number.parseInt(body.slice(offset * 2, offset * 2 + 64), 16);
    if (Number.isFinite(length) && length > 0 && length <= 128) {
      const start = (offset + 32) * 2;
      const bytes = body.slice(start, start + length * 2);
      if (bytes.length === length * 2) {
        const buf = Buffer.from(bytes, 'hex');
        const text = buf.toString('utf8').replace(/\u0000+$/g, '').trim();
        if (/^[\x20-\x7E\u00A0-\uFFFF]{1,64}$/.test(text)) return text;
      }
    }
  }
  // bytes32 fallback: 32 bytes of a right-padded symbol
  const word = body.slice(0, 64);
  if (/^[0-9a-f]{64}$/i.test(word)) {
    const buf = Buffer.from(word, 'hex');
    const text = buf.toString('utf8').replace(/\u0000+$/g, '').trim();
    if (text && /^[\x20-\x7E]{1,32}$/.test(text)) return text;
  }
  return null;
}

export function decodeAbiUint(hex) {
  if (typeof hex !== 'string' || hex.length < 66) return null;
  const value = Number.parseInt(hex.slice(2, 66), 16);
  return Number.isSafeInteger(value) ? value : null;
}

export function formatTimestamp(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  return new Date(seconds * 1000).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
