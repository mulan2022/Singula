<div align="center">

# Singula

**用 Singula Chat 在手机上直连模型 API。需要本地运行代码时加装手机沙箱，需要远程使用电脑时再连接 Gateway。**

[English](README.md) · **简体中文** · [Singula Code 文档](singula-code/README.md) · [模型隧道文档](docs/gateway-model-api.md) · [图文 RAG 文档](docs/semantic-recall.md)

[![Platform](https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white)](https://github.com/mulan2022/Singula/releases)
[![Gateway](https://img.shields.io/badge/Gateway-Node.js%2024%2B-339933?logo=nodedotjs&logoColor=white)](gateway/)
[![Encryption](https://img.shields.io/badge/E2EE-Noise__NK__25519-0F766E)](docs/gateway-model-api.md)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[**下载最新 APK (GitHub Releases)**](https://github.com/mulan2022/Singula/releases)

</div>

---

## 选哪些安装包？

**只聊天，下载 [Singula-0.2.7.apk](https://github.com/mulan2022/Singula/releases/download/v0.2.7/Singula-0.2.7.apk) 即可。** 文件预览、交互式 HTML 和直连模型 API 都不需要沙箱或电脑。

| 组件 | 定位 | 形态 / 路径 |
| :--- | :--- | :--- |
| **Singula Code** `v0.1.12` | 手机端统一编程工作台，随时接管电脑上的 5 大 AI Coding Harness | 独立 Android App（`local.singula.code`）· [`singula-code/`](singula-code/) |
| **Singula Chat** `v0.2.7` | 原生 AI 伴侣：多厂商 API + 电脑订阅额度直连 + 图文 RAG + 悬浮球 / OCR / 相机 / 日记 | 独立 Android App（`local.deepseek.chat`）· [`src/`](src/) |
| **[Singula 手机沙箱](https://github.com/mulan2022/Singula/releases/download/v0.2.7/Singula-Sandbox-0.1.3.apk)（可选）** `v0.1.3` | 在手机本地运行 Python、Node.js 和 Shell，按对话保留工作文件，无需 Gateway | Android 11+、ARM64 · [使用与构建说明](sandbox-android/) |
| **Singula Gateway** | 电脑端端到端加密中枢，无需公网 IP，一套配对同时驱动 Code 与 Chat | 本机 Node.js 24+ 服务 · [`gateway/`](gateway/) |

**已有 Singula Chat 的用户**请先把重要对话另存到应用外，再直接覆盖安装。首次迁移时保持应用打开。卸载或清除数据也会删除本机快照。[升级与恢复说明](docs/local-history-recovery.md)

> **双开共存**：Singula Code 与 Singula Chat 使用不同包名与独立桌面图标，可同时装在同一部手机上，共用同一台电脑的 Singula Gateway。

---

## Singula Code · 手机统御五大编程助手

<p align="center">
  <img src="docs/assets/code-bento-zh.svg" alt="Singula Code — 一部手机统御五大编程 Harness" width="100%" />
</p>

| Harness | 接入方式与核心能力 |
| :---: | :--- |
| <img src="docs/assets/icons/codex.svg" width="28" height="28" alt="Codex" /> | **OpenAI Codex**（CLI & Windows App Server）— 同步电脑本地会话，5 秒实时追踪进度，支持顶栏一键切换 CLI / App Server。 |
| <img src="docs/assets/icons/claude.svg" width="28" height="28" alt="Claude Code" /> | **Anthropic Claude Code** — 多会话并发、生成中随时「■ 暂停」纠偏、额度查询，支持一键跳转官方 [Claude Remote Control](https://code.claude.com/docs/en/remote-control)。 |
| <img src="docs/assets/icons/antigravity.svg" width="28" height="28" alt="Antigravity" /> | **Google Antigravity (`agy`)** — 自动发现本机模型与日志，Windows 自动沿用系统代理，内置 [Antigravity Remote Control](https://antigravity.google/docs/remote-control) 入口。 |
| <img src="docs/assets/icons/kimi.svg" width="28" height="28" alt="Kimi Code" /> | **Kimi Code** — 经 OAR 实时回传有序工具调用、补丁与文件变更，支持跨助手分支接续。 |
| <img src="docs/assets/icons/dsh.svg" width="28" height="28" alt="DSH" /> | **DeepSeek Harness (`dsh`)** — 原生解析本机 `dsh` CLI 会话日志，与其他四大 Harness 协同工作。 |

- **同会话中途换助手**：随时从 Codex 切到 Claude / Antigravity / Kimi / DSH，自动携带最近 32K 上下文接续干活。
- **线路随时切**：顶部菜单一键切换 **自动（局域网 → WebRTC P2P → 加密中继） / 仅局域网 / 仅中继**。
- **高效移动审阅**：有序工具时间线、红绿 Git Diff、按需原图双指缩放、全屏 HTML/PDF 预览，以及内置 `ai-memory` 跨项目记忆与 MCP。

### 与同类工具（如 Orca）相比

| 维度 | Singula Code | 同类桌面优先方案（如 Orca 等） |
| :--- | :--- | :--- |
| **上手门槛** | **免注册、免登录**，扫码就能用 | 通常需要账号登录或先配置托管工作区 |
| **已有会话** | **自动发现电脑已有的会话**，原目录直接续聊，不用重新组织项目 | 偏向在工具内新建项目 / Worktree 重新编排任务 |
| **交互设计** | **手机优先**，所有交互围绕手机单手操作设计（可滑 Diff、按需原图缩放、顶栏切线路） | 桌面端为主，手机端偏向监控与审批伴侣 |
| **安装包体积** | **足够轻量**，独立 Android 安装包仅 **1.89 MB** | 手机安装包约 **127 MB** |
| **项目记忆与接续** | 随时换助手接着干（32K 上下文接续），且内置**跨助手统一项目记忆管理**（项目备注 + 本地 `ai-memory` 长期知识与跨项目检索） | 支持切换 Agent 接续对话，但缺少类似 `ai-memory` 的跨助手项目统一记忆管理 |

---

## Singula Gateway · 一台电脑中枢，双向加密赋能

- **零配置端到端加密**：手机扫码配对即连，无需公网 IP 或端口映射；中继节点仅透传 `Noise_NK_25519_ChaChaPoly_SHA256` 密文。
- **Chat 订阅额度直连 & 生图隧道**：可随 Gateway 联动本机 CLIProxyAPI，把你在电脑上登录的 **Codex / Antigravity / Claude / Gemini / Kimi** 订阅额度与生图模型（`codex/gpt-image-2`、`antigravity/gemini-3.1-flash-image`、`antigravity/gemini-nano-banana-3`）安全透传给手机端 Chat，并采用 SHA-256 `modelDelta` 增量同步省流量（详见 [gateway-model-api.md](docs/gateway-model-api.md)）。
- **本机多模态图文 RAG**：自动在电脑端运行 `EmbeddingGemma 2`（768 维），为聊天文本、随手拍原图与 AI 生图建立本地向量索引，不写明文、手机端毫秒语义召回（详见 [semantic-recall.md](docs/semantic-recall.md)）。

---

## Singula Chat · 随身原生 AI 伴侣

- **全厂商 + 订阅通道**：原生支持 11 家云端 API 与自定义 OpenAI 兼容端点，连上 Gateway 后直接调用电脑端订阅模型与生图模型；支持 `Temperature / Top P / Top K` 精细调节与安全截断保留已输出内容。
- **长时记忆 + 图文 RAG + AI 日记**：自动 Dream 整理记忆库（支持实体合并与 30 天衰减）、跨会话图文语义召回、每日 AI 日记与亲密度热力图；支持导入 ChatGPT / Claude / Kimi 历史记录。
- **具身感知**：Android 悬浮球与后台常驻、离线 ML Kit OCR 读屏观察、Camera2 主动拍照、Heartbeat 定时主动关怀，以及让 AI 随时重读聊天文件与历史原图的工具集。

---

## 快速开始

1. **用手机聊天**。安装 Chat，在「设置 → 模型与 API」选择服务商并配置 API Key。直连模式需要网络，无需配对电脑。
2. **可选，运行本地脚本**。从[同一版本发布页](https://github.com/mulan2022/Singula/releases/tag/v0.2.7)加装沙箱，打开一次，回到 Chat 的「设置 → 手机工具」开启「手机沙箱」并点「本机自检」。选择支持工具调用的模型。脚本输出会交给模型，沙箱联网默认关闭，按文件夹单独开启。
3. **可选，连接电脑**。使用 Singula Code、电脑订阅通道或向量检索时，在电脑安装 Node.js 24+，运行 `gateway/start-singula.cmd` 或 `bash gateway/start-singula.sh`，按提示配对。

### 本地构建

```powershell
# 1. 安装依赖
npm install

# 2. 打包 Singula Chat APK（先设 ANDROID_HOME 与 JAVA_HOME）
powershell -ExecutionPolicy Bypass -File .\scripts\build-android.ps1

# 3. 打包独立 Singula Code APK
powershell -ExecutionPolicy Bypass -File .\singula-code\build.ps1
```

---

## 目录速览与致谢

- `src/` + `android/` — Singula Chat 前端与原生 Android 外壳
- `singula-code/` — 独立打包的 Singula Code 前端入口与 Android 工程
- `gateway/` — 电脑端 Singula Gateway（OAR、Noise 加密、CLIProxyAPI 联动、`EmbeddingGemma 2` RAG）

本项目采用 [MIT License](LICENSE) 开源；引用的上游项目与品牌图标归属见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。与 DeepSeek、OpenAI、Anthropic、Google、Moonshot AI 无官方隶属关系。
