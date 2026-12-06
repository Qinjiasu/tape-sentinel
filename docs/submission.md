# TapeSentinel — 黑客松提交材料草案

> OKX **X Layer × TapeOut Accelerate** · 提交截止 **2026-12-07 23:59 UTC**（北京时间 2026-12-08 07:59）
> 官方页面：https://web3.okx.com/xlayer/build-x-series · 项目目录：`projects/tape-sentinel/`

---

## 1. 表单字段速填（English, paste-ready）

**Project name**
`TapeSentinel`

**One-liner**
Real-time security sentinel for X Layer: watches whale transfers and risky token approvals, and delivers end-to-end encrypted alerts over the TapeRelay free messaging layer — no circuit, no wallet, no gas.

**Category**
Developer tool / on-chain security & monitoring (uses X Layer onchain data + TapeRelay messaging)

**Links**
- Source code: `https://github.com/<your-account>/tapesentinel` ← 待用户确认后推送
- Demo video (≤3 min): `<YouTube / X video link>` ← 待录制
- Live access link: `<optional hosted demo>` ← 可选；看板无登录，公网部署前必须加认证
- Logo: `projects/tape-sentinel/logo-256.png`（256×256 PNG，76 KB）

**Which TapeOut features does it use?**
TapeRelay free messaging layer through the official `@taperelay/client@0.1.0-test.132` SDK — a user identity (`key:0x…@relay1.taperelay.com:4246`), client-side sealed envelope (E2E encryption), EIP-712 `SelfNotice` signing, and node submission. No circuit is required for messaging; interfaces and the rule engine run off-chain. It also reads X Layer mainnet onchain data (blocks + `Transfer` / `Approval` logs) as required by the event rules.

**What did you build during the event?**
The whole product, from zero: the X Layer scanner and log decoder, the risk rule engine, the encrypted alert channel with a local fallback, the HTTP API, the dark dashboard, the subscriber CLI, the bilingual documentation, the automated test suites (37 offline + 9 live) and the project logo.

---

## 2. Project description（EN, ~330 words）

**The problem.** Most wallet drains on EVM chains follow the same two steps: a single `approve` that hands over spending rights (usually unlimited), then one `transferFrom` that empties the wallet. Users discover it after the fact. Existing watches are either Telegram bots that read plaintext through a third-party server, or commercial intelligence platforms that charge per seat, require KYC, and turn the customer's watchlist into their own data asset.

**The product.** TapeSentinel runs a small sentinel process next to the user. It reads X Layer mainnet directly from public RPC (no API key, no indexer bill), decodes ERC-20/ERC-721 transfers and approvals, and grades them: large transfer, 10× whale transfer, unlimited allowance, large allowance, NFT `ApprovalForAll`, mint/burn, native OKB whale movement. Anything above the user's threshold is sealed into an end-to-end encrypted notice and delivered over TapeRelay's free messaging layer. Only the recipient's key can open it; the relay sees ciphertext; the recipient verifies the sender's signature locally. A dark dashboard shows the live block height, the event stream with explorer links, the watch list, and a one-click "send a test alert" that displays the sealed bytes, the SHA-256, the decryption result and a tamper check — so the encryption claim is auditable rather than asserted.

**Target users and how to reach them.** DeFi users and treasuries on X Layer, token launch teams, DAOs and multisig signers, and wallet/DEX products that want to embed "risky approval" warnings. Channels: the X Layer and OKX ecosystem directories, the TapeOut community, X threads that dissect each new exploit (every major drain is a natural acquisition moment), and integration partnerships with wallets.

**Revenue model and why people pay.** Self-hosting stays free and MIT-licensed. **Sentinel Pro is $19/month** (hosted always-on process, phone push, 90-day history, 10 watches, 3 recipients, webhook), **Team/DAO is $99/month** (unlimited watches, treasury and multisig templates, Slack/Telegram bridge, audit export), and a **white-label alert API** is sold per event or as an annual license to wallets and explorers. One prevented drain typically costs four to six figures, so a $19 subscription is insurance; and because the watchlist never leaves the customer's machine, privacy is itself the reason to stay.

**Traction plan.** The repository ships ready to run (`npm install && npm start`, `npm test`), with three real mainnet watches pre-configured, so judges and users see live events within seconds.

---

## 3. TapeOut / X Layer 使用证据

| 项目 | 值 |
|---|---|
| X Layer chainId | `196` |
| RPC | `https://rpc.xlayer.tech`（+ `xlayerrpc.okx.com`、`xlayer.drpc.org` 容错） |
| 默认监控合约 | WOKB `0xe538905cf8410324e03A5A23C1c177a474D59b2b`（18 位）<br>USDC `0x74b7F16337b8972027F6196A17a631aC6dE26d22`（6 位）<br>USDT `0x1E4a5963aBFD975d8c9021ce480b42188849D41d`（6 位） |
| 元数据校验 | `eth_call` 读取 `symbol()` / `decimals()`，三个合约均已核对 |
| TapeRelay SDK | `@taperelay/client@0.1.0-test.132`（package.json 锁定） |
| 免费层身份 | `key:0x…@relay1.taperelay.com:4246`，本地生成，无需电路/钱包/gas |
| 实测 | 2026-12-06：区块 #77,798,000+，WOKB 100 块内 119 条 Transfer、13 条超阈值；信封 1,016 B；37 项离线测试 + 9 项主网测试全绿 |

> 注意：本开发环境只放行 80/443，TapeRelay 节点端口 4246 不可达，因此演示时通道为「本地加密信封」模式（真实 TapeRelay 信封格式，落本地 outbox 并可解密验证）。在正常网络设置 `CHANNEL_MODE=taperelay` 即真实投递——录 Demo 视频时建议现场展示两种模式的状态差异。

---

## 4. Demo 视频脚本（≤ 3 分钟）

| 时间 | 画面 | 旁白（中文，可配英文字幕） |
|---|---|---|
| 0:00–0:12 | 黑屏 → Logo + 标题 | "2026 年，钱包被盗往往只用了两笔交易：一次无限授权，一次转走全部资产。TapeSentinel 在第二笔发生之前就告诉你。" |
| 0:12–0:35 | X Layer 浏览器上的一个无限 approve，再切到真实被盗新闻/交易 | "问题不是没有数据，而是没人盯、没人看得懂、也没人愿意把监控名单交给第三方服务器。" |
| 0:35–0:55 | 终端 `npm start`，看板加载 | "一条命令启动。直连 X Layer 主网公共 RPC，没有 API key、没有索引器账单。" |
| 0:55–1:25 | 看板：区块高度跳动、事件流滚动、点开一条 WOKB 大额转账的 oklink 链接 | "它逐块读取 Transfer 和 Approval，按你的阈值分级：大额、超大额、无限授权、增发销毁。" |
| 1:25–1:50 | 添加一个钱包地址，阈值 0，展示该钱包的 OKB 与代币进出 | "也可以直接盯一个钱包：原生 OKB 逐块扫，代币进出与授权一起看。" |
| 1:50–2:20 | 点「发送测试告警」→ 密文 base64、SHA-256、签名有效、解密明文、篡改检测 | "每条告警是端到端加密的信封：节点只看到密文，收件人在本机核对签名并解密。这里现场验证：签名有效、解密成功、改一个字节立刻被识别。" |
| 2:20–2:40 | 终端 `npm run listen` 收到同一条告警；`npm test` 全绿 | "订阅者只要一条命令：批准哨兵，然后实时收到解密后的告警。37 项离线测试与 9 项主网测试全部通过。" |
| 2:40–3:00 | 架构图 + 商业模式页 | "开源自托管免费，托管版 19 美元一个月。TapeOut 让告警不需要 gas、不需要电路，只需要一把钥匙。TapeSentinel。" |

录制要点：
- 录屏前 `rm -rf .data`，让首次启动的建身份、回溯 300 块、默认监控目标完整出现；
- 事件流要有真实内容（WOKB 每分钟都有转账），必要时点「立即扫描」；
- 测试告警面板要展开密文与解密结果，这是差异化卖点；
- 结尾停留在 README 的架构图与 GitHub 地址。

---

## 5. 提交前检查清单

- [ ] `npm test` 全绿（37 offline + 9 live；无网络时 `SKIP_LIVE=1 npm test`）
- [ ] `npm run verify` 输出真实区块与 13+ 条超阈值事件
- [ ] `logo-256.png` 为 256×256 PNG（76 KB，已验证）
- [ ] 源码推送到 GitHub（**需要用户确认后**再推送；推送即公开）
- [ ] 录好 ≤3 分钟 Demo 视频并上传
- [ ] 表单中说明：无需电路的 TapeRelay 消息层用法、X Layer 合约地址、活动期新开发内容
- [ ] 截止时间换算：**12-08 07:59（北京时间）**

## 6. 待用户决定

1. **是否公开到 GitHub**：可以建公开仓库（推荐，黑客松要"开源 + 访问链接"）；这一步会以用户名下公开代码，需要本人点头。
2. **是否公网部署演示**：看板无登录，直接暴露等于把监控名单公开。建议：不部署，用本地录屏；或部署时加 Basic Auth（可代做）。
3. **Demo 视频**：需要本人出镜/配音，或同意用字幕 + 录屏无配音版本。
