# Singula

**本地优先的全能型 AI 助手（Android & Web）** · **v0.2.0 · Android 8.0+** · [更新日志](CHANGELOG.md) · [English](README.en.md)

Singula 是一款无需自建后端的本地优先 AI 客户端，提供 Android 原生客户端与静态网页版。它将 **多模型本地陪伴与创作（Chat）**、**原生手机感知与自动化工具**、**远程编程工作台（Code）** 以及 **实时 WebGL 卡冈图雅深空美学** 融为一体。

所有对话、附件、记忆、日记与收藏均保存在你的设备本地，使用你自己的 API Key 直连各大服务商；远程编程通过电脑端 **Singula Gateway** 经端到端加密 **Singula Relay** 安全直连，无需公网 IP 或复杂网络配置。

> 提示：聊天、生图、附件识图、语音转写、Dream 记忆整理、日记与上下文压缩会将必要内容发送至你配置的 API 服务商并可能产生费用；本地优先指无第三方应用后端托管你的个人数据，不代表大模型在手机本地离线推理。

---

## 核心功能一览

### 一、Chat · 多模型对话、AI 创作与情感记忆

- **11 家主流模型服务商自由切换**
  - 内置 **DeepSeek、Claude、OpenAI / ChatGPT、Gemini、Kimi、GLM（智谱）、Qwen（通义千问）、腾讯混元（TokenHub）、Grok（xAI）**，以及 **自定义 OpenAI / Anthropic 兼容接口**；各平台 API Key 与模型列表独立保存。
  - 支持流式输出、思考过程折叠、联网搜索、多分支编辑与重发、Markdown、代码高亮、KaTeX 数学公式、Mermaid 图表、本地全文关键词搜索、Token/缓存用量统计，以及手动与自动上下文压缩（Compact）。
- **AI 绘画、参考图重绘与办公文件生成**
  - **多通道 AI 生图**：支持 **火山引擎 Seedream**（最多 10 张参考图）、**阿里云通义万相 Qwen-Image**（最多 3 张参考图）、**OpenAI GPT Image** 与 **Google Gemini（Nano Banana）**，可直接引用对话中的照片或上一张生成图继续创作。
  - **一键产出可下载成果**：AI 可按需生成 **Excel 表格（`.xlsx`）**、**Word 文档（`.docx`）** 与 **数据图表（折线图 / 柱状图 PNG）**。
  - **全能附件解析与文件库**：本地读取图片、PDF（文字提取 + 按需取页图）、DOCX、XLSX、CSV、Markdown、Python、TXT；支持通过「对话文件库」跨会话快速重新引用历史附件。
- **分层跨会话记忆、AI 日记与互动热力图**
  - **文件夹独立空间**：按文件夹彻底隔离对话、记忆库与日记空间，支持将对话跨文件夹迁移。
  - **分层记忆 + 夜间 Dream 整理**：支持常驻记忆、分节记忆、行为观察、实体卡片与 BM25 原文召回。
  - **AI 专属日记 & 年度亲密度热力图**：按日期统计真实互动轮次生成 GitHub 风格年度热力图；开启日记后，AI 会结合当天对话以第一人称写下专属日记卡片，按日历随时翻阅。
  - **回复收藏与请求快照**：星标收藏任意分支回答（支持一键跳回原对话高亮定位），并可选留档完整请求 JSON（自动剔除鉴权信息）。

### 二、Android 原生手机工具与感知能力

- **摄像头拍照识图（Camera2）**：经用户授权后，AI 可调用手机前置/后置摄像头实时拍照并结合视觉模型理解当前画面。
- **悬浮球聊天 & 原生语音转写**：在其他应用上方悬浮精简对话窗，长按使用原生麦克风录音并转写发送，双击展开完整回复与截图预览。
- **完全离线的屏幕 OCR 观察**：基于 Android ML Kit 离线中英文识别，检测屏幕文字显著变化后主动通知 AI，并支持 AI 按需调取整屏原图。
- **AI 自主 Heartbeat 唤醒 & 后台回复通知**：支持延迟一次、定点、间隔与每日定时唤醒；后台完成回复时自动推送系统通知。
- **系统快捷意图**：支持打开网页、地图、拨号、短信、邮件、闹钟、日历与系统分享。

### 三、Code · 手机端远程编程工作台（Singula Gateway + Relay）

- **五大 Coding Harness 统一接入**
  - 通过端到端加密 **Singula Relay**（基于 Paseo Relay `Noise_NK_25519_ChaChaPoly_SHA256`，无需公网 IP、无需配置 SSH）直连电脑上的 **Codex、Claude Code、Kimi Code、Antigravity、DSH**。
- **电脑端一键扫描与配对**
  - 运行 `.\gateway\start-singula.ps1`（macOS / Linux 运行 `./gateway/start-singula.sh`，或在 `gateway/` 目录运行 `npm run setup`），自动检测本机已安装并登录的 Harness、自动复制 `sgr1.` 配对码到剪贴板并启动服务。
- **Code 专属侧边栏 & 真正的多会话多开**
  - 侧边栏支持切换 Harness、按 **已打开活跃会话** 与 **项目文件夹** 折叠浏览和搜索历史会话、在任意文件夹一键新建会话。
  - 支持多会话后台并行无缝切换、侧栏或设置中手动关闭，以及在 **设置 → Code 与 Relay** 自定义 **空闲自动关闭时间**（30 分钟～24 小时或永不自动关闭）与安全断开 Relay 连接。
- **为触屏打磨的远程开发流**
  - 对话中随时切换模型、输入栏右侧 **「■ 暂停」** 一键打断模型插话、照片/文件快捷上传至项目目录（自动压缩 + 48 KB 分片流控）。
  - 侧边栏底部直达 **Git 改动（行内 Diff 审查，自动发现嵌套仓库）** 与 **项目文件浏览**，支持代码、图片、**离线 PDF 预览**，以及 **沙箱化 HTML / WebGL / 3D 实时交互预览** 与全屏查看；任务后台完成时弹出 Android 系统通知。

### 四、实时 WebGL 卡冈图雅深空界面与「UI 设置」

- 欢迎页搭载实时 WebGL Schwarzschild 引力透镜光线追踪黑洞，滑动页面可体验掠过事件视界的缓进视角。
- 在 **设置 → UI 设置** 中可自由切换 6 套星际预设，或自定义三色（主色调 / 高光色 / 冷光边）、吸积盘转速、倾角、光晕强度与尺寸；支持浅色 / 深色 / 跟随系统主题及中英双语切换。

---

## 快速上手

### 1. 安装 Android 客户端

1. 安装 `Singula-0.2.0.apk`（最低要求 Android 8.0 / API 26；同签名版本可直接覆盖安装保留全部本地数据）。
2. 打开 **设置 → 模型与 API** 填写你的服务商 API Key（并可按需配置生图通道）。
3. 在 **设置 → 聊天记忆** 开启跨会话记忆、夜间 Dream 与 AI 日记/热力图；在 **设置 → 手机工具** 按需开启摄像头、悬浮球、离线 OCR 与 Heartbeat；在 **设置 → UI 设置** 定制深空配色。

### 2. 一键连接远程编程（Code 模式）

在电脑上（需 Node.js 24+）运行：

```powershell
# Windows (PowerShell)
.\gateway\start-singula.ps1
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

脚本会自动检测本机已安装的 **Codex / Claude Code / Kimi Code / Antigravity / DSH**、生成并复制 `sgr1.` 配对码，随后启动 Gateway。打开手机端 Singula → 切换到 **Code** → 粘贴配对码点击「连接」即可开始使用。更多协议细节见 [gateway/README.md](gateway/README.md)。

---

## 本地开发与构建

需要 Node.js 22.12+（`gateway/` 需要 Node.js 24+）与 pnpm：

```sh
pnpm install
pnpm dev
```

打开 [http://localhost:8090](http://localhost:8090)。运行 `pnpm build` 构建静态网页到 `dist/`，`pnpm type` 和 `pnpm lint` 进行类型与代码检查。

在 Windows 上使用 JDK 21、Android SDK Platform 35 与 Android SDK Build Tools 构建 Android APK：

```powershell
./scripts/build-android.ps1 -Jdk 'C:/path/to/jdk' -BuildTools 'C:/path/to/build-tools' -AndroidJar 'C:/path/to/android-35/android.jar'
```

构建产物输出至 `build/Singula-0.2.0.apk`。

---

## 致谢、参考项目与许可

- 本项目最初基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 演进而来，与 DeepSeek 官方无隶属关系。
- 端到端加密 Relay 传输基于 [Paseo Relay](https://github.com/getpaseo/paseo)（Apache-2.0）。
- 远程编程工作台交互参考了 [T3 Code](https://github.com/pingdotgg/t3code)。
- 实时 WebGL 卡冈图雅光线追踪着色器参考了 [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) 与 [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine) 的 Schwarzschild 测地线积分思路。
- 第三方组件与开源许可说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [MIT License](LICENSE)。
