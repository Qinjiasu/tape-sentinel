// Configuration: one place for every knob, with safe defaults.
// 配置集中在这里，默认值开箱即用。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = '1.0.0';

/** Minimal .env reader so `node server.mjs` works without extra flags. */
export function loadDotEnv(file = join(ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const int = (value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};
const list = (value, fallback = []) =>
  typeof value === 'string' && value.trim()
    ? value.split(',').map((s) => s.trim()).filter(Boolean)
    : fallback;

export const X_LAYER = Object.freeze({
  name: 'X Layer',
  chainId: 196,
  explorer: 'https://www.oklink.com/xlayer',
  txUrl: (hash) => `https://www.oklink.com/xlayer/tx/${hash}`,
  addressUrl: (address) => `https://www.oklink.com/xlayer/address/${address}`,
  defaultRpcs: ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com', 'https://xlayer.drpc.org'],
});

/**
 * Watches the dashboard starts with on a fresh data dir. All three are real
 * X Layer mainnet contracts, verified with eth_call in this build.
 */
export const DEFAULT_WATCHES = Object.freeze([
  {
    address: '0xe538905cf8410324e03A5A23C1c177a474D59b2b',
    label: 'Wrapped OKB · 大额流转',
    kind: 'token',
    minAmount: 2, // 2 WOKB
  },
  {
    address: '0x74b7F16337b8972027F6196A17a631aC6dE26d22',
    label: 'USDC · 大额流转',
    kind: 'token',
    minAmount: 10000,
  },
  {
    address: '0x1E4a5963aBFD975d8c9021ce480b42188849D41d',
    label: 'USDT · 大额流转',
    kind: 'token',
    minAmount: 10000,
  },
]);

export function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR || join(ROOT, '.data');
  return {
    version: VERSION,
    port: int(env.PORT, 8787, { min: 0, max: 65535 }),
    host: env.HOST || '127.0.0.1',
    rpcs: list(env.XLAYER_RPC, [...X_LAYER.defaultRpcs]),
    pollMs: int(env.POLL_MS, 4000, { min: 500, max: 600000 }),
    // Public X Layer RPC rejects eth_getLogs ranges wider than 100 blocks.
    maxRange: int(env.MAX_RANGE, 100, { min: 1, max: 10000 }),
    backfillBlocks: int(env.BACKFILL_BLOCKS, 300, { min: 0, max: 50000 }),
    maxBlocksPerTick: int(env.MAX_BLOCKS_PER_TICK, 200, { min: 1, max: 5000 }),
    maxEvents: int(env.MAX_EVENTS, 500, { min: 50, max: 20000 }),
    minOkb: Number(env.MIN_OKB ?? 500),
    dataDir,
    publicDir: join(ROOT, 'public'),
    channel: {
      mode: ['auto', 'taperelay', 'local'].includes(env.CHANNEL_MODE) ? env.CHANNEL_MODE : 'auto',
      host: env.TAPERELAY_HOST || 'relay1.taperelay.com:4246',
      subscribers: list(env.SUBSCRIBERS),
    },
    alertsPerMin: int(env.ALERTS_PER_MIN, 30, { min: 1, max: 600 }),
    seedDefaults: env.SEED_DEFAULTS !== '0',
    nativeScan: env.NATIVE_SCAN !== '0',
  };
}
