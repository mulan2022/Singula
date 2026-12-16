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
  │   └ CodeWebView（独立无 JS 桥，经 SSH 显示远端 DSH Web）           │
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

### 3.1 视觉 / 布局 —— 「UI 层」

| 想改什么 | 打开 | 别碰 |
| --- | --- | --- |
| 整体骨架（侧栏 + 主区 + 浮层挂载） | `src/app/App.tsx` | 里面的 store 逻辑 |
| Chat / Code 分区与 SSH 配置 | `components/code/CodeView.tsx`、`services/code/androidCode.ts` | 密钥不进 localStorage；原生状态事件 `android-code-state` |
| 远端 DSH / SSH 传输与 Code WebView | `MainActivity.java`、`DshSshController.java`、`DshRemoteBootstrap.java`、`CodeWebView.java`、`CodeSecrets.java` | 不改 ChatWebView 的本地资源/CSP 边界 |
| OAR Gateway / harness 会话 / Relay | `gateway/`（Node 服务）、`services/code/gatewayClient.ts`、`relayPairing.ts`、`components/code/GatewayPanel.tsx`、`GatewayWsClient.java` | SSH 或 `wss://relay.paseo.sh` 受保护 E2EE；配对码只进 Keystore；无账号系统 |
| Code 标题、断线恢复和大文件 | `components/sider/CodeSiderBody.tsx`、`components/code/GatewayPanel.tsx`、`services/code/gatewayClient.ts`、`gateway/src/{gateway,relay,workspace,setup}.js` | [协议与复现方法](docs/code-gateway-reliability.md) · `scripts/tests/gateway-apk-download-browser.mjs` |
| Code 局域网和 P2P | `gateway/src/direct-link.js`（手机和主机共用）、`direct-link.d.ts`、`direct-host.js`、`direct-worker.js`、`services/code/gatewayClient.ts` | WebRTC 走现有配对信令，`gateway/tests/direct-link.test.js` 覆盖切换和去重 |
| SSH / WebSocket 依赖 | `scripts/ssh-dependencies.json`、`prepare-ssh.ps1` | 固定版本与 SHA-256；JAR 进入 `$libraryJars` |
| 配色 / 明暗 / 玻璃材质 | `src/app/theme.css`、`global.css`、`theme.ts:19`（`Surface='welcome'\|'session'\|'floating'`）、`theme.ts:81 setSurface` | 组件内部写死颜色 |
| 欢迎页背景 | `src/app/Cosmos.tsx` + `Cosmos.module.css` + `cosmos.css` | |
| 移动端视口 / 页面高度 | `src/app/viewport.ts`（`useIsMobile:11`、`useMobileViewport:46`） | |
| 侧边栏 | `sider/Sider.tsx:25`（桌面）/`:235`（`MobileSider`）/ `CollapsedSider.tsx` / `SessionItem.tsx` / `FolderSwitcher.tsx` + 各自 `.module.css` | |
| 会话区（顶栏 + 消息列表 + 输入栏） | `session/SessionView.tsx:62`（含 `ConversationUsage:20`）、`session/MobileHeader.tsx`、`session/OcrQuickControl.tsx` | |
| 消息气泡 | `messages/MessageList.tsx:38` → `UserMessage.tsx:21` / `AssistantMessage.tsx:32` | |
| 回复详情（思考 / 工具步骤 / 引用来源 / 正文折叠） | `messages/ReplyArea.tsx`（`StepItem:112` `ContentItem:167` `SearchRow:185` `ToolRow:264` `PageLink:279` `OpenRow:299` `FindRow:346` `ReadLinkRow:381`）+ `useReplyView.ts` | 数据结构在 `chat/view.ts`，纯函数，别在组件里重算 |
| 输入栏 / 草稿附件 / 语音 / 拖拽 | `chatInput/ChatInput.tsx:38`（外壳）/`:44`（内层 `Input`）、`DraftAttachments.tsx:14`、`VoiceButton.tsx:14`、`Spectrum.tsx`、`useVoiceInput.ts`、`DragMask.tsx:12` | |
| 弹层基座（菜单 / 选择器 / 模态 / 提示 / Tooltip 定位） | `base/Modal.tsx:13`、`Menu.tsx:16`、`Select.tsx:14`、`Toast.tsx:7`、`Tooltip.tsx:15`、`anchored.ts:85 useAnchoredPosition` / `:203 useDismiss` | |
| 设置面板 | `settings/SettingsDialog.tsx:48` → `SettingsContent:66`；分节组件：`CompactSetting:151` `DeleteAllConfirm:197` `LocationSetting:269` `LocaleSetting:333` `TtsVoiceSetting:356` `ImportConfirm:379` `ThemeSetting:428` `SettingCell:469` `ImportHistory:539` `ExportHistory:586` | |
| 模型 / 服务商表单 | `settings/ModelSettings.tsx:20`（`ProviderSettings:45`）、`ApiKeyField.tsx:21`、`useApiKeyForm.ts` | |
| 手机工具设置（捕获 / OCR / 心跳） | `settings/PhoneToolsSettings.tsx:14`（`OcrSettingsPanel:178`）、`CapturePreview.tsx:9` | |
| 聊天记忆面板 | `settings/ChatMemorySettings.tsx:105`（`MemorySource:29` `EditMemory:44` `RecallPreview:72`）、`DreamSessionPicker.tsx:14` | |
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

| 想改什么 | 打开 |
| --- | --- |
| 加一家服务商 | `api/providers.ts:1`（表）+ `api/providerClient.ts:387 streamProviderMessage`（协议适配）+ `rspack.config.ts:10`（dev 代理）；能力判定在 `providers.ts:48-59` |
| DeepSeek 原生接口（chats / files） | `api/client.ts`（`request:72`、`uploadFile:115`、`streamMessage:191`） |
| SSE 解析 | `api/sse.ts`、`api/parseEvent.ts:195` |
| 客户端工具往返（跑工具再续请求） | `api/toolStep.ts:58 streamClientTools` |
| 请求发送通道（浏览器 fetch vs APK 原生转发） | `api/providerTransport.ts` |
| 聊天生图服务商与配置 | `api/imageGeneration.ts`、`settings.ts` 的 `readImageProfile`、`components/settings/ModelSettings.tsx` 的 `ImageModelSettings` |
| 错误分类 / 重试判定 | `api/errors.ts` |
| 请求留档（收藏用的原始 JSON） | `api/requestCapture.ts` + `chat/requestJournal.ts` + `db.ts` 的 `requestJournals`/`requestPayloads` |
| 内置联网搜索 / 读链接 | `api/webSearch.ts`、`store.ts:71 serverTools`、类型在 `api/types.ts` |
| 手机工具（截图 / 观察 / 心跳 / 打开系统界面） | `chat/phoneTools.ts`（提示词 `PHONE_PROMPT:61`、工具定义 `createPhoneTools:165`；工具名 `screen_get_images:10`、`phone_capture:30`、`phone_heartbeat:33`、`phone_screen_observe:39`、`phone_open_url/map/dial/sms/email/alarm/calendar/share:47-58`） |
| 语音识别 / 朗读 | `api/speech.ts`（`transcribe`/`synthesize`）、`speech/recorder.ts`、`speech/readAloud.ts` |
| 附件上传 / 校验 / 配额 | `attachments.ts`（`MAX_SIZE_MB` 等常量在顶部）、`chat/localAttachments.ts`、`chat/pdfAttachments.ts`、`uploadExts.ts`（986 行白名单） |

### 3.4 记忆 / Dream / 召回

| 想改什么 | 打开 |
| --- | --- |
| 记忆库结构、注入帧、RCC 抓取 | `chat/memory.ts`（`SECTION_KEYS:13`、`readMemory:66`、`captureRcc:109`、`buildChatMemoryFrame:118`） |
| 记忆相关提示词（中文常量） | `chat/memoryPrompts.ts` |
| Dream 的提示词（Markdown 文件，打包时按 asset/source 内联） | `chat/prompts/dream-extract-chat.md`、`dream-merge.md`、`compact.md` |
| Dream 执行 / 调度 | `chat/dream.ts`（`isDreamDue:23`、`runDream:265`）、`chat/dreamScheduler.ts` |
| 夜间日记、亲密度热力图 | `chat/diary.ts`、`settings/DiaryCalendar.tsx`、`messages/DiaryCard.tsx`，由 `chat/heartbeat.ts` 分派夜间唤醒 |
| 聊天模型按需查日记 | `chat/diaryTools.ts`，由 `chat/store.ts` 注册只读的 `diary_search` 工具 |
| 关键词召回 / RCC 补丁 | `chat/recall.ts`（`tokenize:72`、`rankPatch:78`、`buildRecentRecall:121`、`findRccPatch:142`） |
| 给模型用的记忆工具、原文搜索与上下文读取 | `chat/memoryTools.ts`（工具定义与执行）、`chat/memoryTranscript.ts`（原文与消息窗口） |
| 记忆来源标注清洗 | `chat/memorySources.ts` |

### 3.5 设置 / 持久化

| 想改什么 | 打开 |
| --- | --- |
| 设置项（Key、模型、语言、主题、音色、思考、搜索、压缩阈值） | `services/settings.ts`（`KEYS` 表在 `:34`，全部按文件夹作用域） |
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
| 悬浮聊天窗 / 悬浮球 / 观察按钮 | `FloatingChatWindow.java`、`FloatingOrbView.java`、`ObservationButtonView.java` |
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
| `:1315-1632` | **`streamReply`**（真正的流式主循环：组请求 → 记忆注入 → 工具往返 → 落盘） |
| `:1632` | `notifyFloatingReply`（推给悬浮窗） |
| `:1654` | `runScheduledHeartbeat`（心跳 / OCR 唤醒共用的执行入口） |

### `src/components/settings/SettingsDialog.tsx`（598 行）
`:48` 弹窗外壳 → `:66 SettingsContent`（分节路由）→ 各 Setting 子组件（见 §3.1 表）。新增一节：加 `SettingsSection` 类型（`settingsDialogState.ts:4`）+ 左侧导航 + 右侧内容两处。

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
6. **附件** `store.ts:1169 prepareFiles` → `attachments.ts` 上传 / `localAttachments.ts` 内联；file_id 失效时 `reuploadInvalidatedFiles` 补传重试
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
| 设置、Key、模型、语言、主题 | localStorage（按文件夹） | `services/settings.ts` |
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
