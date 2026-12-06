// Watch list + event ring buffer, persisted under .data/.
// 监控名单 + 事件环形缓冲，持久化在 .data/。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SEVERITY_RANK = { critical: 3, warning: 2, info: 1 };

export class EventStore {
  constructor({ dataDir, maxEvents = 500, log = () => {} }) {
    this.dataDir = dataDir;
    this.maxEvents = maxEvents;
    this.log = log;
    this.watchFile = join(dataDir, 'watches.json');
    this.eventFile = join(dataDir, 'events.jsonl');
    this.watches = new Map();
    this.events = [];
    this.seen = new Set();
    this.seq = 0;
    mkdirSync(dataDir, { recursive: true });
    this.#loadWatches();
    this.#loadEvents();
  }

  #loadWatches() {
    if (!existsSync(this.watchFile)) return;
    try {
      const items = JSON.parse(readFileSync(this.watchFile, 'utf8'));
      for (const item of items) if (item?.address) this.watches.set(item.address.toLowerCase(), item);
      this.log(`[store] ${this.watches.size} 个监控目标 / watches loaded`);
    } catch (error) {
      this.log(`[store] 监控名单读不出来，从空的开始: ${error.message}`);
    }
  }

  #loadEvents() {
    if (!existsSync(this.eventFile)) return;
    try {
      const lines = readFileSync(this.eventFile, 'utf8').split('\n').filter(Boolean).slice(-this.maxEvents);
      for (const line of lines) {
        try {
          const event = JSON.parse(line);
          if (!event?.id) continue;
          if (this.seen.has(event.id)) continue;
          this.seen.add(event.id);
          event.seq = ++this.seq;
          this.events.push(event);
        } catch {
          /* skip a torn line after a hard kill */
        }
      }
      this.log(`[store] ${this.events.length} 条历史事件 / events restored`);
    } catch (error) {
      this.log(`[store] 历史事件读不出来: ${error.message}`);
    }
  }

  #saveWatches() {
    writeFileSync(this.watchFile, `${JSON.stringify([...this.watches.values()], null, 2)}\n`);
  }

  listWatches() {
    return [...this.watches.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  getWatch(address) {
    return address ? this.watches.get(String(address).toLowerCase()) ?? null : null;
  }

  addWatch({ address, label, kind = 'token', minAmount = 0, symbol = null, decimals = 18 }) {
    const key = String(address).toLowerCase();
    if (this.watches.has(key)) {
      const existing = this.watches.get(key);
      const updated = {
        ...existing,
        label: label ?? existing.label,
        kind,
        minAmount: Number(minAmount) || 0,
        symbol: symbol ?? existing.symbol,
        decimals: decimals ?? existing.decimals,
      };
      this.watches.set(key, updated);
      this.#saveWatches();
      return { watch: updated, created: false };
    }
    const watch = {
      address: key,
      label: label || `监控 ${key.slice(0, 8)}…`,
      kind,
      minAmount: Number(minAmount) || 0,
      symbol,
      decimals,
      createdAt: Date.now(),
    };
    this.watches.set(key, watch);
    this.#saveWatches();
    return { watch, created: true };
  }

  removeWatch(address) {
    const key = String(address).toLowerCase();
    const existed = this.watches.delete(key);
    if (existed) this.#saveWatches();
    return existed;
  }

  /** Seed the default watch list only when the user has none yet. */
  seedWatches(defaults) {
    if (this.watches.size > 0) return 0;
    let added = 0;
    for (const item of defaults) {
      if (!this.watches.has(item.address.toLowerCase())) {
        this.addWatch(item);
        added += 1;
      }
    }
    return added;
  }

  hasEvent(id) {
    return this.seen.has(id);
  }

  addEvent(event) {
    if (this.seen.has(event.id)) return null;
    this.seen.add(event.id);
    const stored = { ...event, seq: ++this.seq, at: Date.now() };
    this.events.push(stored);
    if (this.events.length > this.maxEvents) {
      const dropped = this.events.splice(0, this.events.length - this.maxEvents);
      for (const old of dropped) this.seen.delete(old.id);
    }
    try {
      appendFileSync(this.eventFile, `${JSON.stringify(stored)}\n`);
    } catch (error) {
      this.log(`[store] 事件落盘失败: ${error.message}`);
    }
    return stored;
  }

  listEvents({ since = 0, limit = 100, severity = null, kind = null, watch = null } = {}) {
    return this.events
      .filter((e) => e.seq > since)
      .filter((e) => (severity ? e.severity === severity : true))
      .filter((e) => (kind ? e.kind === kind : true))
      .filter((e) => (watch ? e.watch?.address === String(watch).toLowerCase() : true))
      .slice(-Math.max(1, Math.min(1000, Number(limit) || 100)));
  }

  stats() {
    const now = Date.now();
    const dayAgo = now - 24 * 3600 * 1000;
    let alerts24h = 0;
    let critical24h = 0;
    let lastEventAt = null;
    for (const event of this.events) {
      if (!lastEventAt || event.at > lastEventAt) lastEventAt = event.at;
      if (event.at >= dayAgo) {
        if (SEVERITY_RANK[event.severity] >= 2) alerts24h += 1;
        if (event.severity === 'critical') critical24h += 1;
      }
    }
    return {
      totalEvents: this.events.length,
      alerts24h,
      critical24h,
      lastEventAt,
      latestSeq: this.seq,
      watches: this.watches.size,
      bySeverity: this.events.reduce((acc, e) => {
        acc[e.severity] = (acc[e.severity] ?? 0) + 1;
        return acc;
      }, {}),
    };
  }
}
