<div align="center">

<img src="docs/assets/hero-singula.gif" alt="Singula — Personal AI Suite: Singula Chat, Singula Code & Singula Gateway" width="100%" />

<br/>

[![Singula Chat](https://img.shields.io/badge/Singula%20Chat-v0.2.5-f59e0b?style=flat-square)](https://github.com/mulan2022/Singula/releases/latest)
[![Singula Code](https://img.shields.io/badge/Singula%20Code-v0.1.8-a78bfa?style=flat-square)](singula-code/README.md)
[![Platform](https://img.shields.io/badge/Android-8.0%2B%20%7C%20Web%20%7C%20PC%20Gateway-38bdf8?style=flat-square)](#-quick-start)
[![Harnesses](https://img.shields.io/badge/Coding%20Harnesses-5%20Unified-22c55e?style=flat-square)](#-singula-code--one-pocket-workbench-five-coding-harnesses)
[![Security](https://img.shields.io/badge/Transport-Noise__NK__25519%20E2EE-f59e0b?style=flat-square)](#-singula-gateway--one-encrypted-pc-hub-for-code--chat)
[![License](https://img.shields.io/badge/License-MIT-cbd5e1?style=flat-square)](LICENSE)

<h3>
  English · <a href="README.zh-CN.md">简体中文</a> · <a href="CHANGELOG.md">Changelog</a>
</h3>

**[Download Releases (Chat APK · Code APK · Gateway ZIP)](https://github.com/mulan2022/Singula/releases/latest)**

<p>
  <strong>Singula</strong> is a <strong>three-part, local-first personal AI suite</strong> with zero cloud backend.<br/>
  One encrypted PC hub (<strong>Singula Gateway</strong>) powers both an independent mobile coding workbench (<strong>Singula Code</strong>) across 5 CLI agents and an embodied native Android AI companion (<strong>Singula Chat</strong>) with <strong>subscription-quota chat &amp; image-gen tunneling</strong> (Codex, Antigravity, Claude, etc. via CLIProxyAPI), <strong>multimodal Text+Image RAG memory recall</strong> (local <code>EmbeddingGemma 2</code>), Floating Orb, offline OCR, Camera2 vision, and AI Diary.
</p>

<p>
  <a href="#-the-three-part-architecture">Architecture</a> •
  <a href="#-singula-code--one-pocket-workbench-five-coding-harnesses">Singula Code</a> •
  <a href="#-singula-gateway--one-encrypted-pc-hub-for-code--chat">Singula Gateway</a> •
  <a href="#-singula-chat--an-embodied-native-android-ai-companion">Singula Chat</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-local-development--build">Build from Source</a>
</p>

</div>

---

## ❖ The Three-Part Architecture

Singula splits cleanly into **three cooperating modules** inside one repository — install **Singula Chat** and **Singula Code** side-by-side on the same Android phone (`local.deepseek.chat` + `local.singula.code`), and connect either or both to a single **Singula Gateway** running on your PC:

| Module | Location / Package | Role | Key Highlights |
|---|---|---|---|
| **Singula Chat** | Repo root (`src/`, `android/`)<br/>`local.deepseek.chat` · `v0.2.5` | **Embodied Native Android AI Companion** | 11 cloud LLM providers + **Paired Gateway subscription-quota chat &amp; image-gen channels**, **multimodal Text+Image RAG memory recall (`EmbeddingGemma 2`)**, 4 cloud image engines, AI Chat Files access, sampling controls, Floating Orb, offline ML Kit OCR, Camera2, Heartbeat, 30-day decay Dream memory, AI Diary &amp; heatmap, WebGL Gargantua UI |
| **Singula Code** | [`singula-code/`](singula-code/README.md)<br/>`local.singula.code` · `v0.1.8` | **Independent Mobile Coding Workbench** | Unifies **Codex, Claude Code, Antigravity, Kimi Code & DSH** — live PC session follow, mid-thread agent switching with 32K context handoff, route picker (`Auto / LAN-only / Relay-only`), `ai-memory` retrieval, ordered tool timeline, inline Git diffs & pinch-zoom previews |
| **Singula Gateway** | [`gateway/`](gateway/README.md)<br/>Node.js 24+ PC Hub | **Zero-Config E2EE PC Hub** | One `sgr1.` pairing code over **LAN / WebRTC P2P / Noise_NK_25519 Relay** — dispatches 5 coding agents via OAR, bridges Singula Chat to **subscription-quota CLIProxyAPI chat &amp; image models** with **SHA-256 delta sync**, and runs local **`EmbeddingGemma 2`** multimodal RAG |

> **Local-first disclosure:** Model inference, web search, image generation, speech transcription, Dream memory consolidation, diaries, and compaction send necessary payloads directly to the API providers or paired PC you configure. "Local-first" means **no Singula cloud backend ever stores your chats, memories, diaries, code, or API keys**.

---

## ⌘ Singula Code · One Pocket Workbench, Five Coding Harnesses

<div align="center">
  <img src="docs/assets/code-bento-en.svg" alt="Singula Code & Gateway Feature Bento Overview" width="100%" />
</div>

<br/>

### Supported Coding Harnesses

| Harness | Description |
| :---: | --- |
| <img src="docs/assets/icons/codex.svg" width="30" height="30" alt="OpenAI Codex" /> | **OpenAI Codex** (CLI & Windows **Codex App Server**). Reads local thread index and native logs; supports live foreground tracking with 5-second incremental updates and automatic task-completion notifications in **Task Activity**. Switch between CLI and App Server directly from the session header, or pass `SINGULA_CODEX_WS` for a local loopback server. |
| <img src="docs/assets/icons/claude.svg" width="30" height="30" alt="Claude Code" /> | **Anthropic Claude Code**. Reads per-project native Claude Code logs, supports multi-session background runs, automatic empty-session recovery when a fresh session has no native file yet, mid-stream **■ Pause** steering, subscription quota checks, and external handoff to official [Claude Remote Control](https://code.claude.com/docs/en/remote-control). |
| <img src="docs/assets/icons/antigravity.svg" width="30" height="30" alt="Google Antigravity" /> | **Google Antigravity (`agy`)**. Discovers local Antigravity models and conversation summaries/logs, respects Windows user proxy settings for auth/model checks and new sessions, supports seamless mid-thread handoff, and provides quick launch to official [Antigravity Remote Control](https://antigravity.google/docs/remote-control/). |
| <img src="docs/assets/icons/kimi.svg" width="30" height="30" alt="Kimi Code" /> | **Kimi Code**. Auto-detects logged-in local Kimi Code CLI runtimes, reads local Kimi Code session history, streams ordered tool calls and diffs over OAR, and supports cross-agent branching into or out of Kimi mid-project. |
| <img src="docs/assets/icons/dsh.svg" width="30" height="30" alt="DeepSeek Harness" /> | **DeepSeek Harness (`dsh`)**. Integrates with your locally installed `dsh` CLI and session logs over OAR for unified mobile control alongside all other harnesses. |

### Highlights in Singula Code `v0.1.8`

<div align="center">
  <img src="docs/assets/demo-code-workbench.gif" alt="Singula Code Mobile Workbench Demo" width="100%" />
</div>

- **Continue from PC & Mid-Chat Agent Switching**: Open any local PC history thread read-only (5s incremental refresh without locking the PC CLI), tap **Continue** in the original agent, or tap **Branch & Handoff** to switch to a completely different harness in the same directory with up to 32K characters of context.
- **One-Tap Route Control (`Auto / LAN-Only / Relay-Only`)**: Pick **LAN-Only** at home (negotiates pairing over encrypted Relay, keeps all code, tool outputs, and files strictly on LAN direct connection), **Auto** on the go (LAN → WebRTC P2P → E2EE Relay), or **Relay-Only** on strict networks — without re-pairing.
- **Project Memory + Local `ai-memory` & Cross-Project MCP**: Keep per-directory long-term notes (up to 4,000 chars), inject relevant local `ai-memory` knowledge (`decisions/`, `_rules/`, `procedures/`, `gotchas/`) automatically per turn, and let agents query other projects on demand via read-only OAR tools (`find_memory_projects`, `search_other_project_memory`).
- **Ordered Tool Timeline & On-Demand Lazy Images**: Commands, exit codes, patches, and file reads render inline in exact execution order. Tool images and repo images load **only when tapped** (pinch-to-zoom, pan, fullscreen; 48 MiB PC cache) to save mobile bandwidth.
- **Fullscreen Diffs, Project Files & Sandboxed Previews**: Browse nested Git diffs, source files, offline PDFs, and sandboxed HTML/WebGL previews full-screen, with Android system notifications and a **Task Activity** drawer when background runs finish.

See [`singula-code/README.md`](singula-code/README.md) for detailed usage and testing instructions.

---

## 🔒 Singula Gateway · One Encrypted PC Hub for Code & Chat

<div align="center">
  <img src="docs/assets/architecture-relay.svg" alt="Singula End-to-End Encrypted Gateway & Relay Architecture" width="100%" />
</div>

Run a single command on your PC (`.\gateway\start-singula.cmd` or `./gateway/start-singula.sh`) to get an `sgr1.` pairing code backed by **Noise_NK_25519_ChaChaPoly_SHA256** end-to-end encryption (LAN direct → WebRTC P2P → blind Paseo Relay; no public IP, no port forwarding, no SSH).

What makes **Singula Gateway** unique is that the same encrypted tunnel powers **both** apps:
- **For Singula Code**: Auto-detects all 5 coding harnesses via `@botiverse/oar`, manages live sessions, continuity handoffs, `ai-memory` retrieval, lazy image chunking, and nested Git diffs.
- **For Singula Chat (Subscription-Quota Chat &amp; Image Tunnel + Multimodal RAG)**: Connects Singula Chat directly to your paired PC — see [`docs/gateway-model-api.md`](docs/gateway-model-api.md) and [`docs/semantic-recall.md`](docs/semantic-recall.md):
  - **Use Subscription Quotas for Chat &amp; Image Gen (`CLIProxyAPI` Co-Launch)**: On Windows with `.local/cliproxy.json`, `start-singula.cmd` launches Gateway together with your local **CLIProxyAPI** multi-channel console so Singula Chat can call **Codex, Antigravity, Claude, Gemini, Kimi** and other logged-in subscription channels directly — by channel prefix or auto-routing — including **subscription-backed image generation** (`codex/gpt-image-2`, `antigravity/gemini-3.1-flash-image`, `antigravity/gemini-nano-banana-3`).
  - **SHA-256 Chunked Delta Sync (`modelDelta: 1`)**: Splits serialized chat payloads into hashed chunks so repeated history and images are never re-uploaded from phone to PC (up to 40 MiB / 16,384 chunks per authenticated connection).
  - **Reasoning Effort &amp; Thinking Summary Controls**: Adjust `reasoning_effort` (`low / medium / high / xhigh`) and toggle `include_reasoning` directly next to the chat composer.
  - **On-Demand Local `EmbeddingGemma 2` Multimodal RAG Engine**: Indexes your folder's chat text and images into 768-dim vectors in `.local/recall.sqlite` (storing only vectors &amp; hashes — never raw text or image bytes on PC) and automatically releases GPU/RAM after 15 minutes of idle time.

---

## ✦ Singula Chat · An Embodied Native Android AI Companion

### 🫧 Floating Orb · Offline OCR Screen Watcher · On-Demand Screenshot

<div align="center">
  <img src="docs/assets/demo-orb-ocr-screen.gif" alt="Floating Orb, Offline ML Kit OCR & On-Demand Screenshot Demo" width="100%" />
</div>

- **Floating Orb Over Any App**: Keep a sleek mini-chat orb floating on top of browsers, readers, or messengers. Hold to record with native Android voice transcription; double-tap to expand full responses and screenshot previews.
- **100% Offline ML Kit Screen Observation**: Performs Chinese & English OCR completely on-device and notifies AI only when screen content meaningfully changes — avoiding wasteful continuous screenshot uploads.
- **On-Demand Full Screenshot (`capture_screen`)**: Whenever charts, UI layouts, or images matter, AI requests a full-frame screenshot on demand to see exactly what you see.

---

### ⚡ Transparent Tool Activity Tray · 30+ Built-in Tools & AI Chat File Access

<div align="center">
  <img src="docs/assets/demo-tool-tray.gif" alt="Collapsible Tool Activity Tray & Built-in Tools Demo" width="100%" />
</div>

- **Live Collapsible Tool Status**: Watch every step in real time — web search, memory lookup/write, chat file inspection, AI image generation, chart/Office creation, camera capture — with subtle icons that neatly fold into a compact summary once finished.
- **11 Cloud Model Providers + Paired Subscription-Quota Gateway**: Built-in support for **DeepSeek, Claude, OpenAI / ChatGPT, Gemini, Kimi, GLM (Zhipu), Qwen (DashScope), Tencent Hunyuan (TokenHub), Grok (xAI)**, plus **custom OpenAI- and Anthropic-compatible endpoints** and **Paired Singula Gateway** (calling your PC's Codex, Antigravity, Claude &amp; other CLIProxyAPI subscription channels with channel selection or auto-routing). Includes per-folder **Sampling Controls (`Temperature`, `Top P`, `Top K`)**, live **current context token** readout in the footer (expandable for cumulative stats), preserved partial output on upstream cutoffs, Markdown, KaTeX, Mermaid, branching, and auto/manual compaction.
- **AI-Accessible Chat File Library (`chat_files_list` / `chat_file_read`)**: AI keeps recent conversation images inline and can browse/open any earlier uploaded image, AI-generated image, PDF page, or document across conversations in the current folder (with automatic visual description fallback for text-only models).
- **4 Cloud Image Engines + Subscription Gateway Image Gen + Office Artifacts**: Generate &amp; reference-edit images via **Seedream**, **Qwen-Image**, **GPT Image**, **Gemini (Nano Banana)**, or **Paired Gateway subscription channels** (`codex/gpt-image-2`, `antigravity/gemini-3.1-flash-image`, `antigravity/gemini-nano-banana-3`), plus downloadable **Excel (`.xlsx`)**, **Word (`.docx`)**, and **PNG charts**.

---

### 📸 Camera2 Live Vision & 💓 Autonomous Heartbeat Wake-Up

<div align="center">
  <img src="docs/assets/demo-camera-heartbeat.gif" alt="Camera2 Live Vision & Autonomous Heartbeat Demo" width="100%" />
</div>

- **Camera2 Photo Vision**: With your explicit permission, AI can invoke your front or rear phone camera (`take_photo`) to inspect hardware, menus, documents, or surroundings in real time.
- **Autonomous Heartbeat Schedules**: Schedule one-shot delays, exact timestamps, recurring intervals, or daily check-ins — Singula wakes in the background and delivers rich Android system notifications even when minimized.
- **Native System Intents**: Open URLs, maps, dialer, SMS, email, alarms, calendar events, and Android system share sheets directly from chat.

---

### 🧠 Layered Memory · Nightly Dream · AI Diary & Intimacy Heatmap

<div align="center">
  <img src="docs/assets/demo-memory-diary.gif" alt="Layered Memory, Nightly Dream, AI Diary & Annual Intimacy Heatmap Demo" width="100%" />
</div>

- **Folder-Isolated Memory & SQLite Snapshots**: Every folder has completely isolated chats, memory vault, sampling settings, and diary timeline, backed by Android SQLite storage.
- **Layered Memory + Smart Dream Consolidation**: Combines **Pinned Memory**, **6 Structured Sections**, **Weighted Observations** (repetition weight `×N` + automatic **30-day dormancy decay**), **Deduplicated Entities**, and **Tail-12 RCC + BM25 Recall** (`mem_search` / `mem_fetch`). On explicit user request, AI can edit any memory layer directly in chat.
- **Multimodal Text + Image Semantic RAG Recall (`EmbeddingGemma 2`)**: Switch any folder from on-phone **BM25** to **Multimodal RAG** via your paired Gateway ([`docs/semantic-recall.md`](docs/semantic-recall.md)). Indexes all saved visible messages, **captionless uploaded photos, and AI-generated images** using local 768-dim `EmbeddingGemma 2` vectors — letting you search or naturally recall past photos by text description (e.g. *"the pet photo I sent earlier"*). Incremental fingerprint sync with resume; `.local/recall.sqlite` stores only vectors &amp; hashes (never raw text or image bytes on PC), and chat can keep using any cloud or Gateway model independently.
- **ChatGPT, Claude & Kimi Import**: Import official **ChatGPT / Claude** conversation exports and merge **Kimi memory vault** ZIPs directly under **Settings → Data Management**.
- **AI Private Diary & Annual Intimacy Heatmap**: Tracks real daily turns in a GitHub-style annual heatmap; features automatic foreground catch-up for missed midnight entries and one-tap single-day diary backfill.
- **Real-Time WebGL Gargantua Deep-Space UI**: Interactive Schwarzschild black hole welcome screen with 6 interstellar presets and custom tri-color palettes.

---

## 🚀 Quick Start

### 1. Install the Android Apps (Can Coexist Side-by-Side)

1. Download from **[GitHub Releases](https://github.com/mulan2022/Singula/releases/latest)** (Android 8.0 / API 26+):
   - **`Singula-0.2.5.apk`** — Singula Chat (AI companion, memory, diary, phone tools, Gateway local model tunnel).
   - **`Singula-Code-0.1.8.apk`** — Singula Code (independent mobile coding workbench; installs alongside Singula Chat).
2. In **Singula Chat**, open **Settings → Models & API** to add cloud API keys — or choose **Custom / OpenAI compatible → Paired Gateway** to route through your PC.

### 2. Start Singula Gateway on Your PC (1 Command)

Install **Node.js 24+** and extract the Gateway release ZIP or clone this repository. Open a terminal in the repo root:

```powershell
# Windows (PowerShell or Command Prompt)
.\gateway\start-singula.cmd
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

The startup script detects installed **Codex / Claude Code / Antigravity / Kimi Code / DSH** runtimes, launches Gateway + encrypted Relay (plus local CLIProxyAPI if configured in `.local/cliproxy.json`), and prints your `sgr1.` pairing code. Paste it into **Singula Code** (or **Singula Chat → Settings → Models & API → Paired Gateway**) and tap **Connect**.

See [`gateway/README.md`](gateway/README.md) and [`docs/gateway-model-api.md`](docs/gateway-model-api.md) for full protocol, P2P/LAN route, and headless server details.

---

## 🛠️ Local Development & Build

Requires **Node.js 22.12+** (**Node.js 24+** for `gateway/`) and **pnpm**:

```sh
pnpm install
pnpm dev              # Web dev server at http://localhost:8090
pnpm build            # Build Singula Chat web bundle to dist/
node singula-code/build-web.mjs   # Build Singula Code web bundle to singula-code/dist/
pnpm type && pnpm lint            # TypeScript + Oxlint checks
pnpm exec tsc -p singula-code/tsconfig.json --noEmit
cd gateway && npm test            # Run Singula Gateway & Relay tests
```

Build the Android APKs on Windows (JDK 21 + Android SDK Platform 35 + Build Tools):

```powershell
# 1. Singula Chat APK -> build/Singula-0.2.5.apk
./scripts/build-android.ps1 `
  -Jdk 'C:/path/to/jdk' `
  -BuildTools 'C:/path/to/build-tools' `
  -AndroidJar 'C:/path/to/android-35/android.jar'

# 2. Singula Code APK -> singula-code/build/Singula-Code-0.1.8.apk
pwsh -File ./singula-code/build.ps1 -Toolchain 'C:/path/to/deepseek-local-android-toolchain'
```

---

## 🙏 Acknowledgments & License

- Originally evolved from [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT; not affiliated with DeepSeek).
- Unified coding agent runtime powered by [Open Agent Runtime (`@botiverse/oar`)](https://github.com/botiverse/oar) (Apache-2.0).
- End-to-end encrypted Relay transport powered by [Paseo Relay](https://github.com/getpaseo/paseo) (Apache-2.0).
- DSH integration interoperates with the user's local `dsh` CLI & session logs; layered memory & Dream consolidation draws architectural inspiration from DSH (`dsh-go`) and [dsh-kimi-mem](https://github.com/mulan2022/dsh-kimi-mem) (no `dsh-go` source code is included).
- Remote coding workbench UX inspired by [T3 Code](https://github.com/pingdotgg/t3code).
- Real-time WebGL Gargantua raymarching shader inspired by [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) and [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine).
- Full third-party notices and licensing: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) · [MIT License](LICENSE).
