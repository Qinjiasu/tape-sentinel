// Dependency-free JSON-RPC client for X Layer with endpoint failover.
// 只用 Node 自带 fetch 的 X Layer JSON-RPC 客户端，多节点自动容错。
import { X_LAYER } from './config.mjs';

export class RpcError extends Error {
  constructor(message, { code = 'rpc-error', endpoint = null, method = null, cause = null } = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.endpoint = endpoint;
    this.method = method;
    if (cause) this.cause = cause;
  }
}

export function createRpc({ urls = X_LAYER.defaultRpcs, timeoutMs = 15000 } = {}) {
  let id = 0;
  let preferred = 0;
  const health = new Map();

  async function call(method, params = []) {
    const order = [];
    for (let i = 0; i < urls.length; i += 1) order.push(urls[(preferred + i) % urls.length]);
    let lastError = null;

    for (const url of order) {
      const started = performance.now();
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new RpcError(`HTTP ${res.status} from ${url}`, { code: 'http', endpoint: url, method });
        const payload = await res.json();
        if (payload.error) {
          const message = payload.error.message || JSON.stringify(payload.error);
          throw new RpcError(`${method}: ${message}`, { code: 'node-error', endpoint: url, method });
        }
        preferred = urls.indexOf(url);
        health.set(url, { latencyMs: Math.round(performance.now() - started), okAt: Date.now() });
        return payload.result;
      } catch (error) {
        lastError = error;
        health.set(url, { latencyMs: null, errorAt: Date.now(), error: error.message });
      }
    }
    throw new RpcError(`${method}: no X Layer RPC reachable (${lastError?.message ?? 'unknown error'})`, {
      code: 'unreachable',
      method,
      cause: lastError,
    });
  }

  const hex = (n) => `0x${n.toString(16)}`;

  return {
    call,
    urls,
    health,
    get endpoint() {
      return urls[preferred] ?? null;
    },
    get latencyMs() {
      return health.get(urls[preferred])?.latencyMs ?? null;
    },
    async blockNumber() {
      return Number.parseInt(await call('eth_blockNumber'), 16);
    },
    async chainId() {
      return Number.parseInt(await call('eth_chainId'), 16);
    },
    async getBlock(number, full = false) {
      return call('eth_getBlockByNumber', [hex(number), full]);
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
