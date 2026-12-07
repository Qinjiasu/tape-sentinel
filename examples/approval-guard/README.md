# approval-guard · 钱包授权哨兵（TapeRelay 免费消息层示例）

盯住**一个钱包**的 ERC-20 授权：谁在什么时候把哪个代币、多少额度交给了谁。
遇到**无限额度**或超过你阈值的授权，用 TapeRelay **免费消息层**推一条**端到端加密**的告警——
节点只看到密文，只有你的密钥能解开；同时本地留一本账，随时能问「现在谁还能动我的钱」。

Watch **one wallet's** ERC-20 approvals, keep a local allowance ledger, and push
**end-to-end encrypted** alerts over the TapeRelay **free messaging layer** when an
unlimited or oversized allowance appears. No circuit, no wallet, no gas.

- **不用电路、不用钱包、不付 gas**：免费层的身份就是一把本地私钥。
- **账本，而不是日志流**：`notify-bot` 每条日志推一条消息；这里维护的是状态——撤销了就从账本里消失。
- **诚实的离线模式**：连不上节点时，信封仍然是真的（同样的 `sealInline` + EIP-712 签名），
  落进本地 `outbox.jsonl`，当场验签名、解密、防篡改。
- **零第三方依赖**：只有 `@taperelay/client` 和 Node 自带能力。

---

## 1. 快速开始

需要 Node.js ≥ 22.12。

```bash
npm install
npm test                 # 13 项离线自测：不联网、不需要私钥
cp .env.example .env     # 填 GUARD_WALLET / GUARD_TOKENS
```

**① 造一个收件人（可以就是你自己的另一台机器）：**

```bash
npm run listen                 # 打印你的地址 key:0x…@relay1.taperelay.com:443
```

**② 把地址填进 `.env` 的 `SUBSCRIBERS`，然后先跑一轮看看：**

```bash
npm run watch -- --once        # 读一轮链、记账、把该提醒的推出去
npm run report                 # 打印当前还开着的授权
```

**③ 让收件人批准哨兵（免费层反垃圾：不批准就收不到），然后开始常驻：**

```bash
npm run listen -- --allow key:0x<哨兵地址>@relay1.taperelay.com:443
npm run watch                  # 常驻，默认 8 秒一轮
```

收件人终端会实时打印解密后的告警；也可以用 `npm run listen -- --pull` 只拉一次（CI / 排障）。

**④ 完全离线地看一遍加密流程（不需要任何节点）：**

```bash
npm run watch -- --once --local
# 信封 972 B · 签名 有效 · 解密 成功 · 篡改检测 有效
```

---

## 2. 它长什么样

```
X Layer 主网（chainId 196）
  eth_getLogs(Approval, topics=[事件签名, owner])         ← 只查这个钱包的授权
        │
        ▼
  lib/decode.mjs   解析 owner / spender / amount（区分 ERC-20 与 ERC-721）
        │
        ▼
  lib/ledger.mjs   (代币, spender) → 当前额度，落盘 .data/allowance-ledger.json
        │
        ▼
  lib/rules.mjs    无限额度 → critical ／ 超阈值 → warning ／ 撤销 → 只记账
        │
        ▼
  lib/notice.mjs   makeSelfNotice → signSelfNotice → submitSelfNotice
        │
        ▼
  TapeRelay 免费消息层节点（relay1–relay5，443 或 4246）
        │  只转发密文，改一个字节都会被收件人拒收
        ▼
  listen.mjs       收件人本机核对签名、解密、打印
```

`npm run probe` 会告诉你 relay1～relay5 哪台通、多快：

```
节点 / node                         结果      延迟      运营方 / operator
relay1.taperelay.com:443          ✓       461ms   TapeRelay_1
relay1.taperelay.com:4246         ✖       —       unreachable
…
5/10 可连 / reachable。
建议 / suggested：TAPERELAY_HOST=relay1.taperelay.com:443（最快，461ms）
```

---

## 3. 用到哪些官方 SDK 函数

| 要做的事 | 函数 | 在哪 |
|---|---|---|
| 造身份（不用电路/钱包） | `newSelfIdentity`、`selfAuth`、`generateKeyPair` | `lib/identity.mjs` |
| 公开自己的加密公钥 / 取对方公钥 | `publishSelfKey` / `fetchSelfKey` | `lib/identity.mjs`、`lib/notice.mjs` |
| 封一条端到端加密消息并签名 | `makeSelfNotice` → `signSelfNotice` | `lib/notice.mjs` |
| 交给节点 | `submitSelfNotice` | `lib/notice.mjs` |
| 收件人批准发件人 | `updateSenders({ allow })` | `listen.mjs` |
| 本机核对 / 解密 / 防篡改 | `verifySelfNotice`、`openSelfNotice` | `test/offline.mjs`、`listen.mjs` |
| 实时收（自动重连） / 一次性拉 | `subscribeNotices` / `pullInbox` | `listen.mjs` |
| 查节点信息（体检） | `createClient().info(host)` | `probe.mjs` |

SDK 版本：`@taperelay/client@0.1.0-test.132`（测试期接口可能变，升级前先跑 `npm test`）。

---

## 4. 实测（2026-12-07，X Layer 主网 + 官方节点）

```
npm test           → 13 项离线自测全部通过
npm run test:live  → 5 项联网测试全部通过
  ✓ X Layer 主网 RPC 连通，chainId = 196
  ✓ 区块在出块 — #77889250 → #77889253
  ✓ eth_call 读到 WOKB 的 symbol / decimals — WOKB/18
  ✓ 最近 100 块里的真实 Approval 日志全部能解码 — 341 条：ERC-20 339 / ERC-721 2
  ✓ 官方节点 relay1.taperelay.com:443 上真发一条加密消息，收件箱能解开 — 回执 fe1a669f… @ relay1.taperelay.com:443
```

整条链路也跑过一次：盯 `0xaf00…31d1` 的 WOKB 授权 → 账本记账 → 分级 → 真发 →
收件人解开（回执 `3bbac32e…`，正文含 oklink 交易链接）。

### 网络说明（重要）

官方文档写的是 `relay1.taperelay.com:4246`。实测 **5 台节点在 443 上也提供同一套 API**
（`relay1～relay5` 全部 `✓`，`/v1/info` 正常回应），所以在只放行 80/443 的网络里
把 `TAPERELAY_HOST` 设成 `relay1.taperelay.com:443` 就能真发。4246 在受限网络里通常不可达。

> 代价：**身份是绑节点的**（`selfAuth(privateKey, host)`）。`:443` 和 `:4246` 是两个不同身份，
> 换 host 等于换人，收件人要重新批准——`npm run probe` 末尾也会提醒这一点。

---

## 5. 踩坑（都是写这个示例时真踩到的）

1. **ERC-20 与 ERC-721 的 `Approval` 共用同一个事件签名。**
   ERC-20 是 3 个 topic、值在 `data`；ERC-721 是 4 个 topic（第 4 个是 `tokenId`）、`data` 为空。
   只看 `topics[0]` 会把 NFT 授权当成「无限额度代币授权」。实测最近 100 块里 341 条 Approval，
   有 2 条是 ERC-721——`lib/decode.mjs` 用第 4 个 topic 区分，账本只收 ERC-20。
2. **身份绑节点**：`key:0x…@host` 里的 host 变了就是新身份，旧批准全部失效。
3. **公共 RPC 的 `eth_getLogs` 一次大约只能查 100 个块**，300 块会被 400 拒绝；
   `lib/rpc.mjs` 的 `maxLogRange = 100` 就是为这个。
4. **收件人必须先批准发件人**（`updateSenders({ allow })`），否则节点不投递，而且不会告诉你为什么。
5. **收件人的加密公钥要先公开**（`publishSelfKey`），否则发件端 `fetchSelfKey` 报 `no-encryption-key`。
   本示例的 `listen.mjs` 启动时会自动公开。
6. **一条消息加密后上限 4 KiB**（明文约 2,800 字节），超长要截断——`clip()` 按字节切，不切坏 UTF-8。
7. **私钥只在 `.data/`**（权限 600，已 gitignore）。丢了身份就没了，泄露就能被冒充。
8. **撤销（额度归零）也会产生 `Approval` 事件**，账本必须删行，而不是把 0 留在表里。

---

## 6. 拿来改成自己的

`lib/` 里四个文件可以单独拿走：

- `decode.mjs`：Approval 解码 + 金额格式化（ERC-20 / ERC-721 都认）
- `ledger.mjs`：任意「(对象, 对手方) → 状态」的本地表，写盘用临时文件改名，不会留半个 JSON
- `rules.mjs`：三条规则，照着加阈值 / 白名单 / 黑名单
- `notice.mjs`：给任意用户身份发一条加密文字，`sendText(identity, to, text)`

换成别的场景只要改两处：`rules.mjs` 判什么值得提醒，`guard.mjs` 里换一个 `eth_getLogs` 过滤条件。

---

## 7. 许可

MIT。免费层身份与信封的用法参考并改编自 MIT 许可的
[`awesome-tapeout/examples/notify-bot`](https://github.com/spongemochi/awesome-tapeout)
（by @spongemochi）；信封与签名全部由官方 `@taperelay/client` 完成。

---

# English

**approval-guard** watches **one wallet's** ERC-20 approvals on X Layer, keeps a local
`(token, spender) → allowance` ledger, and sends **end-to-end encrypted** alerts over the
TapeRelay **free messaging layer** when an unlimited or oversized allowance appears.
No circuit, no wallet, no gas: the free-layer identity is just a local key pair.

```bash
npm install && npm test           # 13 offline checks, no network
cp .env.example .env              # set GUARD_WALLET / GUARD_TOKENS
npm run listen                    # subscriber: prints key:0x…@relay1.taperelay.com:443
# put it in SUBSCRIBERS, then:
npm run watch -- --once           # one scan: read → ledger → graded alert → encrypted push
npm run report                    # what is still open right now
npm run listen -- --allow <guard> # subscriber allows the guard (once)
npm run watch                     # keep watching
npm run watch -- --once --local   # fully offline: real envelopes, verifiable on the spot
```

Why it is not another log-to-message bot: the ledger answers *what is still open* — a revoked
allowance disappears from it — and `report` gives you that answer offline at any time.

Verified on 2026-12-07 against X Layer mainnet and the official nodes: 13 offline + 5 live
checks pass, including a real encrypted notice sent to `relay1.taperelay.com:443` and opened
from the recipient's inbox. All five relays answer on **443** as well as 4246, so
`TAPERELAY_HOST=relay1.taperelay.com:443` works where only 80/443 is allowed — but an
identity is bound to its host, so switching hosts means a new identity and new approvals.

Pitfalls worth reading: ERC-20 and ERC-721 share the `Approval` event signature (the 4th
indexed topic is the NFT `tokenId`); public RPC caps `eth_getLogs` at ~100 blocks; recipients
must allow the sender; the recipient's encryption key must be published; 4 KiB per sealed
message; keys live only in `.data/`.

MIT. Free-layer identity/envelope handling adapted from the MIT-licensed
`awesome-tapeout/examples/notify-bot` by @spongemochi.
