<div align="center">

<img src="docs/assets/hero-singula.gif" alt="Singula — 三位一体个人 AI 套件：Singula Chat · Singula Code · Singula Gateway" width="100%" />

<br/>

[![Singula Chat](https://img.shields.io/badge/Singula%20Chat-v0.2.5-f59e0b?style=flat-square)](https://github.com/mulan2022/Singula/releases/latest)
[![Singula Code](https://img.shields.io/badge/Singula%20Code-v0.1.8-a78bfa?style=flat-square)](singula-code/README.md)
[![Platform](https://img.shields.io/badge/平台-Android%208.0%2B%20%7C%20Web%20%7C%20PC%20Gateway-38bdf8?style=flat-square)](#-快速上手)
[![Harnesses](https://img.shields.io/badge/统一编程%20Harness-5%20大引擎-22c55e?style=flat-square)](#-singula-code--一部手机统御五大编程-harness)
[![Security](https://img.shields.io/badge/传输安全-Noise__NK__25519%20端到端加密-f59e0b?style=flat-square)](#-singula-gateway--一台加密中枢同时驱动-code-与-chat)
[![License](https://img.shields.io/badge/License-MIT-cbd5e1?style=flat-square)](LICENSE)

<h3>
  <a href="README.md">English</a> · 简体中文 · <a href="CHANGELOG.md">更新日志</a>
</h3>

**[前往 Releases 下载（Chat 安装包 · Code 安装包 · 电脑端 Gateway）](https://github.com/mulan2022/Singula/releases/latest)**

<p>
  <strong>Singula</strong> 是一套<strong>本地优先、零云端后端的三位一体个人 AI 套件</strong>。<br/>
  一台运行在自己电脑上的加密中枢（<strong>Singula Gateway</strong>），同时为两个可双开并存的原生 Android 客户端供电：一个是统一驾驭电脑五大 CLI 编程助手的掌上工作台（<strong>Singula Code</strong>），另一个是“长在手机上”的全能原生 AI 伴侣（<strong>Singula Chat</strong>）——连上 Gateway 后可直接调用 <strong>Codex / Antigravity / Claude 等订阅额度对话与生图通道</strong>，并解锁本地 <code>EmbeddingGemma 2</code> <strong>图文多模态语义 RAG 记忆召回</strong>，同时内置悬浮球、离线 OCR、Camera2 拍照识图、自主 Heartbeat、分层 Dream 记忆与 AI 私密日记。
</p>

<p>
  <a href="#-三位一体套件架构">三位一体架构</a> •
  <a href="#-singula-code--一部手机统御五大编程-harness">Singula Code</a> •
  <a href="#-singula-gateway--一台加密中枢同时驱动-code-与-chat">Singula Gateway</a> •
  <a href="#-singula-chat--真正长在手机上的原生-ai-伴侣">Singula Chat</a> •
  <a href="#-快速上手">快速上手</a> •
  <a href="#-本地开发与构建">源码构建</a>
</p>

</div>

---

## ❖ 三位一体套件架构

本仓库采用单仓三模块结构，**Singula Chat** 与 **Singula Code** 拥有独立包名（`local.deepseek.chat` 与 `local.singula.code`），可在同一部 Android 手机上**双开共存**，并共同连接你电脑上的同一个 **Singula Gateway**：

| 核心组件 | 源码位置 / 包名 | 定位 | 核心亮点 |
|---|---|---|---|
| **Singula Chat** | 仓库根目录（`src/`、`android/`）<br/>`local.deepseek.chat` · `v0.2.5` | **原生 Android 全能 AI 伴侣** | 11 家云端服务商 + **已配对 Gateway 订阅额度多渠道对话与生图**、**图文多模态语义 RAG 记忆召回（`EmbeddingGemma 2`）**、4 家云端生图引擎、AI 跨会话读写聊天文件、采样参数调节、悬浮球、离线 ML Kit OCR、Camera2、Heartbeat、30 天衰减分层 Dream 记忆、AI 日记与热力图、WebGL 卡冈图雅深空界面 |
| **Singula Code** | [`singula-code/`](singula-code/README.md)<br/>`local.singula.code` · `v0.1.8` | **独立掌上编程工作台** | 一端统御 **Codex / Claude Code / Antigravity / Kimi Code / DSH**——电脑历史 5 秒实时追踪、同对话中途切换助手并交接 32K 上下文、线路一键切换（自动/仅局域网/仅中转）、`ai-memory` 检索、有序工具时间线、行内 Diff 与原图双指缩放 |
| **Singula Gateway** | [`gateway/`](gateway/README.md)<br/>Node.js 24+ 电脑端中枢 | **免配置端到端加密中枢** | 一条 `sgr1.` 配对码打通 **局域网 / WebRTC P2P / Noise_NK_25519 加密中继**——既通过 OAR 调度五大编程助手，又为 Singula Chat 桥接 **CLIProxyAPI 订阅额度对话/生图**（带 **SHA-256 增量传输**）并按需运行本地 **`EmbeddingGemma 2` 图文向量库** |

> **说明**：聊天、联网搜索、生图、语音转写、Dream 记忆整理、日记与压缩会将必要内容发送至你配置的 API 服务商或已配对的个人电脑。“本地优先”指无任何 Singula 云端后端托管你的聊天、记忆、日记、代码或密钥，不代表大模型在手机端离线推理。

---

## ⌘ Singula Code · 一部手机统御五大编程 Harness

<div align="center">
  <img src="docs/assets/code-bento-zh.svg" alt="Singula Code 与 Singula Gateway 核心特性 Bento 概览" width="100%" />
</div>

<br/>

### 支持的五大 Coding Harness

| Harness | 接入方式与能力说明 |
| :---: | --- |
| <img src="docs/assets/icons/codex.svg" width="30" height="30" alt="OpenAI Codex" /> | **OpenAI Codex**（CLI 与 Windows 官方 **Codex App Server**）。读取本地索引与原生记录，停留历史页时每 5 秒增量刷新进度，并在任务完成时自动汇入右上角 **「任务动态」**。可在对话顶部菜单直接切换 CLI 与 App Server，也支持通过 `SINGULA_CODEX_WS` 指向本机环回服务。 |
| <img src="docs/assets/icons/claude.svg" width="30" height="30" alt="Claude Code" /> | **Anthropic Claude Code**。读取项目下的原生 Claude Code 记录，支持多会话并发、空会话自动补建恢复、生成中随时 **「■ 暂停」** 插话纠偏、订阅额度查询，以及已开启远程访问会话一键跳往官方 [Claude Remote Control](https://code.claude.com/docs/en/remote-control)。 |
| <img src="docs/assets/icons/antigravity.svg" width="30" height="30" alt="Google Antigravity" /> | **Google Antigravity (`agy`)**。自动发现本机模型并读取对话摘要与日志，Windows 下自动沿用系统用户代理完成鉴权、模型发现与新会话启动，支持中途跨助手接续，并提供官方 [Antigravity Remote Control](https://antigravity.google/docs/remote-control/) 快捷入口。 |
| <img src="docs/assets/icons/kimi.svg" width="30" height="30" alt="Kimi Code" /> | **Kimi Code**。自动检测本机已登录的 Kimi Code CLI 运行时并读取本地历史记录，经 OAR 实时回传有序工具调用、补丁与文件变更，支持在项目途中与其他助手互相分支接续。 |
| <img src="docs/assets/icons/dsh.svg" width="30" height="30" alt="DeepSeek Harness" /> | **DeepSeek Harness (`dsh`)**。自动适配本机已安装的 `dsh` CLI 与会话日志，纳入统一手机工作台与其他四大 Harness 协同使用。 |

### Singula Code `v0.1.8` 核心体验

<div align="center">
  <img src="docs/assets/demo-code-workbench.gif" alt="Singula Code 统一五大编程 Harness 手机工作台演示" width="100%" />
</div>

- **「从电脑接着聊」与跨助手接续**：点开电脑上的任意历史记录即可只读追踪（每 5 秒增量同步，不抢占电脑正在跑的 CLI）；既可点 **「接着聊」** 恢复原会话，也可换一个完全不同的助手点 **「新开并接续」**，自动把最近最多 3.2 万字符上下文交接给新助手。
- **线路随时一键切换（自动 / 仅局域网 / 仅中转）**：在家选 **「仅局域网」**，所有代码、工具日志和文件仅走局域网直连；出门选 **「自动」**（局域网 → 跨网 WebRTC P2P → 加密中转）；弱网选 **「仅中转」**，切换无需重新配对。
- **项目记忆 + 本地 `ai-memory` 与跨项目只读 MCP**：按目录保存长期手写备注（最长 4000 字），每轮发送自动检索本机 `ai-memory` 长期知识（`decisions/`、`_rules/`、`procedures/`、`gotchas/`），并向助手开放只读工具 `find_memory_projects` 与 `search_other_project_memory` 按需参考其他项目。
- **有序工具时间线 & 按需点开原图**：命令输入/输出/退出码、红绿补丁与文件读取按真实调用顺序穿插在对话里；工具图与项目图片默认折叠为轻巧按钮，**点击后再按需传输**（支持双指缩放、单指拖动与全屏查看，电脑端 48 MiB 内存缓存）。
- **全屏审查与实时预览**：「改动（支持嵌套 Git 仓库）」、「项目文件」、离线 PDF 与沙箱化 HTML / WebGL / 3D 预览全部支持全屏横向滑动，后台任务完成自动推送 Android 系统通知。

完整使用与测试说明见 [`singula-code/README.md`](singula-code/README.md)。

---

## 🔒 Singula Gateway · 一台加密中枢同时驱动 Code 与 Chat

<div align="center">
  <img src="docs/assets/architecture-relay.svg" alt="Singula 端到端加密 Gateway 与 Relay 架构图" width="100%" />
</div>

在电脑上运行一条命令（`.\gateway\start-singula.cmd` 或 `./gateway/start-singula.sh`），即可生成 `sgr1.` 配对码并建立 **Noise_NK_25519_ChaChaPoly_SHA256** 端到端加密通道（局域网直连 → WebRTC P2P → 盲中继 Paseo Relay，全程无需公网 IP、端口映射或 SSH）。

**同一个 Singula Gateway 同时给两个手机端供电**：
- **驱动 Singula Code**：基于 `@botiverse/oar` 调度五大编程助手、管理多会话并发、跨助手接续、`ai-memory` 检索与工具事件适配。
- **驱动 Singula Chat（订阅额度对话/生图隧道 + 图文语义 RAG）**：让手机聊天主应用加密直连已配对电脑，详见 [`docs/gateway-model-api.md`](docs/gateway-model-api.md) 与 [`docs/semantic-recall.md`](docs/semantic-recall.md)：
  - **直接调用 Codex 等订阅额度（对话 + 生图全打通）**：Windows 下配置 `.local/cliproxy.json` 后，双击 `start-singula.cmd` 自动联动拉起本地 **CLIProxyAPI** 多渠道控制台；Singula Chat 连接后可按渠道前缀或自动路由直接调用你已登录的 **Codex、Antigravity、Claude、Gemini、Kimi** 等订阅额度接口，**生图模型同样支持**（如 `codex/gpt-image-2`、`antigravity/gemini-3.1-flash-image`、`antigravity/gemini-nano-banana-3`）。
  - **SHA-256 分块增量传输（`modelDelta: 1`）**：将长对话与图片切分并比对 SHA-256 摘要，仅补传新增分块，大幅节省手机到电脑的上行流量（单连接最高缓存 40 MiB / 16384 块）。
  - **推理强度与思考摘要实时控制**：在聊天框下方直接切换 `reasoning_effort`（低 / 中 / 高 / 超高）与「显示思考过程（`include_reasoning`）」。
  - **按需本地 `EmbeddingGemma 2` 图文语义 RAG 引擎**：电脑端按需启动 768 维多模态向量模型，将索引保存在 `.local/recall.sqlite`（仅存向量与指纹，不在电脑落盘聊天原文或图片字节），空闲约 15 分钟自动释放显存/内存。

---

## ✦ Singula Chat · 真正“长在手机上”的原生 AI 伴侣

### 🫧 全局悬浮球 · 离线 OCR 屏幕观察 · 按需整屏截图

<div align="center">
  <img src="docs/assets/demo-orb-ocr-screen.gif" alt="悬浮球、离线 ML Kit OCR 与按需整屏截图演示" width="100%" />
</div>

- **跨应用全局悬浮球**：悬浮在浏览器、阅读器或聊天软件上方随时唤出精简对话窗；长按调用原生麦克风录音并转写发送，双击展开完整回复与截图预览。
- **100% 离线的 Android ML Kit 屏幕 OCR 观察**：完全在手机本地离线识别中英文屏幕文字，仅在页面内容发生显著变化时才主动通知 AI，拒绝无脑持续上传截图。
- **AI 按需调取整屏原图（`capture_screen`）**：遇到图表、报错界面或复杂图文布局时，AI 可按需抓取完整屏幕画面精准理解。

---

### ⚡ 可折叠工具活动条 · 30+ 内置工具 & AI 聊天文件库

<div align="center">
  <img src="docs/assets/demo-tool-tray.gif" alt="可折叠工具活动条与内置工具演示" width="100%" />
</div>

- **透明可折叠的工具调用状态**：AI 执行联网搜索、读写记忆、翻阅聊天文件、AI 生图、生成 Excel/Word/图表或调用手机硬件时，气泡顶部以小图标灰字实时展示，完成后自动折叠成清爽摘要。
- **11 家云端服务商 + 已配对 Gateway 订阅额度多渠道**：开箱支持 **DeepSeek、Claude、OpenAI / ChatGPT、Gemini、Kimi、GLM（智谱）、Qwen（通义千问）、腾讯混元（TokenHub）、Grok（xAI）** 以及 **自定义 OpenAI / Anthropic 兼容接口**；连上 **已配对 Gateway** 后还可直接按渠道或自动路由调用电脑上的 **Codex、Antigravity、Claude 等订阅额度接口**。内置按文件夹隔离的 **采样参数调节（`Temperature` / `Top P` / `Top K`）**、聊天页底部默认显示 **当前上下文 Token**（点开看累计明细）、上游截断时完整保留已输出内容不撤回，以及 Markdown、KaTeX、Mermaid、多分支重发与上下文压缩。
- **AI 可随时查看的「聊天文件库」（`chat_files_list` / `chat_file_read`）**：自动保留同对话近期历史图片直看，并允许 AI 随时跨对话检索、查看用户上传或 AI 生成的原图、PDF 页面与各类文档（纯文本模型还支持自动调用识图描述兜底）。
- **4 大云端生图通道 + Gateway 订阅额度生图 + 办公文档生成**：支持 **火山引擎 Seedream**、**阿里云通义万相 Qwen-Image**、**OpenAI GPT Image**、**Google Gemini（Nano Banana）**，以及通过 **已配对 Gateway 直接用订阅额度生图**（如 `codex/gpt-image-2`、`antigravity/gemini-3.1-flash-image`、`antigravity/gemini-nano-banana-3`）；还可直接生成可下载的 **Excel（`.xlsx`）**、**Word（`.docx`）** 与 **数据图表 PNG**。

---

### 📸 Camera2 实时拍照识图 & 💓 AI 自主 Heartbeat 唤醒

<div align="center">
  <img src="docs/assets/demo-camera-heartbeat.gif" alt="Camera2 相机拍照识图与 AI 自主 Heartbeat 唤醒演示" width="100%" />
</div>

- **Camera2 实时拍照识图**：经用户明确授权后，AI 可调用前置/后置摄像头（`take_photo`）实时拍照并结合视觉模型理解眼前的电路板、菜单、文档或环境画面。
- **AI 自主 Heartbeat 定时唤醒**：支持单次延迟、指定时刻、周期循环与每日定时唤醒；即便 App 退到后台，AI 也能按时主动醒来并推送 Android 系统通知。
- **原生系统快捷意图**：一句话即可让 AI 帮你打开网页、地图导航、拨号、发短信/邮件、设闹钟、建日历日程或呼起系统分享。

---

### 🧠 分层记忆 · 夜间 Dream 整理 · AI 日记 & 年度亲密度热力图

<div align="center">
  <img src="docs/assets/demo-memory-diary.gif" alt="分层记忆、夜间 Dream、AI 日记与年度亲密度热力图演示" width="100%" />
</div>

- **文件夹彻底隔离 & Android SQLite 快照存储**：每个文件夹拥有独立的对话列表、记忆库、采样参数与日记时间线，支持对话跨文件夹无缝迁移。
- **四层记忆体系 + 进阶 Dream 沉淀**：融合 **常驻记忆（Pinned）**、**六大分节记忆**、**带权重行为观察**（重复印证 `×N` + **30 天未复现自动休眠衰减**）、**去重合并实体卡片** 以及 **后 12 轮 RCC + BM25 原文精准召回（`mem_search` / `mem_fetch`）**；收到你的明确指令时，AI 可直接在对话中修改任意层级记忆。
- **图文多模态语义 RAG 记忆召回（`EmbeddingGemma 2`）**：在 **设置 → 聊天记忆 → 语义召回** 中可按文件夹从手机本机 **BM25** 一键切换为连电脑的 **多模态 RAG**（详见 [`docs/semantic-recall.md`](docs/semantic-recall.md)）。由配对电脑本地运行 768 维 `EmbeddingGemma 2`，对当前文件夹全部已保存对话正文、**无配文上传图片与 AI 生成图片**统一建库，支持**用自然语言直接搜图和跨对话自动召回历史图片与原话**（例如搜索「以前发过的宠物照片」）；增量按指纹断点续传，电脑 `.local/recall.sqlite` 仅存向量与指纹而不保存原文与图片字节，且聊天本身可自由继续使用任意云端或 Gateway 模型。
- **ChatGPT / Claude / Kimi 导入**：在 **设置 → 数据管理** 一键导入 ChatGPT / Claude 历史对话包与 Kimi 记忆库 ZIP。
- **AI 专属日记 & 年度亲密度热力图**：按日期统计真实互动轮次生成 GitHub 风格年度热力图；支持打开 App 自动补写因休眠漏掉的日记，也可在日历里一键「补写这一天的日记」。
- **实时 WebGL 卡冈图雅深空界面**：欢迎页搭载实时 Schwarzschild 引力透镜黑洞渲染，内置 6 套星际预设与自定义三色调色盘。

---

## 🚀 快速上手

### 1. 安装 Android 客户端（支持双开共存）

1. 前往 **[GitHub Releases](https://github.com/mulan2022/Singula/releases/latest)** 下载（Android 8.0 / API 26+）：
   - **`Singula-0.2.5.apk`** —— Singula Chat（AI 伴侣、记忆与日记、手机感知、Gateway 本地模型隧道）。
   - **`Singula-Code-0.1.8.apk`** —— Singula Code（独立五大编程 Harness 工作台，可与 Singula Chat 同机共存）。
2. 在 **Singula Chat** 打开 **设置 → 模型与 API** 填写各平台 Key，或选择 **自定义 / OpenAI 兼容 → 使用已配对的 Gateway** 走电脑本地通道。

### 2. 一条命令启动电脑端 Singula Gateway

在电脑上安装 **Node.js 24+**，解压 Gateway 压缩包或克隆本仓库，在仓库根目录运行：

```powershell
# Windows（PowerShell 或命令提示符）
.\gateway\start-singula.cmd
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

脚本会自动扫描本机已安装的 **Codex / Claude Code / Antigravity / Kimi Code / DSH**，启动 Gateway 与加密 Relay（若配置了 `.local/cliproxy.json` 还会联动拉起本地 CLIProxyAPI 与管理窗口），并显示 `sgr1.` 配对码。粘贴到 **Singula Code**（或 **Singula Chat → 设置 → 模型与 API → 使用已配对的 Gateway**）点 **「连接」** 即可使用。

更多协议与部署细节见 [`gateway/README.md`](gateway/README.md) 与 [`docs/gateway-model-api.md`](docs/gateway-model-api.md)。

---

## 🛠️ 本地开发与构建

需要 **Node.js 22.12+**（`gateway/` 需要 **Node.js 24+**）与 **pnpm**：

```sh
pnpm install
pnpm dev                          # 启动 Web 开发服务 http://localhost:8090
pnpm build                        # 构建 Singula Chat 网页至 dist/
node singula-code/build-web.mjs   # 构建 Singula Code 网页至 singula-code/dist/
pnpm type && pnpm lint            # TypeScript 类型检查与 Oxlint 检查
pnpm exec tsc -p singula-code/tsconfig.json --noEmit
cd gateway && npm test            # 运行 Singula Gateway 与 Relay 单元测试
```

在 Windows 上使用 JDK 21、Android SDK Platform 35 与 Build Tools 构建双端 Android APK：

```powershell
# 1. 构建 Singula Chat -> build/Singula-0.2.5.apk
./scripts/build-android.ps1 `
  -Jdk 'C:/path/to/jdk' `
  -BuildTools 'C:/path/to/build-tools' `
  -AndroidJar 'C:/path/to/android-35/android.jar'

# 2. 构建 Singula Code -> singula-code/build/Singula-Code-0.1.8.apk
pwsh -File ./singula-code/build.ps1 -Toolchain 'C:/path/to/deepseek-local-android-toolchain'
```

---

## 🙏 致谢、参考项目与许可

- 本项目最初基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）演进而来，与 DeepSeek 官方无隶属关系。
- 统一编程 Agent 运行时接口基于 [Open Agent Runtime (`@botiverse/oar`)](https://github.com/botiverse/oar)（Apache-2.0）。
- 端到端加密 Relay 传输基于 [Paseo Relay](https://github.com/getpaseo/paseo)（Apache-2.0）。
- DSH 兼容接入用户本机已安装的 `dsh` CLI 与会话日志格式，分层记忆与 Dream 整理架构亦参考了 DSH（`dsh-go`）与 [dsh-kimi-mem](https://github.com/mulan2022/dsh-kimi-mem) 的设计思路（仓库内不含 `dsh-go` 源码）。
- 远程编程工作台交互参考了 [T3 Code](https://github.com/pingdotgg/t3code)。
- 实时 WebGL 卡冈图雅光线追踪着色器参考了 [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) 与 [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine) 的 Schwarzschild 测地线积分思路。
- 完整第三方开源组件与许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [MIT License](LICENSE)。
