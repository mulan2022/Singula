# 代码地图 · Local DeepSeek

> **用途**：给改代码的人 / AI 一张指路图。查表 → 只打开 1–3 个文件 → 改完跑校验。
> **核对时间**：2026-11-20 · `package.json` 版本 0.1.14 · 分支 `android-local`（工作区有大量未提交改动，见 §9）

---

## 0. 怎么用这张图（给 AI agent 的硬规则）

1. **先查 §3 路由表**，只读那一格列出的文件。不要递归 `list` 全仓，不要用 grep 猜位置。
2. **超过 300 行的文件先看 §4 内部索引**，用 `offset` / `limit` 读那一段，不要整读。
3. 改完必跑 `pnpm type` + `pnpm lint`；动了 Android / 打包链再跑 `pnpm build`（和 `scripts/build-android.ps1`）。
4. 需求没在表里 → 说明它是新领域，先补这张图再动手，而不是全仓读一遍。

---

## 1. 一句话架构

一个**没有后端**的聊天客户端：React 单页应用（rspack 打包成静态 `dist/`）+ 一层很薄的 Android WebView 壳。
Android 聊天记录使用应用私有 SQLite，浏览器使用 IndexedDB。设置保存在 localStorage，手机工具使用 SharedPreferences。模型请求通过所选服务商发送。

```
  ┌─ android/  Java 壳（无 Gradle，javac + D8）────────────────────────┐
  │  MainActivity                                                      │
  │   ├ ChatWebView（单例，Activity 与悬浮窗之间搬移）── 加载 dist/     │
  │   └ AndroidModelGateway（只保存和读取加密的 Gateway 配对码）      │
  │  DshSshController / DshRemoteBootstrap（远端启动与端口转发）        │
  │  FloatingChatWindow / FloatingOrbView / ObservationButtonView      │
  │  ScreenCaptureService + ScreenObserver（OCR 采样）                  │
  │  HeartbeatJob（定时唤醒） / ProviderApi（原生代发 HTTPS）           │
  └──────────────────────┬─────────────────────────────────────────────┘
                         │ 6 个 JavascriptInterface ↑ ／ 8 个 window 事件 ↓
                         ▼
  src/main.tsx ──► src/app/App.tsx ──► src/components/…（React UI）
                         │                        ▲
                         ▼                        │ view.ts 派生视图（纯函数）
                 src/services/chat/store.ts ──────┘   ← 唯一状态机（zustand）
                         │
        ┌────────────────┼─────────────────┬──────────────────┐
        ▼                ▼                 ▼                  ▼
  chat/db.ts        memory.ts         services/api/*      i18n/zh.ts（源）
  SQLite / Web IDB  Dream / RCC       HTTP / SSE / 多服务商   ← localStorage（设置）
```

**产物链**：`src/` →（`pnpm build`）→ `dist/` →（`build-android.ps1`）→ APK 内的 `assets/web/` + `classes.dex` + OCR 模型。

**体量**：约 236 个源文件、3 万行（`src/` 占绝大部分，`android/` 13 个 Java 类共约 2.8k 行）。

---

## 2. 目录速查

| 目录 | 是什么 | 备注 |
| --- | --- | --- |
| `src/main.tsx` | 唯一入口：挂载 App、主题、KaTeX、安卓事件绑定 | 22 行 |
| `src/app/` | 应用外壳：布局装配、主题/平面、视口、欢迎页背景 | `App.tsx` 是唯一装配处 |
| `src/components/` | React UI，按功能分目录（base/ chatInput/ messages/ session/ sider/ settings/ search/ files/ markdown/ favorites/） | 组件 + 同名 `.module.css` |
| `src/services/chat/` | 业务核心：状态机、会话/分支、记忆、Dream、压缩、收藏、历史导入导出 | 最容易踩雷的区 |
| `src/services/api/` | 传输层：DeepSeek 原生接口、多服务商适配、SSE、客户端工具往返、请求留档 | |
| `src/services/` 其余 | 附件上传、语音、朗读、Markdown 解析、位置、下载、设置 | |
| `src/i18n/` | `zh.ts` 是源，`en.ts` 必须同键 | |
| `android/` | Java 壳 + 资源 + 清单；`src/local/deepseek/chat/` 下 13 个类（+ `ChatWebView.ExportFiles`、`HeartbeatJob.Bridge` 两个内部类） | 直接 javac + D8 |
| `scripts/` | 打包、OCR 依赖准备、浏览器回归测试 | |
| `docs/` | 功能说明书：`favorites.md`、`ocr-observation.md`（比 README 细） | 改这块前必读 |

---

## 3. 任务路由表（核心）

独立 Singula Code 状态栏、挖孔和键盘避让 → `singula-code/android/{MainActivity,CodeViewport}.java`。版本见 `singula-code/{android/AndroidManifest.xml,package.json}`，打包用 `singula-code/build.ps1`，回归见 `singula-code/tests/{browser.mjs,ViewportTest.java}`。

Gateway 代理检测、DSH 直连和线路识别 → `gateway/src/{network,setup,index,gateway,direct-link,ice-route,direct-worker,direct-host}.js`、`gateway/tests/{network,direct-link}.test.js`、`src/services/code/gatewayClient.ts`、`src/components/code/GatewayPanel.tsx`、`src/i18n/{zh,en}.ts`。

Code 断线恢复、重复消息和切换线路 → `gateway/src/{gateway,sessionLedger,continuity,conversationText,direct-link}.js`、`src/services/code/{sessionTimeline,sessionRecovery,gatewayClient}.ts`、`src/components/code/GatewayPanel.tsx`。回归见 `scripts/tests/code-session-recovery.mjs`、`gateway/tests/{continuity,direct-link}.test.js`。独立安装包版本见 `singula-code/package.json` 和 `singula-code/android/AndroidManifest.xml`。

Singula Code 手动线路与会话恢复 → gateway/src/{relay,direct-link,direct-host,gateway}.js、gateway/src/direct-link.d.ts、src/services/code/gatewayClient.ts、src/components/code/GatewayPanel.tsx、src/i18n/{zh,en}.ts、singula-code/src/{main.tsx,code.css}。测试见 gateway/tests/{direct-link,continuity}.test.js、scripts/tests/gateway-apk-download-browser.mjs 与 singula-code/tests/browser.mjs。

Code 对话点图加载和直连稳定性 → gateway/src/{gateway,workspace,tool-images,direct-link}.js、gateway/tests/{tool-images,direct-link}.test.js、src/services/code/{gatewayClient,toolActivity}.ts、src/components/code/{GatewayPanel,ToolActivity,WorkspaceImage}.tsx、src/i18n/{zh,en}.ts、singula-code/src/activity.css、singula-code/tests/activity.mjs。

Codex 本机 App Server 可选续聊 → gateway/src/codex-bridge.js、gateway/tests/external-sessions.test.js。手机任务动态和官方远程入口 → singula-code/src/main.tsx、singula-code/android/MainActivity.java、src/services/code/codeWorkspaceStore.ts，浏览器回归 scripts/tests/gateway-apk-download-browser.mjs。

Singula Code 外部会话跟踪、登录检测和接续 → gateway/src/gateway.js、gateway/src/external-sessions.js、gateway/src/codex-history.js、gateway/src/kimi-history.js、gateway/src/kimi-transcript.js、src/services/code/gatewayClient.ts、src/components/code/GatewayPanel.tsx、src/i18n/{zh,en}.ts，回归见 gateway/tests/external-sessions.test.js。

Gateway 的 Codex、Claude Code、Kimi、Antigravity、DSH 工具事件适配在 `gateway/src/{gateway,tool-activity}.js`，回归与隔离实测在 `gateway/tests/tool-activity.test.js`、`gateway/scripts/live-tools.mjs`，手机展示在 `src/services/code/{toolActivity,gatewayClient}.ts`、`src/components/code/ToolActivity.tsx`。仅对配对端传输显示数据，不改变模型历史和记忆。

独立 Code 对话中的工具详情、图片与补丁见 `src/components/code/{GatewayPanel,ToolActivity,WorkspaceImage}.tsx`、`src/services/code/{gatewayClient,toolActivity}.ts`、`singula-code/src/activity.css`、`singula-code/tests/activity.mjs`。OAR 事件经 `gateway/src/gateway.js` 转发。

独立 Code 的文件与改动查看（横向滚动、全屏、图片缩放）从 `src/components/code/GatewayPanel.tsx`、`WorkspaceImage.tsx` 进入，独立样式与返回键在 `singula-code/src/code.css`、`singula-code/android/MainActivity.java`，触屏回归见 `singula-code/tests/viewer.mjs`。

独立 Code 主题见 `singula-code/src/{main.tsx,code.css}`、`src/app/{theme,cosmos,global}.css`。在 `scripts/tests/gateway-apk-download-browser.mjs` 的独立版测试中设置 `SINGULA_TEST_THEME=light` 或 `dark`，检查实际按钮、表单和弹层对比度，见 `singula-code/tests/contrast.mjs`。

跨项目按需查询见 `gateway/src/{project-memory-mcp,ai-memory,gateway}.js`、`gateway/tests/{project-memory-mcp.test,continuity.test}.js`。OAR 的会话级 stdio MCP 单独返回只读结果，自动接续不搜索外部项目。

独立 Code 的 ai-memory 只读检索见 `gateway/src/ai-memory.js`、`gateway/src/{gateway,continuity,index}.js`、`gateway/tests/{ai-memory.test,continuity.test,helpers}.js`、`services/code/gatewayClient.ts`、`components/code/GatewayPanel.tsx`、`singula-code/README.md`。配对和记忆配置只放在 Gateway 本机的 .local 下。

跨 harness 接续和同目录记忆见 `gateway/src/continuity.js`、`gateway/src/gateway.js`（会话 620–950）、`services/code/gatewayClient.ts`、`components/code/GatewayPanel.tsx`（消息 732–1250、切换 1484、工具栏 2305）、`gateway/tests/continuity.test.js`。独立 Code 应用见 `singula-code/`，共用本仓的 CodeView、CodeSiderBody 和 Gateway。

### 3.1 视觉 / 布局 —— 「UI 层」

| 想改什么 | 打开 | 别碰 |
| --- | --- | --- |
| 整体骨架（侧栏 + 主区 + 浮层挂载） | `src/app/App.tsx` | 里面的 store 逻辑 |
| 主应用聊天界面 | `app/App.tsx`、`components/session/MobileHeader.tsx`、`components/sider/Sider.tsx` | 主应用只挂载聊天，`scripts/tests/code-tab-browser.mjs` 检查桌面、手机和悬浮窗 |
| 独立 Code 应用 | `singula-code/src/main.tsx`、`components/code/CodeView.tsx`、`components/sider/CodeSiderBody.tsx` | 共享源码，主应用不再加载这些组件 |
| OAR Gateway / harness 会话 / Relay | `gateway/`（Node 服务）、`services/code/gatewayClient.ts`、`relayPairing.ts`、`components/code/GatewayPanel.tsx`、`GatewayWsClient.java` | SSH 或 `wss://relay.paseo.sh` 受保护 E2EE；配对码只进 Keystore；无账号系统 |
| Code 标题、断线恢复和大文件 | `components/sider/CodeSiderBody.tsx`、`components/code/GatewayPanel.tsx`、`services/code/gatewayClient.ts`、`gateway/src/{gateway,relay,workspace,setup}.js` | [协议与复现方法](docs/code-gateway-reliability.md) · `scripts/tests/gateway-apk-download-browser.mjs` |
| Code 跨会话草稿、附件和发送确认 | `services/code/sessionComposers.ts`、`components/code/GatewayPanel.tsx`、`services/code/gatewayClient.ts`、`gateway/src/gateway.js` | `scripts/tests/gateway-switching.mjs` 由 `gateway-apk-download-browser.mjs` 在 `SINGULA_TEST_SWITCH=1` 下运行 |
| Chat / Code 同网发现 | `gateway/src/lan.js`、`android/src/local/deepseek/chat/{GatewayLanBridge,LanTransport}.java`、`src/services/code/lanSocket.ts` | UDP 47877 发现，短时 TCP 监听，复用配对加密通道。旧进程临时接入见 `gateway/src/lan-bridge.js`、`gateway/tests/lan-bridge.test.js`。联调见 `scripts/tests/lan-browser.mjs` |
| Chat / Code WebRTC 直连与中继心跳 | `gateway/src/{relay,direct-link,direct-host,direct-worker}.js`、`services/code/gatewayClient.ts` | `gateway/tests/{direct-link,relay}.test.js`，浏览器中途断开中继见 `SINGULA_TEST_ROUTE=detach` |
| 聊天配对 Gateway、推理强度与增量传输 | `ChatWebView.java`、`CodeSecrets.java`、`components/settings/ModelSettings.tsx`、`components/chatInput/ChatInput.tsx`、`services/api/{modelGateway,providerClient,gatewayModelRequest}.ts`、`services/code/gatewayClient.ts`、`gateway/src/{gateway,model-api,model-delta,model-blocks}.js` | [入口、协议与测试](docs/gateway-model-api.md) |
| 模型回复断线续传、工具轮次 | `gateway/src/{gateway,model-api,model-streams}.js`、`services/api/{gatewayModelRequest,streamRecovery,client}.ts`、`services/code/gatewayClient.ts`、`services/chat/{store,toolSearch}.ts`、`components/messages/AssistantMessage.tsx` | `gateway/tests/model-streams.test.js`、`scripts/tests/model-api-browser.mjs` |
| Gateway 一键启动及 CLIProxyAPI 联动 | `gateway/start-singula.cmd`、`gateway/src/{launch,setup,index,cliproxy}.js`、`gateway/src/cliproxy.py` | 电脑本地配置在 `gateway/.local/cliproxy.json`，测试见 `gateway/tests/{cliproxy,server}.test.js` |
| 旧版 SSH 与 Code WebView | `scripts/build-android.ps1` | 主应用排除旧原生类及 SSH 依赖，保留配对密钥的原有存储位置 |
| 配色 / 明暗 / 玻璃材质 | `src/app/theme.css`、`global.css`、`theme.ts:19`（`Surface='welcome'\|'session'\|'floating'`）、`theme.ts:81 setSurface` | 组件内部写死颜色 |
| 欢迎页背景 | `src/app/Cosmos.tsx` + `Cosmos.module.css` + `cosmos.css` | |
| 移动端视口 / 页面高度 | `src/app/viewport.ts`（`useIsMobile:11`、`useMobileViewport:46`） | |
| 侧边栏 | `sider/Sider.tsx:25`（桌面）/`:235`（`MobileSider`）/ `CollapsedSider.tsx` / `SessionItem.tsx` / `FolderSwitcher.tsx` + 各自 `.module.css` | |
| 会话区（顶栏 + 消息列表 + 输入栏） | `session/SessionView.tsx:62`（含 `ConversationUsage:20`）、`session/MobileHeader.tsx`、`session/OcrQuickControl.tsx` | |
| 消息气泡 | `messages/MessageList.tsx:38` → `UserMessage.tsx:21` / `AssistantMessage.tsx:32` | |
| 回复详情（思考 / 工具步骤 / 引用来源 / 正文折叠） | `messages/ReplyArea.tsx`（`StepItem:112` `ContentItem:167` `SearchRow:185` `ToolRow:264` `PageLink:279` `OpenRow:299` `FindRow:346` `ReadLinkRow:381`）+ `useReplyView.ts` | 数据结构在 `chat/view.ts`，纯函数，别在组件里重算 |
| 输入栏 / 草稿附件 / 语音 / 拖拽 | `chatInput/ChatInput.tsx:38`（外壳）/`:44`（内层 `Input`）、`DraftAttachments.tsx:14`、`VoiceButton.tsx:14`、`Spectrum.tsx`、`useVoiceInput.ts`、`DragMask.tsx:12` | |
| 弹层基座（菜单 / 选择器 / 模态 / 提示 / Tooltip 定位） | `base/Modal.tsx:13`、`Menu.tsx:16`、`Select.tsx:14`、`Toast.tsx:7`、`Tooltip.tsx:15`、`anchored.ts:85 useAnchoredPosition` / `:203 useDismiss` | |
| 设置面板 | `settings/SettingsDialog.tsx:54` → `SettingsContent:222`（页面栈）、`SettingsHome:112`（首页）、`SettingsList.tsx`（共用列表和条目）、`SettingCell:701`、`HistoryBackup:675` | |
| 模型 / 服务商表单 | `settings/ModelSettings.tsx:36`（聊天 `:62`、采样 `:86`、生图 `:247`、Gateway `:382`、服务商 `:445`）、`ApiKeyField.tsx`、`useApiKeyForm.ts` | |
| 手机工具设置（捕获 / OCR / 心跳） | `settings/PhoneToolsSettings.tsx`（含 `OcrSettingsPanel`）、`PhoneToolsSettings.module.css`、`CapturePreview.tsx` | |
| 浏览和复用聊天文件 | `sider/Sider.tsx` 顶部入口 → `chatInput/ChatInput.tsx` → `chatInput/ChatFilesDialog.tsx` | |
| 后台接收回复引导 | `settings/BackgroundReplyGuide.tsx` 在 `App.tsx` 首次启动时显示，之后从 `PhoneToolsSettings.tsx` 打开。通知状态和应用信息通过 `phoneBridge.ts` → `PhoneToolsBridge.java` 获取。测试见 `scripts/tests/code-tab-browser.mjs dist`。 | |
| 聊天记忆面板 | `settings/ChatMemorySettings.tsx:316`（`MemorySource:38`、`EditMemory:71`、`SemanticRecall:146`、`RecallPreview:270`）、`DreamSessionPicker.tsx` | |
| 收藏界面 | `favorites/FavoritesDialog.tsx:16`、`RequestCaptureView.tsx:8` | |
| 搜索结果 / 来源卡片 | `search/SearchPanel.tsx:9`、`SourceCard.tsx:14`、`SiteLogo.tsx:9/31`、`HoverCard.tsx:16`、`CitationLink.tsx:10` | |
| Markdown / 代码 / 公式 / 图表 / 图标 | `markdown/Markdown.tsx:14`、`MarkdownAstRenderer.tsx:215`、`CodeBlock.tsx:73`、`MathFormula.tsx:49/61`、`MermaidDiagram.tsx:7`、`base/icons.tsx`、`markdown/markdown.css` | |

**UI 层三条约定**
- CSS Modules：部分组件同目录带一份**手写的** `X.module.css.d.ts`（不是生成的）。**已有该声明的，新增 class 必须同步**，否则 `pnpm type` 报错；没有该文件的（如 `Spectrum.module.css`、`ReadingBars.module.css`）不用补。
- 文案一律走 `useTranslate()`；新增 key 同时加 `i18n/zh.ts` + `i18n/en.ts`。
- 颜色/间距优先用 `theme.css` 的变量；`Surface` 变化由 `App.tsx:71` 统一驱动。

### 3.2 对话状态 / 消息流转 —— 「架构层」

| 想改什么 | 打开 |
| --- | --- |
| 会话列表、发送、重生成、编辑、分支、切换文件夹 | `chat/store.ts`（1726 行，索引见 §4） |
| 消息数据结构（`Session` / `UserMessage` / `AssistantMessage` / `ReplyBlock` / `RccSnapshot`） | `chat/types.ts` |
| 内容块 → 请求消息 / 流事件 → 内容块 | `chat/reply.ts`（`applyEvent:74`、`toRequestMessages:365`、`getContextRounds:294`、`canContinueReply:174`） |
| 内容块 → 界面视图（步骤、引用编号、来源列表） | `chat/view.ts:176 buildReplyView`（纯函数） |
| 多版本 / 重生成分支 | `chat/branches.ts`（`getVisibleMessages:18`、`buildMessageVersions:59`、`appendBranch:96`、`selectVersion:123`） |
| 上下文压缩（手动 / 自动） | `chat/compact.ts`（`summarizeConversation:23`、`compactContext:82`）+ `chat/prompts/compact.md` |
| 模板类回复（余额不足等） | `chat/describe.ts:19` |
| 会话内关键词搜索 | `chat/searchConversations.ts:32` |
| 用量统计 | `chat/tokenUsage.ts`、`SessionView` 的 `ConversationUsage` |
| 历史 ZIP 导入导出 | `chat/backup.ts` → `chat/history/*`（`format.ts` 定义协议，`toArchive`/`toLocal` 转换，`zipReader`/`zipWriter` 读写，`schema.ts` 校验），说明见 `history/README.md` |

### 3.3 请求 / 服务商 / 工具

Code Mode → `src/services/chat/{codeMode,codeWorker,toolSearch,sandbox,store}.ts`、`src/services/settings.ts`、`chat/folderStorage.ts`、`components/{settings/PhoneToolsSettings,messages/ToolActivityTray}.tsx`、`i18n/{zh,en}.ts`。Worker 打包见 `rspack.config.ts`、`package.json`、`ChatWebView.java`，回归见 `scripts/tests/{tool-search,request-capture-tools,request-capture-providers}.mjs`。

普通聊天按需加载工具 → `src/services/chat/toolSearch.ts`（本轮目录、检索与下一轮注册）、`chat/store.ts`、`api/{providerClient,claudeToolChanges,toolStep}.ts`。开关见 `services/settings.ts`、`chat/folderStorage.ts`、`components/settings/PhoneToolsSettings.tsx`，进度见 `components/messages/ToolActivityTray.tsx` 和 `i18n/{zh,en}.ts`。回归见 `scripts/tests/{tool-search,request-capture-tools,request-capture-providers}.mjs`。

手机沙箱与分文件夹联网开关 → `sandbox-android/`（独立签名服务、镜像与测试）、`android/AndroidManifest.xml`、`scripts/build-android.ps1`、`ChatWebView.java` / `SandboxBridge.java`、`PhoneToolsBridge.java`、`services/api/phoneBridge.ts`、`services/chat/{sandbox,chatFileTools,store}.ts`（runReply 工具注册、附件回传）、`components/settings/PhoneToolsSettings.tsx`、`components/messages/ToolActivityTray.tsx`、`i18n/{zh,en}.ts`。回归见 `scripts/tests/request-capture-tools.mjs`、`sandbox-android/test.py`。

HTML 交互运行 → `components/files/FilePreview.tsx`、`components/chatInput/DraftAttachments.tsx`、`services/chat/htmlPlayer.ts`、`ChatWebView.java` / `HtmlPlayerBridge.java` / `HtmlPlayerActivity.java`、`android/AndroidManifest.xml`。聊天页只展示静态 HTML。原件按块转交独立窗口，小游戏样例在 `scripts/tests/fixtures/Singula-Orbit.html`。

沙箱冷启动 → `SandboxBridge.java`、`MainActivity.java`、`sandbox-android/src/WakeActivity.java`。失败去重和本地诊断 → `services/chat/{sandbox,sandboxDiagnostics,store,db}.ts`、`services/api/providerClient.ts`、`components/settings/PhoneToolsSettings.tsx`。兼容接口的失败重放测试见 `scripts/tests/request-capture-providers.mjs`。

工作区附件 → `services/chat/drafts.ts` 分类、`reply.ts` 目录、`workspaceFiles.ts` 和 `chatFileTools.ts` 按需读、`db.ts` / `historyNative.ts` 按范围取原件、`HistoryBridge.java` / `WorkspaceVideo.java` 抽帧。文档阅读器见 `components/files/{FilePreview,WordView}.tsx`。生图时保存 `afterBlock`，在 `chat/view.ts` 与 `messages/AssistantMessage.tsx` 按顺序展示。


| 想改什么 | 打开 |
| --- | --- |
| 加一家服务商 | `api/providers.ts:1`（表）+ `api/providerClient.ts:387 streamProviderMessage`（协议适配）+ `rspack.config.ts:10`（dev 代理）；能力判定在 `providers.ts:48-59` |
| 聊天推理强度和摘要 | `api/providers.ts` 的 `reasoningOptions` 和 `chatReasoning` 决定模型档位与默认值。`components/chatInput/ChatInput.tsx` 写入文件夹的服务商配置，`chat/store.ts` 传给 `api/providerClient.ts` 的 `reasoningFields` 和 `readCompatibleStream`。末帧摘要与正文顺序见 `chat/view.ts`。模拟请求和浏览器回归见 `scripts/tests/request-capture-providers.mjs`、`provider-reasoning.mjs`。 |
| DeepSeek 原生接口（chats / files） | `api/client.ts`（`request:72`、`uploadFile:115`、`streamMessage:191`） |
| SSE 解析 | `api/sse.ts`、`api/parseEvent.ts:195` |
| 等待首包、生成中断、空回复 | `api/client.ts` 的 `openStream` 和 `readModelEvents`、`api/providerClient.ts`、`chat/store.ts` 的 `finishReply`、`chat/describe.ts`、`components/messages/AssistantMessage.tsx`。回归见 `scripts/tests/reply-streams.mjs`，由 `request-capture-providers.mjs` 调用。 |
| 客户端工具往返（跑工具再续请求） | `api/toolStep.ts:58 streamClientTools` |
| 请求发送通道（浏览器 fetch vs APK 原生转发） | `api/providerTransport.ts` |
| 聊天生图服务商与配置 | `api/{imageProviders,imageGeneration,gatewayModelRequest}.ts`、`gateway/src/model-api.js`、`settings.ts` 的 `readImageProfile`、`components/settings/ModelSettings.tsx` 的 `ImageModelSettings` |
| 错误分类 / 重试判定 | `api/errors.ts` |
| 请求留档（收藏用的原始 JSON） | `api/requestCapture.ts` + `chat/requestJournal.ts` + `db.ts` 的 `requestJournals`/`requestPayloads` |
| 内置联网搜索 / 读链接 | `api/webSearch.ts`、`store.ts:71 serverTools`、类型在 `api/types.ts` |
| 手机工具（截图 / 观察 / 心跳 / 打开系统界面） | `chat/phoneTools.ts`（提示词 `PHONE_PROMPT:61`、工具定义 `createPhoneTools:165`；工具名 `screen_get_images:10`、`phone_capture:30`、`phone_heartbeat:33`、`phone_screen_observe:39`、`phone_open_url/map/dial/sms/email/alarm/calendar/share:47-58`） |
| 语音识别 / 朗读 | Android `VoiceSession.java` → `ChatWebView.java` → `components/chatInput/{useVoiceInput,useFloatingVoice,nativeSpeech}.ts`。DeepSeek 转写及朗读见 `api/speech.ts`、`speech/recorder.ts`、`speech/readAloud.ts` |
| 附件上传 / 校验 / 配额 | `attachments.ts`（`MAX_SIZE_MB` 等常量在顶部）、`chat/localAttachments.ts`、`chat/pdfAttachments.ts`、`uploadExts.ts`（986 行白名单） |

### 3.4 记忆 / Dream / 召回

Dream 独立 API 选择与文件夹配置见 `src/services/{settings,chat/dreamModel,chat/dreamScheduler,chat/folderStorage,chat/phoneTransfer}.ts`、`src/components/settings/DreamSessionPicker.tsx`。模型复用已配置的服务商地址、鉴权和工具协议。

Dream 多轮只读工具、分段查阅、查后更新与限额见 `src/services/chat/dreamAgent.ts`、`src/services/api/toolStep.ts`、`scripts/tests/dream-library.mjs` 和 `scripts/tests/dream-agent-browser.mjs`。提取与合并均先给当前文件夹的实体名和别名目录，按需通过 mem_entity 查卡，整批校验通过后才写入。

Dream 增量合并、实体按需查询及观察衰退见 `src/services/chat/{dream,memory,memoryPrompts,memoryTools,importKimiVault,folderStorage}.ts` 和 `scripts/tests/dream-library.mjs`。聊天只带实体名称与 mem_entity 查询入口。实体正文由模型主动读取。

语义召回（BM25 / RAG）见 `gateway/src/{recall,embedding,gateway}.js`、`gateway/src/embedding.py`、`src/services/code/gatewayClient.ts`、`chat/{semanticRecall,embeddingClient,memory,memoryTools,chatFileTools,store}.ts` 和 `settings/ChatMemorySettings.tsx`。Gateway 在 .local 中保存向量索引，聊天原件由 db.ts 管理。配置与验证见 `docs/semantic-recall.md`、`gateway/tests/recall.test.js`、`scripts/tests/semantic-recall*.mjs`。

| 想改什么 | 打开 |
| --- | --- |
| 记忆库结构、注入帧、RCC 抓取 | `chat/memory.ts`（`SECTION_KEYS:13`、`readMemory:66`、`captureRcc:109`、`buildChatMemoryFrame:118`） |
| 记忆相关提示词（中文常量） | `chat/memoryPrompts.ts` |
| Dream 的提示词（Markdown 文件，打包时按 asset/source 内联） | `chat/prompts/dream-extract-chat.md`、`dream-merge.md`、`compact.md` |
| Dream 执行 / 调度 | `chat/dream.ts`（`isDreamDue:23`、`runDream:265`）、`chat/dreamScheduler.ts` |
| 夜间日记、亲密度热力图 | `chat/diary.ts`、`settings/DiaryCalendar.tsx`、`messages/DiaryCard.tsx`，由 `chat/heartbeat.ts` 分派夜间唤醒 |
| 聊天模型按需查日记 | `chat/diaryTools.ts`，由 `chat/store.ts` 注册只读的 `diary_search` 工具 |
| 关键词召回 / RCC 补丁 | `chat/recall.ts`（`createTurnRecall`、`tokenize`、`rankPatch`、`buildRecentRecall`、`findRccPatch`）。每轮只复用本次读取，测试见 `scripts/tests/turn-recall.mjs`。 |
| 给模型用的记忆工具、原文搜索与上下文读取 | `chat/memoryTools.ts`（工具定义与执行）、`chat/memoryTranscript.ts`（原文与消息窗口） |
| 记忆来源标注清洗 | `chat/memorySources.ts` |

### 3.5 设置 / 持久化

旧手机开热点同时连接 Wi-Fi → Android `TransferRoute.java` 识别热点地址，`PhoneTransfer.java` 选择监听地址和接收端局域网路由，`PhoneTransfer.tsx` 可切换网络。

Chat 扫码换机 → `components/settings/PhoneTransfer.tsx`、`services/chat/phoneTransfer.ts`、`store.ts` 的 `withPhoneTransfer`、`db.ts` 的 `transferHistory`、Android `PhoneTransfer.java`、`TransferLink.java`、`ChatWebView.java`、`MainActivity.java` 和 `HistoryBridge.java`。测试见 `scripts/tests/history-sqlite.mjs`、`scripts/tests/TransferLinkTest.java`。

| 想改什么 | 打开 |
| --- | --- |
| 设置项（Key、模型、语言、主题、音色、思考、搜索、压缩阈值） | `services/settings.ts`、`services/apiCredentials.ts`。同一服务商和地址的密钥全局共享，旧文件夹优先使用原值直至手动保存新密钥。模型与推理选项仍按文件夹保存。测试见 `scripts/tests/shared-credentials.mjs` |
| 新增设置项的标准动作 | ①`settings.ts` 加字段 + `KEYS` 条目 + `setXxx` ②`folderStorage` 已自动按 folder 隔离 ③UI 加在 `SettingsDialog` 对应分节 |
| 文件夹作用域存储 | `chat/folderStorage.ts`（`readFolderValue:42`、`writeFolderValue:50`、`migrateLegacyFolderStorage:63`） |
| IndexedDB 表 / 版本迁移 | `chat/db.ts`（`DB_VERSION=15`，表：`folders` `sessions` `sessionSummaries` `files` `sessionsStaging` `filesStaging` `requestJournals` `requestPayloads` `favorites` `favoriteSnapshots` `diaries`） |
| Android 聊天主库、迁移、快照 | `chat/historyStorage.ts`（事务、旧库迁移）、`chat/historyNative.ts`（分块与桥接）、`chat/folderStorage.ts`（记忆与活动文件夹）、`HistoryBridge.java`、`HistoryVault.java`、`HistoryDatabase.java`、`AndroidHistoryDatabase.java`、`HistoryFiles.java`。见 `docs/local-history-recovery.md` 和 `scripts/tests/history-sqlite.mjs`。 |
| 草稿（按文件夹 + 会话） | `chat/drafts.ts` |

### 3.6 Android 壳 / 桥

| 想改什么 | 打开 |
| --- | --- |
| WebView 宿主、CSP、本地资源拦截、JS 接口注册 | `android/src/local/deepseek/chat/ChatWebView.java`（接口注册 `:66-70`，CSP `:29-31`，本地内容 `LocalContent`） |
| Activity、权限、insets、悬浮/观察入口、返回键 | `MainActivity.java` |
| 后台生成 / 锁屏时接收 | `chat/store.ts` 的 `streamReply` → `ChatWebView.ReplyTransfer` → `ReplyTransferService.java`。仅保护用户发起的流，最后一条回复保存后停止服务。心跳和观察任务单独管理。测试见 `scripts/tests/history-sqlite.mjs` 和 `request-capture-providers.mjs`。 |
| Android 系统返回手势 / 返回键 | `MainActivity.navigateBack` → `window.singulaBack`（`src/components/base/androidBack.ts`），浮层用 `useAndroidBackLayer`，`src/app/App.tsx` 处理会话返回首页。用 `SINGULA_TEST_BACK=1` 跑 `scripts/tests/dream-agent-browser.mjs dist`，另见 `favorites-browser.mjs`。 |
| 聊天选图与文件多选 | `src/components/chatInput/ChatInput.tsx` 的相册和回形针 → `MainActivity.java` 的 `openFileChooser` / `fileChooserResult`。仅 `image/*` 优先打开系统照片选择器或图库，混合附件走文档选择器。 |
| 悬浮聊天窗 / 悬浮球 / 观察按钮 | `FloatingChatWindow.java`、`FloatingOrbView.java`、`ObservationButtonView.java` |
| Android 语音输入 | `VoiceSession.java` 优先调用 `SystemSpeech.java`，服务不可用且当前文件夹有 DeepSeek 密钥时用 `VoiceRecording.java` 录音转写。`FloatingChatWindow.java` 等待松手，`MainActivity.java` 处理输入框。测试见 `scripts/tests/code-tab-browser.mjs dist` 调用的 `android-voice.mjs`。 |
| 手机工具开关与系统 Intent | `PhoneToolsBridge.java`（`state():188`、`setEnabled:217`、`startCapture:241`、`runIntent:404`、`buildIntent:344`） |
| 屏幕共享取帧 | `ScreenCaptureService.java`（`keepLatestFrame:248`、`frameStatus:333`） |
| OCR 采样循环 / 文字门槛 / 差分 | `ScreenObserver.java`（`tick:117`）、`OcrTextGate.java`（`cleanLine:36`、`key:69`、`misread:146`）、`OcrFrameBuffer.java`（`changedLine:105`） |
| 单张相机照片（前置 / 后置） | `PhoneCamera.java`、`PhoneToolsBridge.java`、`src/services/chat/phoneTools.ts` |
| 定时唤醒（JobScheduler + Alarm） | `HeartbeatJob.java`（`configure:88`、`nextTime:160`、`enqueue:178`、`armLocalWakeup:256`） |
| 原生代发 HTTPS（绕 CORS） | `ProviderApi.java:77 prepare` / `:93 cancel`，Web 侧拦截 `/_provider_api/{id}` |
| 导出到本机文件 | `ChatWebView.ExportFiles.begin/append/chooseDestination/cancel` |

**Android 三条约定**
- **无 Gradle**：`scripts/build-android.ps1` 直接 `aapt2` → `javac --release 8` → `D8` → `zipalign` → `apksigner`。所以 Java 只能是 **Java 8 语法**（无 `var`、无 `record`、无 `switch` 表达式、无 `List.of`）。
- **WebView 是单例**：`ChatWebView.current` 在 Activity 与悬浮窗之间搬移（`detachWebView`），共享同一份 JS 状态；改界面时注意 `App.tsx` 的 `floating` 分支会隐藏 sider / 搜索面板，`SessionView` 收到 `compact`。
- **CSP 只有 `'self'` + `api.deepseek.com` + `wss://relay.paseo.sh`**：新增其他外部域名必须走 `AndroidProviderApi` 原生转发，或同步改 CSP。

### 3.7 构建 / 测试

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | rspack dev server，`127.0.0.1:8090`，服务商代理表在 `rspack.config.ts:122` |
| `pnpm build` | 产出 `dist/`（`scripts/build-web.mjs`） |
| `pnpm type` / `pnpm lint` / `pnpm format` | tsc / oxlint / oxfmt |
| `scripts/build-android.ps1 -Jdk … -BuildTools … -AndroidJar …` | 出 APK，内部会调 `prepare-ocr.ps1` 和 `pnpm build` |
| GitHub Releases | 核对 `package.json`、`android/AndroidManifest.xml`、`CHANGELOG.md`、`README.md` 和 `README.zh-CN.md`。APK 和配套 Gateway ZIP 作为发布附件上传，不提交 `build/` 或 `gateway/.local/`。 |
| `scripts/prepare-ocr.ps1` | 按固定版本 + SHA-256 下载 OCR AAR/模型到被忽略的 `build/ocr/`（首次需网络，可 `-Proxy`） |
| `scripts/test-ocr.ps1 -Jdk …` | 纯 Java 单测（`scripts/tests/OcrFrameBufferTest.java`、`OcrTextGateTest.java`） |
| `node scripts/tests/*-browser.mjs dist` | 浏览器回归（需先 `pnpm build`）：`favorites-browser` `folders-browser` `ocr-controls-browser` `floating-ball-browser` `request-capture-{tools,providers,continuation}`；纯 Node 的：`favorite-branches.mjs`、`folder-storage.mjs` |

---

## 4. 大文件内部索引

### `src/services/chat/store.ts`（1726 行，唯一状态机）

| 行 | 内容 |
| --- | --- |
| `:58-79` | 常量：`SYSTEM_PROMPT`、`WEB_SEARCH_HINT`、`SAFETY_CHECK`、`serverTools()` |
| `:86-124` | `ChatState` 形状 + `useChatStore` 初始化 |
| `:128-209` | 内部工具：`sortSessions`、`getSession`、`getStreamController`、会话缓存淘汰 `trimSessionCache` |
| `:209-283` | 写入路径：`updateSession`、`updateReply`、`persist`（会话落盘 + 摘要） |
| `:290` | `bindChatPersistence` 页面级持久化绑定 |
| `:355` | `initChat` 启动装载 |
| `:406` | `ensureSessionLoaded` 惰性加载 |
| `:474-627` | 文件夹：`switchFolderData` / `switchFolder` / `createFolder` / `renameFolder` / `removeFolder` |
| `:629` | `replaceHistory`（导入替换） |
| `:688-733` | `newChat` / `selectSession` / `finishMessageJump` / `jumpToSavedReply` / `renameSession` |
| `:762-828` | `removeSession` / `removeSessionData` / `stopReply` |
| `:830` | `compactSession` |
| `:879` | **`sendMessage`**（入口） |
| `:961-1070` | `regenerateReply` / `editMessage` / `selectMessageVersion` / `continueReply` / `retryUpload` |
| `:1105-1315` | 文件与请求装配：`saveServerIds`、`ensureServerId`、`refreshRequest`、`prepareFiles`、`collectServerFileIds`、`reuploadInvalidatedFiles`、`waitForRetry` |
| `:1531` / `:1549` | **`streamReply`** 管理 Android 后台服务，**`runReply`** 组装请求、注入记忆、执行工具往返和保存回复 |
| `:1632` | `notifyFloatingReply`（推给悬浮窗） |
| `:1654` | `runScheduledHeartbeat`（心跳 / OCR 唤醒共用的执行入口） |

### `src/components/settings/SettingsDialog.tsx`
`openSettings()` 打开列表，传入 `models` 可直达聊天模型。新增分类时同步更新 `settingsDialogState.ts` 的 `SettingsSection`、`sections`、`SettingsHome` 和 `SettingsContent`。返回时恢复上级滚动位置，Android 系统返回与 Esc 共用 `Modal.onBack`。回归测试见 `scripts/tests/dream-agent-browser.mjs` 和 `model-api-browser.mjs`。

### `src/components/messages/ReplyArea.tsx`（379 行）
思考/工具时间线按 `Step` 类型分派渲染：`StepItem:112` 是分派器，其余 `*Row` 各管一种步骤（搜索/打开/查找/读链接），`ContentItem:167` 管正文与引用角标。数据形状来自 `chat/view.ts`。

### `android/…/PhoneToolsBridge.java`（398 行）
`:66-141` 文件夹隔离的 SharedPreferences（`prefs(context, folderId)`）；`:186+` 是一整组 `@JavascriptInterface`：`state` `setFolder` `deleteFolder` `setEnabled` `startCapture` `stopCapture` `captureFrame` `captureStatus` `configureOcr` `configureHeartbeat` `requestNotifications` `runIntent` + 观察相关（`pendingObservation` `observationBatch` `observationImage` `completeObservation`）。

### `android/…/ScreenObserver.java`（230 行）
`start:47/50` → `tick:117`（取帧 → OCR → 门槛 → 组批）→ `pending:199`（给 Web 拉取）→ `image:226`（按 id 给图）→ `complete:231`。OCR 参数从 SharedPreferences 读（`setting:79`）。

---

## 5. 一次发送的完整链路（照着这条线定位 bug）

1. **输入** `ChatInput`（`chatInput/ChatInput.tsx:44`）写草稿 → `drafts.ts`
2. **提交** `store.ts:879 sendMessage` → `drafts.prepareDraftMessage` 取草稿与附件
3. **加载历史** `getVisibleMessages`（`branches.ts:18`）→ 取当前分支
4. **装配上下文** `reply.ts:365 toRequestMessages`；压缩后走 `compact.ts:82 compactContext`
5. **记忆注入** `memory.ts:118 buildChatMemoryFrame`（RCC 来自 `captureRcc`，召回来 `recall.ts`）；注入结果按会话冻结，后续轮次复用快照
6. **附件** 工作区文件只进目录，跳过上传、内联和重传。小图与历史附件仍使用 `store.ts prepareFiles` → `attachments.ts` 上传 / `localAttachments.ts` 内联，file_id 失效时 `reuploadInvalidatedFiles` 补传重试。
7. **发请求** DeepSeek 走 `api/client.ts:191 streamMessage`，其他服务商走 `api/providerClient.ts:387`；通道统一是 `providerTransport.ts`（APK 内 → `AndroidProviderApi`）
8. **流式回包** `api/sse.ts` + `parseEvent.ts:195` → `reply.ts:74 applyEvent` 逐块写入 `AssistantMessage.blocks`
9. **工具往返** `api/toolStep.ts:58`；手机工具执行在 `chat/phoneTools.ts:165`（真机动作落到 `PhoneToolsBridge.runIntent`）
10. **落盘** `store.ts persist` → `db.ts saveSession` → `historyStorage.ts runHistory`。发送前写入问题、附件和摘要，流式回复每 5 秒尝试保存变化。失败进 `sessionSaveErrors`，切换文件夹和覆盖前用 `flushBeforeReset` 检查。
11. **渲染** 订阅 `useChatStore` → `view.ts:176 buildReplyView` → `ReplyArea`
12. **旁路** 悬浮窗 `store.ts:1632 notifyFloatingReply`；请求留档 `requestJournal.ts`（收藏用）

**心跳 / OCR 唤醒**是同一条链的第 2–11 步，入口换成 `store.ts:1654 runScheduledHeartbeat`（`heartbeat.ts` 和 `screenObservation.ts` 分别把原生事件接进来）。

---

## 6. 桥契约（改一边必须改另一边）

**Web → 原生**（`ChatWebView.java:66-70` 注册）

| 全局对象 | 方法 | Web 侧调用方 |
| --- | --- | --- |
| `AndroidProviderApi` | `prepare(url, method, headers, body) → id`、`cancel(id)` | `api/providerTransport.ts` |
| `AndroidPhoneTools` | `state` `setFolder` `deleteFolder` `setEnabled` `startCapture` `stopCapture` `captureFrame` `captureStatus` `configureOcr` `configureHeartbeat` `requestNotifications` `runIntent` `pendingObservation` `observationBatch` `observationImage` `completeObservation` | `api/phoneBridge.ts`、`chat/phoneTools.ts`、`chat/screenObservation.ts` |
| `AndroidHeartbeat` | `isHeadless` `pending` `complete(id,status,result)` | `chat/heartbeat.ts` |
| `AndroidLocalFiles` | `begin` `append` `chooseDestination(name,type)` `cancel` | `services/download.ts` |
| `AndroidFloatingChat` | `active` `open` `notifyReply(session,run,text,current)` `focusInput(bool)` | `app/App.tsx`、`store.ts notifyFloatingReply` |

**原生 → Web**（`window.dispatchEvent`）

| 事件 | detail | 接收方 |
| --- | --- | --- |
| `android-screen-observation` | — | `chat/screenObservation.ts:59` |
| `android-floating-chat` | `'open' \| 'closed' \| 'denied' \| 'unavailable'` | `App.tsx:74` |
| `android-floating-session` | sessionId | `App.tsx:88` |
| `android-observation-action` | `'start' \| 'stop'` | `App.tsx:94` |
| `android-heartbeat` | — | `chat/heartbeat.ts:31` |
| `android-intent-result` | `{id, error}` | `ChatWebView.notifyIntentResult` → 工具结果 |
| `android-capture-preview` | — | `settings/CapturePreview.tsx:6` |

Web 侧的类型声明分散在各调用文件顶部的 `declare global { interface Window }`（例：`providerTransport.ts:1`）。

---

## 7. 不变量与坑

1. **IndexedDB 版本号 `DB_VERSION=15`**：加表/索引必须递增并在 `upgrade` 里迁移，用户数据不能清。
2. **设置与内容分层**。设置由 `folderStorage` 按文件夹管理。Android 主页面的原生接口失效时停止读写，禁止退回 WebView 旧库。浏览器沿用 IndexedDB v15。
3. **记忆注入按会话冻结**：已发送的历史前缀不能被新记忆改写（README 有明确承诺），不要"顺手在渲染时重读记忆"。
4. **i18n 单向源**：`TranslationKey = keyof typeof zh`，`en.ts` 缺 key 会在类型上暴露；中文注释 ≠ 界面文案。
5. **CSS Modules 类型是手写的**：带 `X.module.css.d.ts` 的组件，新增/改名 class 必须同步那份声明（它不会自动生成）。
6. **import 写 `.js`**：源码是 `.ts/.tsx`，但 import 路径用 `.js`（`rspack.config.ts:63` 的 extensionAlias）。
7. **无默认导出**：除 `rspack.config.ts` 外一律具名导出。
8. **Java 8 语法上限**（见 §3.6）。
9. **aapt2 不吃非 ASCII 路径**：构建脚本先把 `res`/清单复制到临时目录，别把资源逻辑挪到脚本外。
10. **浏览器回归测试要先 `pnpm build`**：测试跑的是 `dist/`。
11. **OCR 构建依赖外部下载**：`build/ocr/` 被忽略，CI/新机器首次需网络；失败先跑 `scripts/prepare-ocr.ps1`。
12. **前端只在 `127.0.0.1:8090` 有服务商代理**：换端口或换域名会把 dev 联调打断（判断在 `api/providerTransport.ts:15-17`，代理表在 `rspack.config.ts:10`）。

---

## 8. 数据落点一览

| 数据 | 位置 | 读写入口 |
| --- | --- | --- |
| 文件夹、会话、消息、附件、日记 | Android SQLite / Web IndexedDB 的 `folders`、`sessions`、`sessionSummaries`、`files`、`diaries` | `chat/db.ts`、`chat/historyStorage.ts` |
| 收藏、快照、请求留档 | 同一事务层的 `favorites` / `favoriteSnapshots` / `requestJournals` / `requestPayloads` | `chat/favorites.ts`、`api/requestCapture.ts` |
| 历史导入暂存 | `sessionsStaging` / `filesStaging`，空归档不能触发清空 | `db.ts addStagingSession` → `commitStaging` |
| 记忆库、活动文件夹 | Android 以两份带校验的私有文件为准，Web 使用 localStorage | `folderStorage.ts`、`HistoryFiles.java` |
| Android 本机快照 | `no_backup/singula-history-recovery/`，轮换两份自动快照，独立保留最近一次重要操作前的快照 | `HistoryVault.java`、`HistoryFiles.java` |
| 设置、Key、模型、语言、主题 | localStorage（密钥、语言、主题全局，模型按文件夹） | `services/settings.ts`、`services/apiCredentials.ts` |
| 未发送草稿 | 当前页面内存 | `chat/drafts.ts` |
| 手机工具开关、OCR 参数、心跳计划 | Android `SharedPreferences`（按文件夹哈希命名） | `PhoneToolsBridge.prefs` |

---

## 9. 当前未提交改动（WIP 区，动手前先确认）

工作区有 60+ 个已改文件和一批未跟踪文件，正在做的五条线：

| 线 | 主要文件 |
| --- | --- |
| 收藏 + 请求留档 | `chat/favorites.ts` `favoriteSnapshot.ts` `favoriteTypes.ts` `api/requestCapture.ts` `chat/requestJournal.ts` `components/favorites/*` `docs/favorites.md` |
| 多文件夹 | `chat/folderStorage.ts` `components/sider/FolderSwitcher.*` `scripts/tests/folders-browser.mjs` |
| OCR 观察 + 悬浮球 | `android/…/ScreenObserver.java` `OcrTextGate.java` `OcrFrameBuffer.java` `FloatingOrbView.java` `ObservationButtonView.java` `chat/screenObservation.ts` `chat/observationControl.ts` `settings/PhoneToolsSettings.tsx` `docs/ocr-observation.md` `scripts/prepare-ocr.ps1` |
| 欢迎页视觉 | `app/Cosmos.tsx` `cosmos.css` |
| 多服务商 | `api/providerClient.ts` `api/providers.ts` `api/webSearch.ts` |

> 判断"谁在改什么"最快的方式：`git status --short` 看已改文件，`git diff --stat` 看规模。同一文件两人同时改就会互相覆盖。

---

## 10. 并行分工的防火墙（建议）

| 区域 | 归属 | 允许改 | 不建议 |
| --- | --- | --- | --- |
| UI / 视觉 | Claude | `src/components/**`（含 `.module.css` + `.d.ts`）、`src/app/*.css`、`i18n` 文案 | `services/chat/store.ts` 内部逻辑、`services/api/**` |
| 架构 / 数据 / 原生 | Kimi | `src/services/**`、`src/app/App.tsx` 的装配、`android/**`、`scripts/**` | 组件内部样式细节 |

**交界文件**（改动前先在群里说一声）：`chat/store.ts`（UI 只消费其导出）、`chat/view.ts`、`chat/types.ts`、`i18n/zh.ts`、`components/settings/SettingsDialog.tsx`、`app/App.tsx`。
