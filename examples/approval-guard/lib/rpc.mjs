// X Layer 公共 RPC：只用 Node 自带 fetch，多个地址按顺序容错。
// X Layer public RPC over plain fetch, with endpoint failover.
//
// 为什么不用 ethers/viem：这个示例想让人一眼看完「读链 + 发消息」两件事，
// 不把时间花在依赖树上 / keeps the example readable and dependency-free.
import { decodeAbiString, decodeAbiUint } from './decode.mjs';

export const X_LAYER = {
  chainId: 196,
  name: 'X Layer',
  explorer: 'https://www.oklink.com/xlayer',
  defaultRpcs: ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com', 'https://xlayer.drpc.org'],
  /** 公共 RPC 的 eth_getLogs 一次大约只能查 100 个块，超了会 400。 */
  maxLogRange: 100,
};

export function createRpc({ urls = X_LAYER.defaultRpcs, timeoutMs = 15000 } = {}) {
  let id = 0;
  let preferred = 0;

  const hex = (n) => `0x${n.toString(16)}`;

  async function call(method, params = []) {
    let lastError = null;
    for (let i = 0; i < urls.length; i += 1) {
      const url = urls[(preferred + i) % urls.length];
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
        const payload = await res.json();
        if (payload.error) throw new Error(`${method}: ${payload.error.message ?? JSON.stringify(payload.error)}`);
        preferred = urls.indexOf(url);
        return payload.result;
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`${method}: 没有可用的 X Layer RPC / no reachable X Layer RPC (${lastError?.message ?? 'unknown'})`);
  }

  return {
    call,
    get endpoint() {
      return urls[preferred];
    },
    async chainId() {
      return Number.parseInt(await call('eth_chainId'), 16);
    },
    async blockNumber() {
      return Number.parseInt(await call('eth_blockNumber'), 16);
    },
    async getLogs({ addresses = [], topics = [], fromBlock, toBlock }) {
      const filter = { fromBlock: hex(fromBlock), toBlock: hex(toBlock) };
      if (addresses.length) filter.address = addresses.length === 1 ? addresses[0] : addresses;
      if (topics.length) filter.topics = topics;
      return call('eth_getLogs', [filter]);
    },
    async ethCall(to, data) {
      return call('eth_call', [{ to, data }, 'latest']);
    },
  };
}

/** 代币的 symbol / decimals，带内存缓存；读不到就退回 18 位。 */
export function createTokenMeta({ rpc }) {
  const cache = new Map();
  return async (token) => {
    const key = String(token).toLowerCase();
    if (cache.has(key)) return cache.get(key);
    let symbol = `${key.slice(0, 6)}…`;
    let decimals = 18;
    try {
      const raw = await rpc.ethCall(key, '0x95d89b41'); // symbol()
      const decoded = raw && raw !== '0x' ? decodeAbiString(raw) : null;
      if (decoded) symbol = decoded;
    } catch { /* 没实现 symbol() 的代币 */ }
    try {
      const raw = await rpc.ethCall(key, '0x313ce567'); // decimals()
      const value = decodeAbiUint(raw);
      if (Number.isSafeInteger(value) && value >= 0 && value <= 36) decimals = value;
    } catch { /* 用默认 18 */ }
    const meta = { token: key, symbol, decimals };
    cache.set(key, meta);
    return meta;
  };
}
