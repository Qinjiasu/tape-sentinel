// The sentinel engine: poll X Layer, decode logs and native transfers,
// grade them with the rule set, and push graded alerts through the channel.
// 哨兵引擎：轮询 X Layer、解码日志与原生转账、按规则分级、经加密通道推送。
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  TRANSFER_TOPIC, APPROVAL_TOPIC, APPROVAL_FOR_ALL_TOPIC, SELECTOR,
  parseLog, decodeAbiString, decodeAbiUint, shortAddress,
} from './decode.mjs';
import { evaluate, composeMessage, alertTitle, amountText } from './rules.mjs';
import { X_LAYER } from './config.mjs';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const LOG_TOPICS = [TRANSFER_TOPIC, APPROVAL_TOPIC, APPROVAL_FOR_ALL_TOPIC];

class RateLimiter {
  constructor(perMinute) {
    this.perMinute = perMinute;
    this.stamps = [];
  }
  allow() {
    const cutoff = Date.now() - 60_000;
    this.stamps = this.stamps.filter((t) => t > cutoff);
    if (this.stamps.length >= this.perMinute) return false;
    this.stamps.push(Date.now());
    return true;
  }
}

export class Sentinel extends EventEmitter {
  constructor({ rpc, store, channel, cfg, log = console.log }) {
    super();
    this.rpc = rpc;
    this.store = store;
    this.channel = channel;
    this.cfg = cfg;
    this.log = log;
    this.startedAt = Date.now();
    this.stateFile = join(cfg.dataDir, 'state.json');
    this.tokensFile = join(cfg.dataDir, 'tokens.json');
    mkdirSync(cfg.dataDir, { recursive: true });
    const saved = this.#loadJson(this.stateFile, {});
    this.cursor = Number.isSafeInteger(saved.cursor) ? saved.cursor : null;
    this.nativeCursor = Number.isSafeInteger(saved.nativeCursor) ? saved.nativeCursor : null;
    this.latestBlock = saved.latestBlock ?? null;
    this.lastTickAt = null;
    this.lastError = null;
    this.tickMs = null;
    this.chainId = null;
    this.endpoint = null;
    this.latencyMs = null;
    this.scannedBlocks = 0;
    this.alertsPushed = 0;
    this.alertsSuppressed = 0;
    this.running = false;
    this.timer = null;
    this.busy = false;
    this.blockTimes = new Map();
    this.tokenCache = new Map(Object.entries(this.#loadJson(this.tokensFile, {})));
    this.rate = new RateLimiter(cfg.alertsPerMin);
  }

  #loadJson(file, fallback) {
    if (!existsSync(file)) return fallback;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  #saveState() {
    try {
      writeFileSync(this.stateFile, `${JSON.stringify({
        cursor: this.cursor,
        nativeCursor: this.nativeCursor,
        latestBlock: this.latestBlock,
        updatedAt: Date.now(),
      })}\n`);
    } catch {
      /* best effort */
    }
  }

  #saveTokens() {
    try {
      writeFileSync(this.tokensFile, `${JSON.stringify(Object.fromEntries(this.tokenCache), null, 2)}\n`);
    } catch {
      /* best effort */
    }
  }

  async start() {
    if (this.running) return this.status();
    this.running = true;
    try {
      this.chainId = await this.rpc.chainId();
      this.endpoint = this.rpc.endpoint;
      if (this.chainId !== X_LAYER.chainId) this.log(`⚠️  chainId=${this.chainId}，不是 X Layer 主网 196`);
    } catch (error) {
      this.lastError = error.message;
      this.log(`⚠️  启动时读不到链: ${error.message}`);
    }
    this.log(`🛡️  TapeSentinel 开始监听 / watching X Layer ${this.chainId ?? '?'} — ${this.store.listWatches().length} 个目标`);
    await this.tick();
    this.#schedule();
    return this.status();
  }

  #schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      await this.tick();
      if (this.running) this.#schedule();
    }, this.cfg.pollMs);
    this.timer.unref?.();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** One scan pass. Safe to call by hand (/api/scan) or by the timer. */
  async tick() {
    if (this.busy) return this.status();
    this.busy = true;
    const started = performance.now();
    try {
      const latest = await this.rpc.blockNumber();
      this.latestBlock = latest;
      this.latencyMs = this.rpc.latencyMs;
      this.endpoint = this.rpc.endpoint;
      if (this.cursor == null || this.cursor > latest + 1000) {
        this.cursor = this.cfg.backfillBlocks > 0 ? Math.max(0, latest - this.cfg.backfillBlocks) : latest;
        this.nativeCursor = this.cursor;
      }
      if (this.nativeCursor == null) this.nativeCursor = this.cursor;

      const target = Math.min(latest, this.cursor + this.cfg.maxBlocksPerTick - 1);
      if (this.cursor <= target) {
        const next = await this.scanRange(this.cursor, target);
        // Never move past a range that failed to load: the next tick retries it.
        this.cursor = next;
      }
      await this.scanNative(target);
      this.#saveState();
      this.lastError = null;
      this.lastTickAt = Date.now();
    } catch (error) {
      this.lastError = error.message ?? String(error);
      this.log(`⚠️  扫描失败（会自动重试）: ${this.lastError}`);
    } finally {
      this.tickMs = Math.round(performance.now() - started);
      this.busy = false;
    }
    return this.status();
  }

  /** Decode token logs in [from, to] for every token watch. */
  async scanRange(from, to) {
    const tokenWatches = this.store.listWatches().filter((w) => w.kind === 'token');
    const walletWatches = this.store.listWatches().filter((w) => w.kind === 'wallet');
    if (!tokenWatches.length) return to + 1;
    const addresses = [...new Set(tokenWatches.map((w) => w.address))];
    let safeNext = to + 1;

    for (let start = from; start <= to; start += this.cfg.maxRange) {
      const end = Math.min(to, start + this.cfg.maxRange - 1);
      let logs = [];
      try {
        logs = await this.rpc.getLogs({ addresses, topics: [LOG_TOPICS], fromBlock: start, toBlock: end });
      } catch (error) {
        this.log(`⚠️  eth_getLogs ${start}-${end} 失败，下轮重试: ${error.message}`);
        safeNext = Math.min(safeNext, start);
        continue;
      }
      this.scannedBlocks += end - start + 1;
      for (const log of logs) {
        if (log.removed) continue;
        try {
          await this.handleLog(log, { tokenWatches, walletWatches });
        } catch (error) {
          this.log(`⚠️  处理日志 ${log.transactionHash} 失败: ${error.message}`);
        }
      }
    }
    return safeNext;
  }

  async handleLog(log, { tokenWatches, walletWatches }) {
    const tokenWatch = this.store.getWatch(log.address);
    if (!tokenWatch || tokenWatch.kind !== 'token') return;
    const parsed = parseLog(log);
    if (parsed.kind === 'unknown') return;

    const block = Number.parseInt(log.blockNumber, 16);
    const ts = log.blockTimestamp ? Number.parseInt(log.blockTimestamp, 16) : await this.blockTime(block);
    const token = { address: tokenWatch.address, symbol: tokenWatch.symbol, decimals: tokenWatch.decimals };
    const base = {
      block,
      ts,
      tx: log.transactionHash,
      logIndex: Number.parseInt(log.logIndex ?? '0x0', 16),
      token,
      parsed,
      source: 'log',
    };

    let emittedForLog = false;
    const tokenDecision = evaluate({ ...base, watch: tokenWatch, cfg: this.cfg });
    if (tokenDecision) {
      emittedForLog = Boolean(await this.emitAlert(tokenDecision, base));
    }

    for (const walletWatch of walletWatches) {
      const involved = parsed.kind === 'transfer'
        ? parsed.from === walletWatch.address || parsed.to === walletWatch.address
        : parsed.kind === 'approval' || parsed.kind === 'approval-for-all'
          ? parsed.owner === walletWatch.address || parsed.spender === walletWatch.address || parsed.operator === walletWatch.address
          : false;
      if (!involved) continue;
      const decision = evaluate({ ...base, watch: walletWatch, cfg: this.cfg });
      if (!decision) continue;
      // The token-level alert already covers this exact log; don't double-notify.
      if (emittedForLog && decision.rule === 'wallet-activity') continue;
      await this.emitAlert(decision, base);
    }
  }

  /** Native OKB transfers for wallet watches (only scans up to 20 blocks per tick). */
  async scanNative(latest) {
    if (!this.cfg.nativeScan) return;
    const walletWatches = this.store.listWatches().filter((w) => w.kind === 'wallet');
    if (!walletWatches.length || this.nativeCursor == null) return;
    const end = Math.min(latest, this.nativeCursor + 19);
    let scannedTo = this.nativeCursor - 1;
    for (let n = this.nativeCursor; n <= end; n += 1) {
      let block;
      try {
        block = await this.rpc.getBlock(n, true);
      } catch (error) {
        this.log(`⚠️  读区块 ${n} 失败，下轮重试: ${error.message}`);
        break;
      }
      scannedTo = n;
      if (!block?.transactions?.length) continue;
      const ts = Number.parseInt(block.timestamp, 16);
      for (const tx of block.transactions) {
        const value = BigInt(tx.value ?? '0x0');
        if (value === 0n) continue;
        const from = (tx.from ?? '').toLowerCase();
        const to = (tx.to ?? '').toLowerCase();
        for (const watch of walletWatches) {
          if (from !== watch.address && to !== watch.address) continue;
          const decision = evaluate({
            source: 'native',
            watch,
            cfg: this.cfg,
            value,
            txFrom: from,
            txTo: to,
          });
          if (!decision) continue;
          await this.emitAlert(decision, {
            block: n,
            ts,
            tx: tx.hash,
            logIndex: Number.parseInt(tx.transactionIndex ?? '0x0', 16),
            source: 'native',
            parsed: null,
            token: null,
          });
        }
      }
    }
    this.nativeCursor = scannedTo + 1;
  }

  async blockTime(blockNumber) {
    if (this.blockTimes.has(blockNumber)) return this.blockTimes.get(blockNumber);
    try {
      const block = await this.rpc.getBlock(blockNumber, false);
      const ts = Number.parseInt(block.timestamp, 16);
      this.blockTimes.set(blockNumber, ts);
      if (this.blockTimes.size > 2000) this.blockTimes.delete(this.blockTimes.keys().next().value);
      return ts;
    } catch {
      return Math.floor(Date.now() / 1000);
    }
  }

  /** Compose, store and push one alert. Returns the stored event or null. */
  async emitAlert(decision, base) {
    const alert = {
      id: `${base.block}-${base.logIndex ?? 0}-${decision.rule}-${decision.watch.address}`,
      block: base.block,
      ts: base.ts,
      tx: base.tx ?? null,
      logIndex: base.logIndex ?? null,
      kind: decision.kind,
      rule: decision.rule,
      severity: decision.severity,
      watch: { address: decision.watch.address, label: decision.watch.label, kind: decision.watch.kind },
      token: decision.token,
      symbol: decision.symbol,
      decimals: decision.decimals,
      amount: (decision.amount ?? 0n).toString(),
      amountText: amountText(decision),
      from: base.parsed?.from ?? base.parsed?.owner ?? base.txFrom ?? null,
      to: base.parsed?.to ?? base.parsed?.spender ?? base.txTo ?? null,
      direction: decision.direction,
      note: decision.note ?? null,
      explorer: base.tx ? X_LAYER.txUrl(base.tx) : null,
    };
    alert.title = alertTitle(alert);
    alert.message = composeMessage(alert);

    if (this.store.hasEvent(alert.id)) return null;

    let push = { state: 'skipped', transport: null, noticeId: null, error: null };
    if (this.rate.allow()) {
      try {
        const receipt = await this.channel.send(alert.message, {
          meta: { rule: alert.rule, severity: alert.severity, block: alert.block, tx: alert.tx },
        });
        push = {
          state: receipt.deliveries?.some((d) => d.transport === 'relay') ? 'relayed' : 'sealed',
          transport: receipt.deliveries?.[0]?.transport ?? null,
          noticeId: receipt.id,
          error: receipt.deliveries?.find((d) => d.error)?.error ?? null,
          verification: receipt.verification
            ? {
                signature: receipt.verification.signature,
                decrypts: receipt.verification.decrypts,
                tamperDetected: receipt.verification.tamperDetected,
              }
            : null,
        };
        this.alertsPushed += 1;
      } catch (error) {
        push = { state: 'failed', transport: null, noticeId: null, error: error.message };
      }
    } else {
      push = { state: 'rate-limited', transport: null, noticeId: null, error: null };
      this.alertsSuppressed += 1;
    }
    alert.push = push;

    const stored = this.store.addEvent(alert);
    if (stored) this.emit('event', stored);
    return stored;
  }

  async addWatch({ address, label, kind = 'token', minAmount = 0 }) {
    if (!ADDRESS_RE.test(String(address ?? ''))) {
      const error = new Error('地址格式不对，要 0x 开头的 40 位十六进制 / address must be 0x + 40 hex chars');
      error.status = 400;
      error.code = 'bad-address';
      throw error;
    }
    if (!['token', 'wallet'].includes(kind)) {
      const error = new Error('kind 只能是 token 或 wallet');
      error.status = 400;
      error.code = 'bad-kind';
      throw error;
    }
    const normalized = address.toLowerCase();
    let meta = { symbol: null, decimals: 18 };
    if (kind === 'token') {
      meta = await this.resolveToken(normalized);
    }
    const { watch, created } = this.store.addWatch({
      address: normalized,
      label,
      kind,
      minAmount,
      symbol: meta.symbol,
      decimals: meta.decimals,
    });
    return { watch, created };
  }

  removeWatch(address) {
    return this.store.removeWatch(address);
  }

  /** symbol() + decimals() via eth_call, cached in .data/tokens.json. */
  async resolveToken(address) {
    const key = address.toLowerCase();
    if (this.tokenCache.has(key)) return this.tokenCache.get(key);
    let symbol = null;
    let decimals = 18;
    let name = null;
    try {
      const code = await this.rpc.call('eth_getCode', [key, 'latest']);
      if (!code || code === '0x') {
        const error = new Error('这个地址在 X Layer 上没有合约代码（可能是普通钱包）/ no contract code at this address');
        error.status = 400;
        error.code = 'not-a-contract';
        throw error;
      }
      const [symbolHex, decimalsHex, nameHex] = await Promise.all([
        this.rpc.ethCall(key, SELECTOR.symbol).catch(() => null),
        this.rpc.ethCall(key, SELECTOR.decimals).catch(() => null),
        this.rpc.ethCall(key, SELECTOR.name).catch(() => null),
      ]);
      symbol = decodeAbiString(symbolHex);
      name = decodeAbiString(nameHex);
      const d = decodeAbiUint(decimalsHex);
      if (Number.isSafeInteger(d) && d >= 0 && d <= 36) decimals = d;
    } catch (error) {
      if (error.code === 'not-a-contract') throw error;
      this.log(`⚠️  代币元数据读取失败 ${address}: ${error.message}`);
    }
    const meta = { address: key, symbol, name, decimals };
    this.tokenCache.set(key, meta);
    this.#saveTokens();
    return meta;
  }

  /** A synthetic alert, end-to-end encrypted exactly like a real one. */
  async testAlert({ text } = {}) {
    const latest = this.latestBlock ?? (await this.rpc.blockNumber().catch(() => 0));
    const body = text || [
      '🧪 TapeSentinel 测试告警 / test alert',
      '这是一条端到端加密的示例推送：只有收件人的私钥能打开。',
      'This message is sealed to the recipient key; the relay only sees ciphertext.',
      `时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `区块：${latest}`,
      '收到说明通道和规则引擎都通了。',
    ].join('\n');
    const receipt = await this.channel.send(body, { meta: { rule: 'test-alert', severity: 'info' } });
    const event = {
      id: `test-${receipt.id ?? Date.now()}`,
      block: latest,
      ts: Math.floor(Date.now() / 1000),
      tx: null,
      logIndex: null,
      kind: 'test',
      rule: 'test-alert',
      severity: 'info',
      watch: { address: '0x0000000000000000000000000000000000000000', label: '加密通道自检', kind: 'system' },
      token: null,
      symbol: 'TAPE',
      decimals: 0,
      amount: '0',
      amountText: 'test',
      from: receipt.from,
      to: receipt.deliveries?.[0]?.to ?? null,
      direction: null,
      note: null,
      explorer: null,
      title: '测试告警 · 加密通道自检',
      message: body,
      push: {
        state: receipt.deliveries?.some((d) => d.transport === 'relay') ? 'relayed' : 'sealed',
        transport: receipt.deliveries?.[0]?.transport ?? null,
        noticeId: receipt.id,
        error: receipt.deliveries?.find((d) => d.error)?.error ?? null,
        verification: receipt.verification
          ? {
              signature: receipt.verification.signature,
              decrypts: receipt.verification.decrypts,
              tamperDetected: receipt.verification.tamperDetected,
            }
          : null,
      },
    };
    this.store.addEvent(event);
    this.emit('event', event);
    return { event, receipt };
  }

  status() {
    const stats = this.store.stats();
    const channel = this.channel.status();
    return {
      chain: {
        name: X_LAYER.name,
        chainId: this.chainId,
        expectedChainId: X_LAYER.chainId,
        endpoint: this.endpoint,
        latencyMs: this.latencyMs,
        latestBlock: this.latestBlock,
        lastScannedBlock: this.cursor == null ? null : this.cursor - 1,
        lagBlocks: this.latestBlock != null && this.cursor != null ? Math.max(0, this.latestBlock - (this.cursor - 1)) : null,
        explorer: X_LAYER.explorer,
      },
      sentinel: {
        running: this.running,
        pollMs: this.cfg.pollMs,
        uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
        lastTickAt: this.lastTickAt,
        lastError: this.lastError,
        tickMs: this.tickMs,
        scannedBlocks: this.scannedBlocks,
        alertsPushed: this.alertsPushed,
        alertsSuppressed: this.alertsSuppressed,
        nativeScan: this.cfg.nativeScan,
        ...stats,
      },
      channel: {
        requested: channel.requested,
        mode: channel.mode,
        host: channel.host,
        account: channel.account,
        fingerprint: channel.fingerprint,
        publicKey: channel.publicKey,
        recipient: channel.recipient,
        subscribers: channel.subscribers,
        reachable: channel.reachable,
        reason: channel.reason,
        lastSend: channel.lastSend,
        outboxCount: channel.outboxCount,
      },
      watches: this.store.listWatches().map((w) => ({
        ...w,
        addressShort: shortAddress(w.address),
      })),
      version: this.cfg.version,
      now: Date.now(),
    };
  }
}
