# 🛡️ TapeSentinel

**X Layer 上的实时安全哨兵：盯住大额转账与高风险授权，用 TapeRelay 免费消息层推送端到端加密告警。**
*Real-time security sentinel for X Layer — watches whale transfers and risky approvals, and pushes end-to-end encrypted alerts over the TapeRelay free messaging layer.*

![TapeSentinel logo](logo-256.png)

`MIT` · `Node.js ≥ 22.12` · `X Layer · chainId 196` · `TapeRelay free layer` · `no circuit · no wallet · no gas`

---

## 1. 一句话

链上攻击往往只有两个动作：**一笔授权**（把钱包交出去）和**一笔转账**（把资产搬走）。
TapeSentinel 盯住你关心的代币合约或钱包，在 X Layer 出块的**几秒内**识别这两类动作，并把告警**加密**送到你手上——不是 Telegram 机器人，不是邮件，不是第三方索引器：只有你的私钥能打开。

## 2. 为什么需要它

| 现状 | 问题 |
|---|---|
| 钱包被盗多起于 `approve` 无限授权 | 用户看不到，等发现时资产已被 `transferFrom` |
| Telegram / Discord 告警机器人 | 明文经过第三方服务器；要建机器人、要 API key、要托管 |
| 商业链上监控（Nansen、Arkham 等） | 按席位收费、要 KYC、监控名单本身变成别人的数据资产 |
| 自建监听 | 要跑索引器、要 webhook、公网端口、证书、运维 |

TapeSentinel 的取舍：**规则在本地跑，数据从公共 RPC 直读，告警用免费层加密外发**。
没有 API key，没有索引器账单，没有中间人能看到你在盯谁、盯到了什么。

## 3. 它做什么

- **实时区块同步**：直连 X Layer 主网公共 RPC（`eth_blockNumber` / `eth_getBlockByNumber` / `eth_getLogs`），默认 4 秒一轮，落后会自动补块。
- **合约事件解析**：ERC-20 `Transfer`、`Approval`，ERC-721 `Transfer`、`ApprovalForAll`，`mint` / `burn`（零地址）单独识别。
- **风险规则引擎**：按阈值分级 —— 大额转账、10× 超大额、无限额度授权、大额授权、NFT 全权授权、增发/销毁。
- **钱包模式**：输入任意 X Layer 钱包地址，追踪它的原生 OKB 进出（逐块扫交易）与已监控代币的进出、授权。
- **端到端加密推送**：用 TapeRelay 免费消息层（`@taperelay/client`）把告警封装成加密信封；节点只转发密文，收件人在本机核对签名并解密。
- **加密通道自检**：一键发一条测试告警，页面直接展示**密文、SHA-256、签名校验、解密结果、篡改检测**。
- **暗色监控看板**：实时区块高度、事件流、监控目标管理、通道身份与公钥指纹。
- **零外发依赖**：除公共 RPC 与 TapeRelay 节点外不连任何服务；不收集遥测。

## 4. 架构

```
                   X Layer mainnet (chainId 196)
        ┌──────────────────────────────────────────────┐
        │  eth_blockNumber / eth_getBlockByNumber      │
        │  eth_getLogs(Transfer, Approval, ForAll)     │
        └───────────────────┬──────────────────────────┘
                            │  public RPC (failover: rpc.xlayer.tech → xlayerrpc.okx.com → drpc)
                            ▼
   ┌───────────────────────────────────────────────────────────┐
   │  TapeSentinel engine (Node.js, zero heavy deps)           │
   │  ┌────────────┐  ┌────────────┐  ┌──────────────────────┐ │
   │  │  scanner   │→ │ rule engine│→ │ alert composer       │ │
   │  │ 区块 + 日志 │  │ 阈值/严重级 │  │ 中文文案 + oklink 链接│ │
   │  └────────────┘  └────────────┘  └──────────┬───────────┘ │
   │         │                                    │            │
   │   ring buffer + JSONL (.data/)        ┌──────▼─────────┐  │
   │                                       │ encrypted      │  │
   │                                       │ channel        │  │
   │                                       └──────┬─────────┘  │
   └──────────────────────────────────────────────┼────────────┘
                            ┌─────────────────────┴────────────────────┐
                            │ TapeRelay free messaging layer           │
                            │ identity: key:0x…@relay1.taperelay.com:4246 │
                            │ seal → sign → submit (no gas, no circuit)  │
                            └─────────────────────┬────────────────────┘
                                                  ▼
                                  收件人节点 → SSE → listener
                                  本地核对签名 + 解密（只有他能看）
```

**为什么用免费层而不是电路 / DeWEB？** 告警是高频、小体积、点对点的消息，不是需要永久上链的资产。TapeRelay 免费层正好是"无 gas、无电路、端到端加密"的消息通道；需要公开可审计的告警摘要时，才值得为电路付费（见路线图）。

## 5. 快速开始

需要 **Node.js ≥ 22.12**（与 `@taperelay/client` 的 engines 一致）和网络访问 X Layer RPC。

```bash
cd tape-sentinel
npm install
npm start
# → http://127.0.0.1:8787
```

首次启动会自动：

1. 生成哨兵身份（`.data/sentinel-identity.json`，签名私钥 + 加密密钥对，权限 600）；
2. 生成一个**本地演示收件人**（`.data/subscriber-identity.json`），让测试告警有真实的加密对象；
3. 放入 3 个默认监控目标（WOKB / USDC / USDT，均为 X Layer 主网真实合约，`symbol()` / `decimals()` 已通过 `eth_call` 校验）；
4. 回溯最近 300 个区块，让看板一打开就有数据。

```bash
npm test          # 37 项离线自测 + 9 项主网联网测试
npm run verify    # 一条命令自证：链连通 → 日志解码 → 加密信封可验证
```

实测输出（2026-12-06，X Layer 主网）：

```
✓ 01. X Layer 主网 RPC 连通，chainId = 196 — https://rpc.xlayer.tech
✓ 02. 最新区块高度真实且在出块 — #77798584 → #77798589（5 块 / 5s）
✓ 05. 真实 Transfer 日志解码 — 224 条日志 / 224 条可解码，最大 7.006308 WOKB
✓ 08. 测试告警：加密 → 签名 → 解密 → 防篡改全部通过 — 1016 B 密文
✓ 09. 捕获到真实链上事件 — 4 条，例如 大额转账 · 2.6528 WOKB
```

## 6. 接上真正的加密推送（订阅者）

免费层的规则：**收件人必须先批准发件人**，否则消息会被节点拦下。三步：

```bash
# 1) 订阅者：生成身份，打印自己的地址
npm run listen
#    → key:0x9b99…4c93@relay1.taperelay.com:4246

# 2) 把地址写进哨兵的 .env
#    SUBSCRIBERS=key:0x9b99…4c93@relay1.taperelay.com:4246
#    CHANNEL_MODE=taperelay

# 3) 订阅者批准哨兵（哨兵地址在启动日志 / 看板「身份」里）
npm run listen -- --allow key:0x<哨兵地址>@relay1.taperelay.com:4246

npm start     # 哨兵重启，之后的每条告警都会加密送到订阅者终端
```

> **关于网络**：本项目的开发沙箱只放行 80/443 端口，TapeRelay 节点默认写的是 **4246**，因此在这里 `auto` 模式自动降级为「本地加密演示」，信封仍然是**真实的 TapeRelay 信封**（同样的 `sealInline` + EIP-712 `SelfNotice` 签名），只是不提交给节点，而是落进 `.data/outbox.jsonl`，看板可以当场解密验证。`/api/status` 的 `channel.reachable` 会如实告诉你节点是否可达。
>
> **2026-12-07 补充实测**：官方 5 台节点（relay1～relay5）在 **443** 上也提供同一套 API（`/v1/info` 正常应答）。
> 在只放行 80/443 的环境里把 `TAPERELAY_HOST` 设成 `relay1.taperelay.com:443` 就能真发——
> [`examples/approval-guard/`](./examples/approval-guard/) 已用这个方式在官方节点上真发并收到回执。
> 注意身份绑定节点：`:443` 与 `:4246` 是两个不同身份，换 host 就是换人。

## 7. 看板怎么用

| 操作 | 说明 |
|---|---|
| 添加监控目标 | 填 0x 地址 → 选「代币合约」或「钱包」→ 填阈值 → 开始监控。代币的 `symbol` / `decimals` 会通过 `eth_call` 自动解析并缓存 |
| 阈值 | 单笔 ≥ 阈值才推送；10× 阈值自动升级为「高危」。钱包模式填 0 表示所有进出都记录 |
| 事件流 | 可按 全部 / 转账 / 授权 / 高危 过滤；每条带区块号、方向、oklink 交易链接、推送状态 |
| 测试告警 | 立即封装一条真实信封，展示密文 base64、SHA-256、签名校验、解密明文、篡改检测结果 |
| 立即扫描 | 不等轮询，手动推进一次 tick（演示、排障用） |

## 8. HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 链状态、引擎统计、通道身份、监控目标 |
| GET | `/api/watch` | 监控目标列表 |
| POST | `/api/watch` | `{address, label?, kind: "token"\|"wallet", minAmount?}` |
| DELETE | `/api/watch/:address` | 移除目标 |
| GET | `/api/events?since=&limit=&severity=&kind=` | 事件流（含推送状态与验证结果） |
| POST | `/api/test-alert` | `{text?}` → 封装并推送一条加密测试告警 |
| GET | `/api/channel` | 通道详情 + 最近 10 封本地信封 |
| POST | `/api/scan` | 手动触发一次扫描 |
| GET | `/api/network` | 一次性 RPC 连通性探测 |
| GET | `/api/health` | 存活检查 |

```bash
curl -s localhost:8787/api/status | jq '.chain, .sentinel, .channel.mode'
curl -s -X POST localhost:8787/api/watch -H 'content-type: application/json' \
  -d '{"address":"0xe538905cf8410324e03A5A23C1c177a474D59b2b","kind":"token","minAmount":5,"label":"WOKB 大额"}'
curl -s -X POST localhost:8787/api/test-alert | jq '.receipt.verification'
```

## 9. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 只监听本机；**看板没有登录**，不要直接暴露公网 |
| `XLAYER_RPC` | `rpc.xlayer.tech,xlayerrpc.okx.com,xlayer.drpc.org` | 逗号分隔，按顺序容错 |
| `POLL_MS` | `4000` | 轮询间隔 |
| `BACKFILL_BLOCKS` | `300` | 首次回溯区块数 |
| `MAX_RANGE` | `100` | 单次 `eth_getLogs` 区块跨度（公共 RPC 上限约 100，实测超过会 400） |
| `ALERTS_PER_MIN` | `30` | 推送限速，超出的事件仍记录、标记 `rate-limited` |
| `MIN_OKB` | `500` | 钱包模式没填阈值时的原生 OKB 大额线 |
| `CHANNEL_MODE` | `auto` | `auto` / `taperelay` / `local` |
| `TAPERELAY_HOST` | `relay1.taperelay.com:4246` | 免费层背书节点（换节点 = 换身份） |
| `SUBSCRIBERS` | 空 | 逗号分隔的 `key:0x…@host:port` |
| `DATA_DIR` | `.data` | 身份私钥、监控名单、事件、outbox |

## 10. 规则

| 规则 | 触发 | 级别 |
|---|---|---|
| `whale-transfer` | 单笔 ≥ 阈值（代币模式）；10× 阈值升为 critical | warning / critical |
| `unlimited-approval` | `Approval` 额度 ≥ 2²⁵⁵（含 `uint256 max`） | **critical** |
| `large-approval` | 授权额度 ≥ 阈值 | warning |
| `approval-for-all` | NFT `ApprovalForAll(approved=true)` | warning |
| `token-mint` / `token-burn` | `Transfer` 从/向零地址且 ≥ 阈值 | warning |
| `native-whale` | 原生 OKB ≥ 阈值（钱包模式） | warning |
| `wallet-activity` | 钱包模式下的其它进出/授权 | info |

去重键：`区块-logIndex-规则-监控地址`，重启后不会重复推送。

## 11. 商业模式

**开源自托管免费（MIT）** → 建立信任与生态；**托管订阅** 是收入来源。

| 方案 | 价格 | 内容 |
|---|---|---|
| Self-host | 免费 | 全部功能，自己跑，数据不出机器 |
| **Sentinel Pro** | **$19 / 月**（或等值 USDT on X Layer） | 托管常驻 + 手机推送 + 90 天事件历史 + 10 个监控目标 + 3 个收件人 + webhook |
| Team / DAO | $99 / 月 | 不限目标、多签与金库模板、Slack / Telegram 桥、审计导出、多人收件人 |
| White-label API | 按量 / 年框 | 钱包、DEX、浏览器把"授权风险提醒"嵌进自家产品，事件 $0.0005 起 |

**为什么付钱**：一次授权被盗的损失通常是四位数到六位数美元，$19/月的告警是保险；而且监控名单不需要交给任何中心化服务（隐私本身就是卖点）。
**谁来买**：X Layer 上的 DeFi 用户、做市/量化小团队、代币发行方与金库多签、钱包与 DEX 产品方、安全研究员。
**怎么找到他们**：X Layer / OKX 生态目录、TapeOut 社区、X 上的安全事件复盘（每次大额被盗都是一次获客窗口）、钱包方的内置推荐位。

## 12. 与黑客松要求的对应

- **在 TapeOut 生态内构建**：使用 TapeRelay 免费消息层（`@taperelay/client@0.1.0-test.132`）完成端到端加密告警投递，符合"使用 TapeOut 生态项目/能力"的要求（官方 FAQ 明确：不是所有功能都要跑在电路里）。
- **使用 X Layer 链上数据**：主网 `chainId 196`，真实读取区块、`Transfer` / `Approval` 日志，默认监控的 3 个合约均在主网验证过代码与元数据。
- **产品完整度**：一条命令启动、真实数据看板、可验证的加密信封、37 + 9 项自动化测试、README 与 API 文档齐全。
- **可视化**：`logo-256.png`，严格 256×256 PNG（31 KB，远小于 10 MB 上限）。

## 13. 安全与隐私

- 默认只绑定 `127.0.0.1`；没有账号系统，**不要**把端口直接暴露到公网（要远程用请套反向代理 + 认证）。
- `.data/` 里是身份私钥与加密私钥：权限 600、已 gitignore。**丢失即失去身份**，请自行备份；泄露即可被冒充。
- 告警正文最多约 2,800 字节（免费层信封上限 4 KiB），超长自动截断。
- 节点只看到密文与收件地址；它无法伪造发件人（EIP-712 签名在本机核对），也无法篡改（篡改一个字节校验即失败——看板上可现场验证）。
- 本项目不读取你的私钥、不签名交易、不托管资产；它只读公开链上数据并发送消息。

## 14. 已知限制与路线图

- 钱包模式只覆盖**原生 OKB** 与**已加入监控的代币合约**，不做全量代币索引（需要索引器；路线图接 X Layer 浏览器 API 或自建轻索引）。
- ERC-721 只做转移与 `ApprovalForAll`，不解析元数据。
- 单进程 JSONL 存储，适合个人/小团队；大规模上 SQLite/Postgres。
- 路线图：`/api/stream` SSE、多链（196 / 1 / 8453）、TapeRelay pointer 发布不可篡改的告警摘要（需要电路）、TapeAPI 对外提供威胁情报、移动端常驻收件器。

## 15. 独立示例：`examples/approval-guard`

[`examples/approval-guard/`](./examples/approval-guard/) 是从本项目里抽出来的**独立小项目**，可以单独 `npm install && npm test`，也可以被别的项目直接拿去改：

- 盯**一个钱包**的 ERC-20 授权，维护本地「授权账本」（撤销即消失），随时 `npm run report` 回答「现在谁还能动我的钱」；
- 无限额度 → `critical`、超过阈值 → `warning`、撤销 → 只记账；
- 告警走 TapeRelay 免费消息层（端到端加密），支持多收件人；
- 13 项离线自测 + 5 项联网实测（2026-12-07：X Layer 主网 + 官方 `relay1:443` 真发并收回执）；
- `npm run probe` 体检 relay1～relay5 的 443 / 4246 哪个通、多快。

它与本项目的区别：本项目是「看板 + 多目标 + 推送」的完整产品，示例只保留**可复用的最小骨架**（解码 / 账本 / 规则 / 信封四个文件）。

## 16. 目录结构

```
tape-sentinel/
├── server.mjs              HTTP API + 静态页 + 启动入口
├── src/
│   ├── config.mjs          配置、X Layer 常量、默认监控目标
│   ├── rpc.mjs             多节点容错 JSON-RPC
│   ├── decode.mjs          日志解码、定点数、ABI 解码
│   ├── rules.mjs           风险规则与推送文案
│   ├── store.mjs           监控名单 + 事件环形缓冲（JSONL）
│   ├── channel.mjs         TapeRelay 免费层身份与加密信封
│   └── sentinel.mjs        扫描引擎、去重、限速、推送
├── public/                 看板（原生 HTML/CSS/ESM，无构建）
├── scripts/
│   ├── verify.mjs          一条命令自证
│   └── listener.mjs        订阅者 CLI（批准 + 解密接收）
├── test/
│   ├── offline.mjs         37 项离线测试
│   └── live.mjs            9 项主网联网测试
├── logo-256.png            256×256 项目 Logo（Google Form 要求）
├── examples/
│   └── approval-guard/     独立示例：单钱包授权账本 + 加密告警（可单独运行）
│       ├── guard.mjs        读链 → 账本 → 分级 → 推送
│       ├── listen.mjs       收件人：批准发件人 + 核对解密
│       ├── probe.mjs        relay1～relay5 体检（443 / 4246）
│       ├── lib/             解码 / RPC / 账本 / 规则 / 身份 / 信封
│       └── test/            13 项离线 + 5 项联网
├── docs/submission.md      黑客松表单答案草案 + Demo 视频脚本
├── docs/logo-source.png    1024×1024 原始生成图（最终稿）
└── .env.example
```

## 17. 许可与致谢

MIT。免费层身份/信封的处理方式参考并改编自 MIT 许可的 [`awesome-tapeout/examples/notify-bot`](https://github.com/spongemochi/awesome-tapeout)（by @spongemochi），信封与签名全部由官方 `@taperelay/client` 完成。

---

# English

**TapeSentinel** watches X Layer (chainId 196) blocks and token logs for large transfers and dangerous approvals, grades them with a small rule engine, and pushes the alerts as **end-to-end encrypted notices** over the **TapeRelay free messaging layer** — no circuit, no wallet, no gas — with a dark real-time dashboard and a verified envelope you can inspect byte by byte.

## Why

Wallet drains start with one `approve` and end with one `transferFrom`. Telegram bots and hosted indexers see your plaintext alerts and your watchlist; commercial monitors charge per seat. TapeSentinel keeps the rules local, reads public RPC directly, and sends only ciphertext.

## Run

```bash
npm install
npm start            # http://127.0.0.1:8787
npm test             # 37 offline + 9 live checks against X Layer mainnet
npm run verify       # one-command proof: chain → decoding → sealed envelope
```

First start creates the sentinel identity (`.data/`), a local demo recipient, and three real mainnet watches (WOKB / USDC / USDT) resolved via `eth_call`, then backfills 300 blocks.

## Real encrypted delivery

Recipients must allow the sender on the free layer:

```bash
npm run listen                                  # prints your identity
# put it in .env: SUBSCRIBERS=key:0x…@relay1.taperelay.com:4246, CHANNEL_MODE=taperelay
npm run listen -- --allow key:0x<sentinel>@relay1.taperelay.com:4246
npm start
```

This sandbox only allows ports 80/443 and the relay's documented port is **4246**, so `auto` mode falls back to *local envelope mode*: the same real TapeRelay envelope (`sealInline` + EIP-712 `SelfNotice` signature) is sealed, signed and stored in `.data/outbox.jsonl` instead of being submitted. The dashboard still proves signature validity, decryption and tamper detection. **Update (2026-12-07):** all five official nodes also answer the same API on **443**, so `TAPERELAY_HOST=relay1.taperelay.com:443` delivers for real even here; [`examples/approval-guard/`](./examples/approval-guard/) does exactly that and shows the node's receipt id. An identity is bound to its host, so switching hosts means a new identity and new approvals.

## Standalone example

[`examples/approval-guard/`](./examples/approval-guard/) is a self-contained project (`npm install && npm test`) that watches one wallet's ERC-20 approvals, keeps a local allowance ledger, and pushes graded end-to-end encrypted alerts over the free layer — 13 offline + 5 live checks, plus `npm run probe` for relay1–relay5 health on 443/4246.

## API

`GET /api/status` · `GET|POST /api/watch` · `DELETE /api/watch/:address` · `GET /api/events` · `POST /api/test-alert` · `GET /api/channel` · `POST /api/scan` · `GET /api/network` · `GET /api/health`

## Rules

Large transfer (≥ threshold, 10× → critical), unlimited approval (≥ 2²⁵⁵ → critical), large approval, NFT `ApprovalForAll`, mint/burn, native OKB whale transfers, and wallet activity. Deduplicated per `block-logIndex-rule-watch` across restarts.

## Business model

MIT self-hosting; **Pro $19/mo** (hosted, phone push, 90-day history, 10 watches, 3 recipients, webhook), **Team $99/mo**, and a white-label alert API for wallets/DEXes. One prevented drain pays for years of the subscription, and the watchlist never leaves the customer's machine.

## Security

Loopback-only by default, identities in `.data/` (mode 600, gitignored), 2,800-byte plaintext limit, rate-limited pushes, no private keys, no transaction signing, no telemetry.

## License

MIT. Free-layer identity/envelope handling adapted from the MIT-licensed `awesome-tapeout/examples/notify-bot` by @spongemochi.

---

## Maintainer & Verification

- **GitHub**: [@Qinjiasu](https://github.com/Qinjiasu) — owner and maintainer of this repository; every commit in it was pushed from this account
- **X (Twitter)**: [@Qgg1688](https://x.com/Qgg1688) — the same maintainer; the program entry was submitted from this account ([submission post](https://x.com/Qgg1688/status/2130043930523914501))
- **TapeRelay Open Source Example Incentive Program**: `tape-sentinel` (with the standalone [`examples/approval-guard`](./examples/approval-guard/)) is the project submitted and selected in this program — claim recorded 2026-12-15, replying to the [announcement post](https://x.com/TapeOutCF/status/2132813917810467012)

_The two accounts above belong to the same person. This section is published in the repository itself, so the GitHub account behind it can be verified from this page and from the commit history._
