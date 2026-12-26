# TapeGit Doctor · 上链瘦身体检 & 可信徽章

TapeGit 上链前的**瘦身体检、Gas 估算与可信徽章工坊**，独立单文件网页版（零依赖、零构建、纯前端）。

- **在线体验 Live**：https://tapegit-doctor.gegesuiyuan.workers.dev
- **GitHub Pages 镜像**：https://qinjiasu.github.io/tapegit-doctor/
- **独立仓库 Source**：https://github.com/Qinjiasu/tapegit-doctor
- **本地打开**：直接用浏览器打开本目录的 `index.html`（文件不上传）

## 两个模块

1. **上链瘦身体检 · Slimming Checkup**
   输入公开 GitHub 仓库 URL、本地文件夹 / `.zip`，或点「内置示例」（TapeSentinel `4.2.499` 真实数据）。
   列出会被 TapeGit 硬闸门拒绝的构建产物 / 依赖目录 / 疑似密钥，以及烧 gas 的未引用图片、源图、>100 KB 大文件；
   按 `4.2.499` 实测校准，实时估算 pack 体积、分块数、交易笔数与 OKB 上限，可下载 / 复制瘦身清单 `.txt`。
2. **可信徽章工坊 · Trust Badge Studio**
   输入编号（如 `4.2.499`）直连 X Layer 公共 RPC 做只读 `eth_call` 核验（容器、项目登记、持有人、分支与链上文件数），
   生成 480×124 SVG 徽章：三款风格、自定义配色、最多 4 个标签，导出 `.svg`、README Markdown 与 HTML。

> 纯前端计算，不收集数据、不连钱包、不签名。仅「GitHub 仓库」模式会匿名读取 GitHub 公共 API，仅「链上核验」会向 `https://rpc.xlayer.tech` 发只读请求。

作者 Creator：[@Qgg1688](https://x.com/Qgg1688) · 联系 Contact：qgg@ivyal.com · https://ivyal.com · MIT License
