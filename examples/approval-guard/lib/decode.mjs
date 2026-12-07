// ERC-20 Approval 日志解码与金额格式化（只用 Node 自带能力，不依赖 ethers/viem）。
// ERC-20 Approval log decoding and amount formatting — Node built-ins only, no ethers/viem.
//
// 本文件只教一件事：怎么把一条 eth_getLogs 的 Approval 日志变成「谁把哪个代币、多少额度、
// 授权给了谁」。其它事件（Transfer、NFT）不在这个示例的范围里。
// One job: turn one eth_getLogs Approval entry into (owner, spender, amount).

export const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
export const MAX_UINT256 = 2n ** 256n - 1n;
/** 实践中 2^255 以上都当作「无限额度」：uint256 max 和各种超大值都算。 */
export const UNLIMITED_THRESHOLD = 2n ** 255n;

/** 32 字节 topic → 20 字节地址（小写）。 */
export function topicAddress(topic) {
  if (typeof topic !== 'string' || topic.length < 42) return null;
  const tail = topic.slice(-40);
  if (!/^[0-9a-fA-F]{40}$/.test(tail)) return null;
  return `0x${tail.toLowerCase()}`;
}

/** 地址 → 32 字节 topic（eth_getLogs 的 topics[1] 用它按 owner 过滤）。 */
export const addressTopic = (address) => `0x${String(address).toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;

export const isUnlimited = (amount) => typeof amount === 'bigint' && amount >= UNLIMITED_THRESHOLD;

/**
 * 解码一条日志。不是 Approval 时返回 null（调用方直接跳过）。
 * Decode one log; null when it is not an Approval at all.
 *
 * 坑：ERC-20 与 ERC-721 的 Approval **共用同一个事件签名**
 *   ERC-20  Approval(address indexed owner, address indexed spender, uint256 value)          → topics 3 个，值在 data
 *   ERC-721 Approval(address indexed owner, address indexed approved, uint256 indexed tokenId) → topics 4 个，data 为空
 * 所以只按 topic0 判断会把 NFT 授权误当成代币额度。这里用第 4 个 indexed topic 区分。
 * Both standards share one signature; only a 4th indexed topic (tokenId, empty data) tells them apart.
 */
export function parseApproval(log) {
  const topics = Array.isArray(log?.topics) ? log.topics : [];
  if ((topics[0] || '').toLowerCase() !== APPROVAL_TOPIC || topics.length < 3) return null;
  const data = typeof log.data === 'string' ? log.data : '0x';
  const owner = topicAddress(topics[1]);
  const spender = topicAddress(topics[2]);
  if (!owner || !spender) return null;

  const base = {
    owner,
    spender,
    block: Number.parseInt(log.blockNumber, 16),
    txHash: log.transactionHash,
    logIndex: Number.parseInt(log.logIndex, 16),
    token: String(log.address || '').toLowerCase(),
  };

  // ERC-721：第 4 个 indexed 参数是 tokenId，data 为空（不写额度）
  if (topics.length >= 4) {
    return { ...base, kind: 'erc721', tokenId: BigInt(topics[3]).toString(), amount: 1n };
  }
  if (data.length < 66) return null;
  return { ...base, kind: 'erc20', amount: BigInt(data.slice(0, 66)) };
}

/** bigint + decimals → 人读字符串，例如 1234567890n / 1e6 → "1,234.56789"。 */
export function formatUnits(value, decimals = 18, { maxFraction = 6 } = {}) {
  let v = typeof value === 'bigint' ? value : BigInt(value ?? 0);
  const negative = v < 0n;
  if (negative) v = -v;
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const base = 10n ** BigInt(d);
  const whole = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let fraction = d === 0 ? '' : (v % base).toString().padStart(d, '0').slice(0, Math.max(0, maxFraction)).replace(/0+$/, '');
  const text = fraction ? `${whole}.${fraction}` : whole;
  return negative ? `-${text}` : text;
}

/** 人读数量（"1000"、"12.5"）→ 原始 bigint。 */
export function parseAmount(text, decimals = 18) {
  const cleaned = String(text ?? '').replace(/,/g, '').trim();
  if (!/^\d*(\.\d*)?$/.test(cleaned) || cleaned === '' || cleaned === '.') throw new Error('数量要是数字 / amount must be a number');
  const [whole = '0', fraction = ''] = cleaned.split('.');
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const padded = (fraction + '0'.repeat(d)).slice(0, d);
  return BigInt(whole || '0') * 10n ** BigInt(d) + BigInt(padded || '0');
}

export const shortAddress = (address, { head = 6, tail = 4 } = {}) =>
  typeof address === 'string' && address.length > head + tail + 2 ? `${address.slice(0, head)}…${address.slice(-tail)}` : address;

export const shortHash = (hash) => (typeof hash === 'string' && hash.length > 18 ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash);

/** ABI string 返回值（symbol）：offset(32) | length(32) | utf8；兼容老代币的 bytes32。 */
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
        const text = Buffer.from(bytes, 'hex').toString('utf8').replace(/\u0000+$/g, '').trim();
        if (/^[\x20-\x7E\u00A0-\uFFFF]{1,64}$/.test(text)) return text;
      }
    }
  }
  const word = body.slice(0, 64);
  if (/^[0-9a-f]{64}$/i.test(word)) {
    const text = Buffer.from(word, 'hex').toString('utf8').replace(/\u0000+$/g, '').trim();
    if (text && /^[\x20-\x7E]{1,32}$/.test(text)) return text;
  }
  return null;
}

export function decodeAbiUint(hex) {
  if (typeof hex !== 'string' || hex.length < 66) return null;
  const value = Number.parseInt(hex.slice(2, 66), 16);
  return Number.isSafeInteger(value) ? value : null;
}
