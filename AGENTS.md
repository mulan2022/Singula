# AGENTS.md · Local DeepSeek

给所有 coding agent（Claude Code / Kimi CLI / Codex / DSH 等）的入口约定。

## 第一件事

**读 [`CODE_MAP.md`](CODE_MAP.md)。** 全仓约 3 万行、236 个文件；地图里有「需求 → 文件 → 行号」路由表和几个大文件的内部索引。

## 读取纪律（省 token，也少踩别人的活）

1. 需求先查 `CODE_MAP.md` §3 路由表，**只打开那一格列出的文件**。
2. 单文件超过 300 行时，先看 §4 索引，用 `offset`/`limit` 读那一段，别整读。
3. 不要递归 `list` 整个仓库，不要靠 grep 猜位置——找不到就补地图。
4. 工作区常年有大量未提交改动：动手前 `git status --short`，看清哪些文件正被另一条线修改。

## 分区（两边同时开工时按这个分工）

- **UI / 视觉**：`src/components/**`（连同同名 `.module.css` 与 `.module.css.d.ts`）、`src/app/*.css`、`src/i18n/**`
- **架构 / 数据 / 原生**：`src/services/**`、`android/**`、`scripts/**`

交界文件（改前先声明）：`src/services/chat/store.ts`、`chat/view.ts`、`chat/types.ts`、`i18n/zh.ts`、`components/settings/SettingsDialog.tsx`、`src/app/App.tsx`。

## 硬约束

- **CSS Modules 的类型声明是手写的**（`X.module.css.d.ts`，并非自动生成）：文件存在时，新增或改名 class 必须同步，否则 `pnpm type` 失败；没有该文件的组件不用补。
- **文案只走 i18n**：`zh.ts` 是源，新增 key 必须同时加 `en.ts`。
- **import 路径写 `.js`**（源码是 `.ts/.tsx`，靠 `extensionAlias` 解析）。
- **Java 只能是 Java 8 语法**：APK 用 `javac --release 8` 直接编译，没有 Gradle；无 `var` / `record` / `switch` 表达式 / `List.of`。
- **IndexedDB 版本 `DB_VERSION=15`**：加表或索引必须递增版本并在 `upgrade` 里做迁移，不能清用户数据。
- **WebView CSP 只放行 `'self'`、`api.deepseek.com` 与 `wss://relay.paseo.sh`**：新增其他外部域名要走 `AndroidProviderApi` 原生转发或同步改 CSP。
- 不要提交 `dist/`、`build/`、`node_modules/`（已在 `.gitignore`）。

## 模型请求与缓存命中

每次改动都要考虑对提示词缓存命中的影响。涉及服务商适配、工具开关、生图、附件、记忆注入、历史回放或请求序列化时，检查实际发给模型的请求。

- 按服务商和接入方式保留对应的缓存参数。Claude 官方和 Anthropic 兼容中转要分别验证。
- 保持可复用的请求前缀稳定。把参考图清单等每轮变化的数据放在本轮上下文里，回放历史时使用当时的快照。工具开关或协议限制确实需要改变前缀时，说明影响范围。
- 用相邻请求对比改动前后的工具定义、系统提示、历史消息和缓存断点。涉及工具的改动要覆盖启用、关闭或执行后的下一轮，可复用 `scripts/tests/request-capture-providers.mjs` 和 `scripts/tests/request-capture-tools.mjs`。
- 排查零命中时分别检查服务商返回的缓存写入和读取用量，并核对缓存门槛、有效期和中转兼容性。模拟抓包可验证请求结构，实际命中率以服务商返回的用量为准。

## 改完跑

```powershell
pnpm type
pnpm lint
pnpm build          # 动 UI / 打包链时
./scripts/build-android.ps1 -Jdk <jdk> -BuildTools <build-tools> -AndroidJar <android-35/android.jar>   # 动 android/ 时
node scripts/tests/<相关>-browser.mjs dist   # 动收藏 / 文件夹 / OCR / 悬浮球时，先 build
```
