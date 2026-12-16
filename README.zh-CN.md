<div align="center">

<img src="docs/assets/hero-singula.gif" alt="Singula — 掌上 AI 编程指挥台与原生 Android 全能 AI 伴侣" width="100%" />

<br/>

[![Release](https://img.shields.io/badge/最新版本-v0.2.4-f59e0b?style=flat-square)](https://github.com/mulan2022/Singula/releases/latest)
[![Platform](https://img.shields.io/badge/平台-Android%208.0%2B%20%7C%20Web-38bdf8?style=flat-square)](#-快速上手)
[![Harnesses](https://img.shields.io/badge/统一编程%20Harness-5%20大引擎-a78bfa?style=flat-square)](#-code--一部手机统一五大编程-harness)
[![Providers](https://img.shields.io/badge/内置模型服务商-11%20家-22c55e?style=flat-square)](#-可折叠工具活动条与-30-项内置工具)
[![Security](https://img.shields.io/badge/Relay-端到端加密%20Noise__NK__25519-f59e0b?style=flat-square)](#-免配置端到端加密-relay-架构)
[![License](https://img.shields.io/badge/License-MIT-cbd5e1?style=flat-square)](LICENSE)

<h3>
  <a href="README.md">English</a> · 简体中文 · <a href="CHANGELOG.md">更新日志</a>
</h3>

**[下载 Android 安装包](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-0.2.4.apk)** · [下载电脑端 Gateway](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-Gateway-for-0.2.4.zip)

<p>
  <strong>Singula</strong> 是一款<strong>本地优先、无需自建后端的全能型 AI 客户端</strong>（Android 原生 &amp; 静态 Web）。<br/>
  它将<strong>电脑端五大 Coding Harness 统一装进手机</strong>（端到端加密直连），同时又是一位真正“长在手机上”的<strong>原生 AI 伴侣</strong>——支持悬浮球、离线 ML Kit 屏幕 OCR 观察、Camera2 实时拍照识图、自主 Heartbeat 唤醒、分层 Dream 记忆、AI 日记与亲密度热力图，以及实时 WebGL 卡冈图雅深空美学界面。
</p>

<p>
  <a href="#-code--一部手机统一五大编程-harness">Code 远程工作台</a> •
  <a href="#-chat--真正长在手机上的原生-ai-伴侣">Chat 与原生手机能力</a> •
  <a href="#-快速上手">快速上手</a> •
  <a href="#-本地开发与构建">源码构建</a>
</p>

</div>

---

## 为什么选择 Singula？

市面上的手机 AI 客户端大多只是简陋的 API 套壳，而手机远程写代码又常常让你在小小的 SSH 终端里眯眼敲命令。**Singula 把这两件事彻底重做了一遍：**

| 核心维度 | 常见手机 Chat / SSH 工具 | Singula |
|---|---|---|
| **手机端远程编程** | 原始命令行或被锁定在单一厂商 CLI | **一部手机统一驾驭 Claude Code / Codex / Kimi Code / Antigravity / DSH**，支持真多开、随时「■ 暂停」插话、行内 Git Diff 与沙箱 HTML/3D 预览 |
| **内网穿透与连接** | 需要公网 IP、VPN、DDNS 或复杂的 SSH 端口转发 | **一条命令生成 `sgr1.` 配对码**，经 **Paseo 盲中继 Relay**（`Noise_NK_25519_ChaChaPoly_SHA256`）端到端加密直连 |
| **原生手机感知** | 手动复制粘贴、手动截屏上传 | **全局悬浮球** + **100% 离线 ML Kit OCR 屏幕观察** + AI 按需调取整屏截图 + **Camera2 实时拍照识图** |
| **主动性与长期记忆** | 关掉 App 就失忆，只能被动问答 | **AI 自主 Heartbeat 定时唤醒推送** + **文件夹隔离分层记忆**、夜间 **Dream** 整理、BM25 原文召回、**AI 第一人称日记 & 年度亲密度热力图** |
| **隐私与数据主权** | 依赖第三方云端后端托管聊天与密钥 | **本地优先、零应用后端**——所有对话、记忆、日记、附件与 API Key 均保存在你的设备本地 |

> **说明**：聊天、联网搜索、生图、语音转写、Dream 记忆整理、日记与上下文压缩会将必要内容直接发送至你配置的 API 服务商并可能产生费用；“本地优先”指无任何第三方应用后端托管你的个人数据，不代表大模型在手机本地离线推理。

---

## ⌘ Code · 一部手机统一五大编程 Harness

把电脑上装好的所有编程 Agent 统一收进一个为触屏打磨的移动工作台——随时切换 Harness、多会话后台并行、随时打断插话、直接审查 Git Diff 并在手机上全屏把玩交互式 HTML / WebGL / 3D 预览。

<div align="center">
  <img src="docs/assets/demo-code-workbench.gif" alt="Singula Code 统一五大编程 Harness 手机工作台演示" width="100%" />
</div>

- **五大 Coding Harness 统一接入**：自动检测电脑上已安装并登录的 **Claude Code、Codex、Kimi Code、Antigravity、DSH**，手机侧边栏一键切换。
- **Code 专属侧边栏 & 真正的多会话多开**：顶部集中管理已打开的活跃会话（支持单点 `×` 即时关闭或全部关闭），下方按项目文件夹折叠浏览与搜索历史会话，任意目录一键开新窗口；可在 **设置 → Code 与 Relay** 自定义 **空闲自动关闭时间**（30 分钟～24 小时或永不关闭）与安全断开。
- **为触屏打磨的实时操控流**：对话中随时切换模型、输入栏右侧 **「■ 暂停」** 一键打断模型插话纠偏、手机相册与文件快捷上传至项目目录（自动压缩 + 48 KB 分片流控）。
- **行内 Git Diff & 沙箱化实时预览**：侧边栏直达 **Git 改动审查**（自动发现嵌套 Git 仓库）与 **项目文件浏览**，支持代码高亮、图片、**离线 PDF 预览**，以及 **沙箱化 HTML / WebGL / 3D 交互预览**与全屏查看；任务在后台完成时自动推送 Android 系统通知。

### 🔒 免配置端到端加密 Relay 架构

<div align="center">
  <img src="docs/assets/architecture-relay.svg" alt="Singula 端到端加密 Relay 架构图" width="100%" />
</div>

只需在电脑上运行一条启动脚本，**Singula Gateway** 会自动扫描本机 Harness、把 `sgr1.` 配对码复制到剪贴板，并通过出站加密隧道接入 **Singula Relay**（`Noise_NK_25519_ChaChaPoly_SHA256`）。中继服务器全程只能看到密文，无需公网 IP、无需端口映射、无需折腾 SSH。

---

## ✦ Chat · 真正“长在手机上”的原生 AI 伴侣

### 🫧 全局悬浮球 · 离线 OCR 屏幕观察 · 按需整屏截图

<div align="center">
  <img src="docs/assets/demo-orb-ocr-screen.gif" alt="悬浮球、离线 ML Kit OCR 与按需整屏截图演示" width="100%" />
</div>

- **跨应用全局悬浮球**：悬浮在浏览器、阅读器或聊天软件上方随时唤出精简对话窗；长按调用原生麦克风录音并转写发送，双击展开完整回复与截图预览。
- **100% 离线的 Android ML Kit 屏幕 OCR 观察**：完全在手机本地离线识别中英文屏幕文字，仅在页面内容发生显著变化时才主动通知 AI，拒绝无脑持续上传截图。
- **AI 按需调取整屏原图（`capture_screen`）**：遇到图表、报错界面或复杂图文布局时，AI 可按需抓取完整屏幕画面精准理解。

---

### ⚡ 可折叠工具活动条与 30 项内置工具

<div align="center">
  <img src="docs/assets/demo-tool-tray.gif" alt="可折叠工具活动条与 30 项内置工具演示" width="100%" />
</div>

- **透明可折叠的工具调用状态**：AI 执行联网搜索、读写记忆、AI 生图、生成 Excel/Word/图表或调用手机硬件时，气泡顶部以小图标灰字实时展示当前步骤，干完自动折叠成清爽摘要，随时可点开回看。
- **内置 11 家主流模型服务商**：开箱支持 **DeepSeek、Claude、OpenAI / ChatGPT、Gemini、Kimi、GLM（智谱）、Qwen（通义千问）、腾讯混元（TokenHub）、Grok（xAI）** 以及 **自定义 OpenAI / Anthropic 兼容接口**；各平台 Key 独立保存，支持流式输出、思考过程折叠、多分支重发、Markdown、KaTeX 公式、Mermaid 图表、全文搜索、Token/缓存统计与手动/自动上下文压缩（Compact）。
- **4 大 AI 生图通道 + 办公成果一键生成**：支持 **火山引擎 Seedream**（最多 10 张参考图）、**阿里云通义万相 Qwen-Image**（最多 3 张参考图）、**OpenAI GPT Image** 与 **Google Gemini（Nano Banana）**；还可直接产出可下载的 **Excel（`.xlsx`）**、**Word（`.docx`）** 与 **数据图表 PNG**。
- **全能本地附件解析与跨会话文件库**：本地读取图片、PDF（文字提取 + 按需取页图）、DOCX、XLSX、CSV、Markdown、Python、TXT，并支持通过「对话文件库」跨会话随时重新引用历史附件。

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

- **文件夹彻底隔离空间**：每个文件夹拥有独立的对话列表、记忆库与日记时间线，支持对话跨文件夹无缝迁移。
- **四层记忆体系 + 夜间 Dream 整理**：融合 **常驻记忆（Pinned）**、**分节记忆**、**行为观察**、**实体卡片** 与 **BM25 原文精准召回（`mem_search` / `mem_fetch`）**，并在夜间自动通过 Dream 整理沉淀。
- **AI 专属日记 & 年度亲密度热力图**：按日期统计真实互动轮次生成 GitHub 风格年度热力图；开启日记后，AI 会结合当天聊过的内容以第一人称写下专属日记卡片，按日历随时翻阅。
- **回复星标收藏 & 脱敏请求快照**：支持收藏任意分支回答（一键跳回原对话高亮定位），并可选留档完整请求 JSON（自动剔除鉴权信息）。

---

### 🌌 实时 WebGL 卡冈图雅深空界面

- **实时 Schwarzschild 引力透镜光线追踪**：欢迎页搭载实时 WebGL 黑洞渲染，滑动页面即可体验掠过事件视界的缓进视角。
- **高度可定制的「UI 设置」**：内置 6 套星际主题预设，支持自定义三色（主色调 / 高光色 / 冷光边）、吸积盘转速、倾角、光晕强度与尺寸，以及浅色 / 深色 / 跟随系统与中英双语即时切换。

---

## 🚀 快速上手

### 1. 安装 Android 客户端

1. 下载 **[`Singula-0.2.4.apk`](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-0.2.4.apk)**，支持 Android 8.0 及以上版本。升级前请导出重要对话，给 SQLite 迁移和本机快照预留空间。直接覆盖安装，卸载或清除应用数据会同时删除本机快照。
2. 打开 **设置 → 模型与 API** 填写你的服务商 API Key（并按需配置 AI 生图通道）。
3. 按需开启特色能力：
   - **设置 → 聊天记忆**：开启跨会话分层记忆、夜间 Dream、AI 日记与热力图；
   - **设置 → 手机工具**：按需开启摄像头、悬浮球、离线 OCR 观察与 Heartbeat；
   - **设置 → UI 设置**：定制你的专属深空黑洞配色。

### 2. 一条命令连上电脑端远程编程（Code 模式）

在电脑上安装 **Node.js 24+**，解压 [Gateway 压缩包](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-Gateway-for-0.2.4.zip) 或克隆此仓库。在包含 `gateway/` 的目录打开终端。

升级时请先等任务结束，停止旧 Gateway，保留 `gateway/.local/`，在原目录更新文件后用下方命令重新启动。Code 经加密中转完成配对后，先尝试局域网直连，再借助 STUN 尝试跨网直连。直连失败时自动回到中转。启动前设置 `SINGULA_P2P=lan` 可关闭外部 STUN 探测，`SINGULA_P2P=off` 可仅使用中转。

```powershell
# Windows（PowerShell 或命令提示符）
.\gateway\start-singula.cmd
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

脚本会自动检测本机已安装的 **Claude Code / Codex / Kimi Code / Antigravity / DSH**，启动 Gateway 与加密 Relay，然后显示 `sgr1.` 配对码，并在系统支持时复制到剪贴板。打开手机端 Singula → 切换到 **Code** → 粘贴配对码 → 点击 **「连接」**。更多协议与部署细节见 [gateway/README.md](gateway/README.md)。

---

## 🛠️ 本地开发与构建

需要 **Node.js 22.12+**（`gateway/` 需要 **Node.js 24+**）与 **pnpm**：

```sh
pnpm install
pnpm dev
```

打开 [http://localhost:8090](http://localhost:8090)。常用命令：
- `pnpm build` — 构建静态网页至 `dist/`
- `pnpm type` / `pnpm lint` — TypeScript 类型检查与 Oxlint 检查
- `cd gateway && npm test` — 运行 Singula Gateway 与 Relay 单元测试

在 Windows 上使用 JDK 21、Android SDK Platform 35 与 Build Tools 构建 Android APK：

```powershell
./scripts/build-android.ps1 `
  -Jdk 'C:/path/to/jdk' `
  -BuildTools 'C:/path/to/build-tools' `
  -AndroidJar 'C:/path/to/android-35/android.jar'
```

构建产物输出至 `build/Singula-0.2.4.apk`。

---

## 🙏 致谢、参考项目与许可

- 本项目最初基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）演进而来，与 DeepSeek 官方无隶属关系。
- 统一编程 Agent 运行时接口基于 [Open Agent Runtime (`@botiverse/oar`)](https://github.com/botiverse/oar)（Apache-2.0）。
- 端到端加密 Relay 传输基于 [Paseo Relay](https://github.com/getpaseo/paseo)（Apache-2.0）。
- DSH 兼容接入用户本机已安装的 `dsh` CLI 与会话日志格式，分层记忆与 Dream 整理架构亦参考了 DSH（`dsh-go`）与 [dsh-kimi-mem](https://github.com/mulan2022/dsh-kimi-mem) 的设计思路（仓库内不含 `dsh-go` 源码）。
- 远程编程工作台交互参考了 [T3 Code](https://github.com/pingdotgg/t3code)。
- 实时 WebGL 卡冈图雅光线追踪着色器参考了 [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) 与 [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine) 的 Schwarzschild 测地线积分思路。
- 完整第三方开源组件与许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [MIT License](LICENSE)。
