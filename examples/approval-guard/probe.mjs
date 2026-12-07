#!/usr/bin/env node
// 官方节点体检：relay1～relay5 在 443 与 4246 上到底谁应答、多快。
// Relay health check: which of relay1–relay5 answer on 443 and 4246, and how fast.
//
// 为什么值得单独做一个命令：官方测试期只有这 5 台节点，且
//   · 身份绑节点（key@host），换节点就是换身份；
//   · 有的网络只放行 80/443，这时用 :443 也能连；
//   · 节点挂了要能先看出来，而不是等消息发不出去。
//   npm run probe            # 5 台 × 2 个端口
//   npm run probe -- relay3  # 只看一台
import { createClient } from '@taperelay/client';

const only = process.argv.slice(2).find((a) => !a.startsWith('-'));
const hosts = [1, 2, 3, 4, 5].map((n) => `relay${n}.taperelay.com`).filter((h) => !only || h.startsWith(only));
const ports = [443, 4246];
const client = createClient({ timeoutMs: 8000 });

const rows = [];
for (const host of hosts) {
  for (const port of ports) {
    const name = `${host}:${port}`;
    const started = performance.now();
    try {
      const info = await client.info(name);
      rows.push({
        node: name,
        ok: true,
        ms: Math.round(performance.now() - started),
        operator: info?.operator?.name ?? '—',
        versions: (info?.versions ?? []).join(','),
        servers: (info?.servers ?? []).length,
      });
    } catch (error) {
      rows.push({ node: name, ok: false, ms: Math.round(performance.now() - started), error: error?.code ?? error?.message ?? String(error) });
    }
  }
}

const pad = (text, width) => String(text).padEnd(width);
console.log(`${pad('节点 / node', 34)}${pad('结果', 8)}${pad('延迟', 8)}运营方 / operator`);
for (const row of rows) {
  console.log(`${pad(row.node, 34)}${pad(row.ok ? '✓' : '✖', 8)}${pad(row.ok ? `${row.ms}ms` : '—', 8)}${row.ok ? row.operator : row.error}`);
}

const ok = rows.filter((r) => r.ok);
console.log(`\n${ok.length}/${rows.length} 可连 / reachable。`);
const first = ok.sort((a, b) => a.ms - b.ms)[0];
if (first) {
  console.log(`建议 / suggested：TAPERELAY_HOST=${first.node}（最快，${first.ms}ms）`);
  console.log('注意：身份绑定节点，换 host 就是换身份，收件人需要重新批准 / identity is bound to the host.');
}
