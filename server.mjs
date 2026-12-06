#!/usr/bin/env node
// TapeSentinel server: HTTP API + dashboard + sentinel engine.
// TapeSentinel 服务：HTTP API、看板静态页、哨兵引擎。
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, loadDotEnv, DEFAULT_WATCHES, ROOT, X_LAYER } from './src/config.mjs';
import { createRpc } from './src/rpc.mjs';
import { EventStore } from './src/store.mjs';
import { createChannel } from './src/channel.mjs';
import { Sentinel } from './src/sentinel.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const json = (res, status, body) => {
  const payload = JSON.stringify(body, (key, value) => (typeof value === 'bigint' ? value.toString() : value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
};

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大 / body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON / invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath, publicDir) {
  const root = resolve(publicDir);
  const requested = urlPath === '/' ? '/index.html' : decodeURIComponent(urlPath);
  const target = resolve(root, `.${normalize(requested)}`);
  if (!target.startsWith(root + sep) || !existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': type.startsWith('text/html') ? 'no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  createReadStream(target).pipe(res);
}

export async function createServer({ cfg = loadConfig(), rpc = null, log = console.log } = {}) {
  const client = rpc ?? createRpc({ urls: cfg.rpcs });
  const store = new EventStore({ dataDir: cfg.dataDir, maxEvents: cfg.maxEvents, log });
  const channel = await createChannel({
    dataDir: cfg.dataDir,
    mode: cfg.channel.mode,
    host: cfg.channel.host,
    subscribers: cfg.channel.subscribers,
    log,
  });
  const sentinel = new Sentinel({ rpc: client, store, channel, cfg, log });

  if (cfg.seedDefaults && store.listWatches().length === 0) {
    let added = 0;
    for (const item of DEFAULT_WATCHES) {
      try {
        const result = await sentinel.addWatch(item);
        if (result.created) added += 1;
      } catch (error) {
        log(`[seed] 跳过 ${item.address}: ${error.message}`);
        store.addWatch(item);
        added += 1;
      }
    }
    if (added) log(`[seed] 已放入 ${added} 个默认监控目标 / seeded ${added} default watches`);
  }

  // Heal watches created before their token metadata was known.
  for (const watch of store.listWatches()) {
    if (watch.kind !== 'token' || watch.symbol) continue;
    try {
      const meta = await sentinel.resolveToken(watch.address);
      store.addWatch({ ...watch, symbol: meta.symbol, decimals: meta.decimals });
    } catch {
      /* leave it; the next add will retry */
    }
  }

  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      try {
        await handleApi({ req, res, url, path, cfg, client, store, channel, sentinel, log });
      } catch (error) {
        log(`[api] ${req.method} ${path} → ${error.status ?? 500}: ${error.message}`);
        json(res, error.status ?? 500, { error: { code: error.code ?? 'internal', message: error.message } });
      }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    serveStatic(req, res, path, cfg.publicDir);
  };

  const server = http.createServer((req, res) => {
    handler(req, res).catch((error) => {
      json(res, 500, { error: { code: 'internal', message: error.message } });
    });
  });

  return {
    server,
    cfg,
    rpc: client,
    store,
    channel,
    sentinel,
    async close() {
      sentinel.stop();
      await new Promise((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}

async function handleApi({ req, res, url, path, cfg, client, store, channel, sentinel, log }) {
  const method = req.method ?? 'GET';

  if (path === '/api/health') {
    return json(res, 200, { ok: true, version: cfg.version, now: Date.now() });
  }

  if (path === '/api/status' && method === 'GET') {
    return json(res, 200, sentinel.status());
  }

  if (path === '/api/watch' && method === 'GET') {
    return json(res, 200, { items: sentinel.status().watches });
  }

  if (path === '/api/watch' && method === 'POST') {
    const body = await readBody(req);
    const result = await sentinel.addWatch({
      address: String(body.address ?? '').trim(),
      label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : undefined,
      kind: body.kind === 'wallet' ? 'wallet' : 'token',
      minAmount: Number(body.minAmount) > 0 ? Number(body.minAmount) : 0,
    });
    log(`[api] watch ${result.created ? 'added' : 'updated'} ${result.watch.address} (${result.watch.kind}, min ${result.watch.minAmount})`);
    return json(res, result.created ? 201 : 200, result);
  }

  if (path.startsWith('/api/watch/') && method === 'DELETE') {
    const address = decodeURIComponent(path.slice('/api/watch/'.length));
    const removed = sentinel.removeWatch(address);
    return json(res, removed ? 200 : 404, { ok: removed, address: address.toLowerCase() });
  }

  if (path === '/api/events' && method === 'GET') {
    const since = Number.parseInt(url.searchParams.get('since') ?? '0', 10) || 0;
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '100', 10) || 100;
    const severity = url.searchParams.get('severity');
    const kind = url.searchParams.get('kind');
    const watch = url.searchParams.get('watch');
    const items = store.listEvents({ since, limit, severity, kind, watch });
    return json(res, 200, {
      items,
      latestSeq: store.seq,
      stats: store.stats(),
      serverTime: Date.now(),
    });
  }

  if (path === '/api/test-alert' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 2000) : undefined;
    const result = await sentinel.testAlert({ text });
    log(`[api] test alert sealed → ${result.receipt.id?.slice(0, 12) ?? 'n/a'} (${result.receipt.mode})`);
    return json(res, 201, {
      event: result.event,
      receipt: result.receipt,
      channel: channel.status(),
    });
  }

  if (path === '/api/channel' && method === 'GET') {
    return json(res, 200, { channel: channel.status(), recent: channel.recent(10) });
  }

  if (path === '/api/scan' && method === 'POST') {
    const status = await sentinel.tick();
    return json(res, 200, { ok: true, status });
  }

  if (path === '/api/network' && method === 'GET') {
    // One-off RPC sanity check used by the dashboard's "link" button.
    try {
      const chainId = await client.chainId();
      const latest = await client.blockNumber();
      return json(res, 200, { ok: true, chainId, latestBlock: latest, endpoint: client.endpoint, latencyMs: client.latencyMs });
    } catch (error) {
      return json(res, 502, { ok: false, error: error.message });
    }
  }

  return json(res, 404, { error: { code: 'not-found', message: `no route for ${method} ${path}` } });
}

export async function startServer({ cfg = loadConfig(), rpc = null, log = console.log } = {}) {
  const app = await createServer({ cfg, rpc, log });
  await app.channel.init();
  await app.sentinel.start();
  await new Promise((resolvePromise, reject) => {
    app.server.once('error', reject);
    app.server.listen(cfg.port, cfg.host, () => resolvePromise());
  });
  const address = app.server.address();
  const url = `http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${address.port}`;
  const channelStatus = app.channel.status();
  log('');
  log('  ███ TapeSentinel ███  X Layer real-time security sentinel');
  log(`  dashboard  ${url}`);
  log(`  chain      ${X_LAYER.name} · chainId ${app.sentinel.chainId ?? '?'} · ${app.rpc.endpoint ?? 'rpc'}`);
  log(`  channel    ${channelStatus.mode}${channelStatus.reachable === false ? '（节点不可达，本地加密演示）' : ''} · ${channelStatus.account ?? 'n/a'}`);
  log(`  watches    ${app.store.listWatches().length}`);
  log(`  test       curl -s ${url}/api/status | head -c 400`);
  log('');
  return { ...app, url };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadDotEnv();
  const cfg = loadConfig();
  const app = await startServer({ cfg });
  const shutdown = async (signal) => {
    console.log(`\n${signal} → 关闭中 / shutting down…`);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (error) => console.error('unhandledRejection', error));
}
