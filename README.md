# Singula

**本地优先的全能型 AI 助手（Android & Web）** · **v0.2.0 · Android 8.0 及以上** · [更新日志](CHANGELOG.md) · [English](README.en.md)

Singula 是一款无需自建后端的本地优先 AI 应用，提供 Android 原生封装客户端与静态网页版。集成**多模型对话**、**按文件夹隔离的跨会话记忆**、**原生手机工具（悬浮球 / 离线 OCR / Heartbeat 唤醒）**、**远程编程工作台（Codex / Claude Code / Kimi / Antigravity）**以及**实时 WebGL 卡冈图雅深空界面**。

所有对话、附件、收藏与聊天记忆均保存在当前设备，使用你自己的 API Key 直连所选服务商；远程编程通过本机 **Singula Gateway** 与端到端加密 Relay / SSH 连接你的电脑。

> 提示：聊天、附件、语音、Dream 整理、对话压缩与识图会把所需内容发送给对应 API 服务商并可能产生费用；本地保存不代表大模型在手机本地推理。

## v0.2.0 核心特性

- **实时 WebGL 卡冈图雅深空首页与「UI 设置」**：首页采用深空纯黑背景与 Schwarzschild 引力透镜光线追踪黑洞，滑动可体验掠过黑洞的缓进视角；在 **设置 → UI 设置** 中可自由切换 6 套星际预设、自定义三色（主色调 / 高光色 / 冷光边）及转速、倾角、光晕与尺寸。
- **远程编程工作台（Code + Singula Gateway）**：
  - 支持连接电脑端的 **Codex、Claude Code、Kimi、Antigravity**，支持 **Singula Relay（端到端加密，无需公网 IP）** 与 **SSH** 两种通道。
  - 支持历史会话加载与筛选、项目文件浏览/预览/上传、**Git 改动（Diff）实时审查**、**多活跃会话无缝切换**、常用快捷指令芯片，以及任务后台完成时的 **Android 系统弹窗通知**。
- **多模型本地优先对话**：支持 DeepSeek、Claude、OpenAI、Gemini、Kimi、GLM、Qwen 及自定义兼容接口；支持流式回复、多分支、编辑重发、Markdown、代码高亮、KaTeX 公式、Mermaid、关键词本地搜索、收藏快照、Token 用量统计与手动/自动上下文压缩。
- **分层跨会话记忆与文件夹隔离**：支持常驻记忆、分节记忆、行为观察、实体卡片、原文召回（BM25）与夜间自动 Dream 整理；支持将对话跨文件夹移动并自动隔离记忆空间。
- **Android 原生手机工具**：
  - **悬浮球聊天**：在其他应用上方悬浮精简对话窗口。
  - **离线 OCR 屏幕观察**：基于 ML Kit 离线中英文识别，按变化阈值通知 AI。
  - **AI 自主 Heartbeat 唤醒**：支持延迟、定点、间隔与每日定时唤醒。
  - **系统快捷操作**：打开网页、地图、拨号、短信、邮件、闹钟、日历与分享。

## 在 Android 上使用

1. 安装 `Singula-0.2.0.apk`（最低要求 Android 8.0 / API 26；同签名版本可直接覆盖安装保留本地数据）。
2. 在 **设置 → 模型与 API** 中配置服务商与 API Key，并可在 **设置 → UI 设置** 定制深空配色。
3. 跨会话记忆在 **设置 → 聊天记忆** 管理；悬浮球、OCR 与 Heartbeat 在 **设置 → 手机工具** 按需开启。
4. 远程编程时，在电脑上进入 `gateway/` 目录运行 `npm start` 与 `npm run pair`，将生成的 `sgr1.` 配对码粘贴到手机端 **Code → Singula Relay** 即可直连。

## 本地开发与构建

需要 Node.js 22.12+（Gateway 需要 Node.js 24+）和 pnpm：

```sh
pnpm install
pnpm dev
```

打开 [http://localhost:8090](http://localhost:8090)。运行 `pnpm build` 构建静态文件到 `dist/`，`pnpm type` 和 `pnpm lint` 检查源码。

在 Windows 上可使用 JDK 21、Android SDK Platform 35 与 Android SDK Build Tools 构建 Android APK：

```powershell
./scripts/build-android.ps1 -Jdk 'C:/path/to/jdk' -BuildTools 'C:/path/to/build-tools' -AndroidJar 'C:/path/to/android-35/android.jar'
```

安装包输出到 `build/Singula-0.2.0.apk`。

## 致谢、参考仓库与许可

- 本项目最初基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 演进而来，与 DeepSeek 官方无隶属关系。
- 端到端加密 Relay 传输使用 [Paseo Relay](https://github.com/getpaseo/paseo)（Apache-2.0）。
- 远程编程工作流交互（Git Diff 审查、多会话切换、完成通知）参考了 [T3 Code](https://github.com/pingdotgg/t3code)。
- 实时 WebGL 卡冈图雅光线追踪着色器参考了 [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) 与 [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine) 的 Schwarzschild 测地线积分思路。
- 更多第三方组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，项目开源许可见 [MIT License](LICENSE)。
