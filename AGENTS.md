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

## 改完跑

```powershell
pnpm type
pnpm lint
pnpm build          # 动 UI / 打包链时
./scripts/build-android.ps1 -Jdk <jdk> -BuildTools <build-tools> -AndroidJar <android-35/android.jar>   # 动 android/ 时
node scripts/tests/<相关>-browser.mjs dist   # 动收藏 / 文件夹 / OCR / 悬浮球时，先 build
```
