<div align="center">

<img src="docs/assets/hero-singula.gif" alt="Singula — Pocket Mission Control for Coding Agents & Native Android AI Companion" width="100%" />

<br/>

[![Release](https://img.shields.io/badge/Release-v0.2.4-f59e0b?style=flat-square)](https://github.com/mulan2022/Singula/releases/latest)
[![Platform](https://img.shields.io/badge/Android-8.0%2B%20%7C%20Web-38bdf8?style=flat-square)](#-quick-start)
[![Harnesses](https://img.shields.io/badge/Coding%20Harnesses-5%20Unified-a78bfa?style=flat-square)](#-code--one-phone-five-coding-harnesses)
[![Providers](https://img.shields.io/badge/LLM%20Providers-11-22c55e?style=flat-square)](#-transparent-tool-activity-tray--30-built-in-tools)
[![Security](https://img.shields.io/badge/Relay-E2EE%20Noise__NK__25519-f59e0b?style=flat-square)](#-zero-config-e2ee-relay-architecture)
[![License](https://img.shields.io/badge/License-MIT-cbd5e1?style=flat-square)](LICENSE)

<h3>
  English · <a href="README.zh-CN.md">简体中文</a> · <a href="CHANGELOG.md">Changelog</a>
</h3>

**[Download the Android APK](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-0.2.4.apk)** · [Download Gateway for desktop](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-Gateway-for-0.2.4.zip)

<p>
  <strong>Singula</strong> is a <strong>local-first, zero-backend AI super-client</strong> for Android &amp; Web.<br/>
  It unifies <strong>5 PC coding agents</strong> on your phone over end-to-end encrypted Relay — and doubles as an <strong>embodied native Android AI companion</strong> with a Floating Orb, offline ML Kit screen OCR, Camera2 vision, autonomous Heartbeat wake-ups, layered Dream memory, AI diary &amp; heatmap, and a real-time WebGL Gargantua black hole UI.
</p>

<p>
  <a href="#-code--one-phone-five-coding-harnesses">Code Workbench</a> •
  <a href="#-chat--an-embodied-native-android-ai-companion">Native Phone AI</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-local-development--build">Build from Source</a>
</p>

</div>

---

## Why Singula?

Most mobile AI apps are thin API chat boxes, and most mobile coding tools force you to squint at tiny SSH terminals. **Singula rethinks both from the ground up:**

| Capability | Ordinary Chat / SSH Apps | Singula |
|---|---|---|
| **Mobile Coding Agents** | Raw terminal or locked to a single vendor CLI | **One unified mobile UI** for **Claude Code, Codex, Kimi Code, Antigravity & DSH** — multi-session, instant **■ Pause** steering, inline Git Diff & sandboxed HTML/3D preview |
| **Remote Connectivity** | Requires public IP, VPN, DDNS, or SSH port forwarding | **One-command pairing (`sgr1.`)** over blind end-to-end encrypted **Paseo Relay** (`Noise_NK_25519_ChaChaPoly_SHA256`) |
| **Phone Perception** | Manual copy-paste & manual screenshot uploads | **Floating Orb** over any app + **100% offline ML Kit OCR** screen watcher + on-demand `capture_screen` + **Camera2 live photo vision** |
| **Agency & Memory** | Stateless sessions that vanish when you close the app | **Autonomous Heartbeat** scheduled wake-ups + **folder-isolated layered memory**, nightly **Dream** consolidation, BM25 recall, **AI Diary & annual intimacy heatmap** |
| **Privacy & Ownership** | Proprietary cloud backend storing your chats & keys | **Local-first, zero app backend** — all chats, memories, diaries, attachments & API keys stay on your device |

> **Local-first disclosure:** Model inference, web search, image generation, speech transcription, Dream memory consolidation, diaries, and compaction send necessary payloads directly to the API providers you configure (and may incur provider charges). "Local-first" means **no Singula cloud backend ever hosts your personal data** — not on-device LLM inference.

---

## ⌘ Code · One Phone, Five Coding Harnesses

Control every coding agent installed on your computer from a single touch-first mobile workspace — switch harnesses mid-project, keep multiple sessions alive in parallel, review diffs, and preview interactive HTML/WebGL builds right on your phone.

<div align="center">
  <img src="docs/assets/demo-code-workbench.gif" alt="Singula Code Unified Mobile Workbench Demo" width="100%" />
</div>

- **Five Coding Harnesses, One Pocket Interface**: Seamlessly switch between **Claude Code**, **Codex**, **Kimi Code**, **Antigravity**, and **DSH** with auto-detection on your PC.
- **Code-First Sidebar & True Multi-Session Multitasking**: Browse open live sessions (instant close or close-all), search folder-grouped history across workspaces, spawn new sessions in any directory, and configure **idle auto-close** (30 min – 24 h or never) in **Settings → Code & Relay**.
- **Built for Touch & Real-World Steering**: Switch models mid-thread, tap **■ Pause** in the composer to interrupt and steer a running agent immediately, and upload compressed photos/files straight into your repo (48 KB chunked flow control).
- **Inline Git Diff & Live Sandboxed Preview**: Inspect repo diffs (with automatic nested Git repository discovery), browse project files with offline PDF viewing, and launch **sandboxed interactive HTML / WebGL / 3D previews** full-screen — plus Android system notifications when background tasks finish.

### 🔒 Zero-Config E2EE Relay Architecture

<div align="center">
  <img src="docs/assets/architecture-relay.svg" alt="Singula End-to-End Encrypted Relay Architecture" width="100%" />
</div>

Run a single command on your PC — `Singula Gateway` auto-scans your logged-in harnesses, copies an `sgr1.` pairing code to your clipboard, and opens an outbound **Noise_NK_25519_ChaChaPoly_SHA256** encrypted tunnel via **Singula Relay**. No public IP, no firewall holes, no SSH config.

---

## ✦ Chat · An Embodied Native Android AI Companion

### 🫧 Floating Orb · Offline OCR Screen Watcher · On-Demand Screenshot

<div align="center">
  <img src="docs/assets/demo-orb-ocr-screen.gif" alt="Floating Orb, Offline ML Kit OCR & On-Demand Screenshot Demo" width="100%" />
</div>

- **Floating Orb Over Any App**: Keep a sleek mini-chat orb floating on top of browsers, readers, or messengers. Hold to record with native Android voice transcription; double-tap to expand full responses and screenshot previews.
- **100% Offline ML Kit Screen Observation**: Performs Chinese & English OCR completely on-device and notifies AI only when screen content meaningfully changes — avoiding wasteful continuous screenshot uploads.
- **On-Demand Full Screenshot (`capture_screen`)**: Whenever charts, UI layouts, or images matter, AI requests a full-frame screenshot on demand to see exactly what you see.

---

### ⚡ Transparent Tool Activity Tray · 30 Built-in Tools

<div align="center">
  <img src="docs/assets/demo-tool-tray.gif" alt="Collapsible Tool Activity Tray & 30 Built-in Tools Demo" width="100%" />
</div>

- **Live Collapsible Tool Status**: Watch every step in real time — web search, memory lookup/write, AI image generation, chart/Office creation, camera capture — with subtle icons that neatly fold into a compact summary once finished.
- **11 Model Providers Out of the Box**: **DeepSeek, Claude, OpenAI / ChatGPT, Gemini, Kimi, GLM (Zhipu), Qwen (DashScope), Tencent Hunyuan (TokenHub), Grok (xAI)**, plus **custom OpenAI- and Anthropic-compatible endpoints** with independent keys, streaming, collapsible reasoning, branching, Markdown, KaTeX, Mermaid, full-text search, token/cache stats, and manual/auto context compaction.
- **4 AI Image Engines + Office Artifact Generation**: Generate & reference-edit images via **Volcengine Seedream** (up to 10 reference images), **Alibaba Qwen-Image** (up to 3 refs), **OpenAI GPT Image**, and **Google Gemini (Nano Banana)** — plus generate downloadable **Excel (`.xlsx`)**, **Word (`.docx`)**, and **PNG charts** directly in chat.
- **Local Attachment Parser & Cross-Chat File Library**: Read images, PDFs (text extraction + on-demand page vision), DOCX, XLSX, CSV, Markdown, Python, and TXT locally, and re-attach past files from any thread.

---

### 📸 Camera2 Live Vision & 💓 Autonomous Heartbeat Wake-Up

<div align="center">
  <img src="docs/assets/demo-camera-heartbeat.gif" alt="Camera2 Live Vision & Autonomous Heartbeat Demo" width="100%" />
</div>

- **Camera2 Photo Vision**: With your explicit permission, AI can invoke your front or rear phone camera (`take_photo`) to inspect hardware, menus, documents, or surroundings in real time.
- **Autonomous Heartbeat Schedules**: Schedule one-shot delays, exact timestamps, recurring intervals, or daily check-ins — Singula wakes in the background and delivers rich Android system notifications even when the app is minimized.
- **Native System Intents**: Open URLs, maps, dialer, SMS, email, alarms, calendar events, and Android system share sheets directly from chat.

---

### 🧠 Layered Memory · Nightly Dream · AI Diary & Intimacy Heatmap

<div align="center">
  <img src="docs/assets/demo-memory-diary.gif" alt="Layered Memory, Nightly Dream, AI Diary & Annual Intimacy Heatmap Demo" width="100%" />
</div>

- **Folder-Isolated Memory & Diary Spaces**: Every folder has its own completely isolated conversations, memory bank, and diary timeline, with seamless cross-folder conversation moves.
- **Layered Memory + Nightly Dream Consolidation**: Combines **Pinned Memory**, **Structured Sections**, **Observations**, **Entity Cards**, and **BM25 Full-Text Recall** (`mem_search` / `mem_fetch`), automatically distilled by nightly **Dream** passes.
- **AI Private Diary & Annual Intimacy Heatmap**: Tracks real daily interaction turns in a GitHub-style annual heatmap; enable Diary to let AI write first-person daily diary cards browsable by calendar.
- **Reply Favorites & Sanitized Request Snapshots**: Star any response branch (with jump-back highlighting) and optionally inspect sanitized final request JSON payloads.

---

### 🌌 Real-Time WebGL Gargantua Deep-Space UI

- **Interactive Schwarzschild Raymarching**: The welcome screen renders a live WebGL gravitational-lensing black hole that glides smoothly past the event horizon as you scroll.
- **Deep Customization (`Settings → UI`)**: Pick from 6 interstellar presets or tune tri-color palettes (primary / highlight / cool rim), accretion spin speed, inclination, glow intensity, and scale, alongside Light / Dark / System themes and EN / ZH language switching.

---

## 🚀 Quick Start

### 1. Install the Android App

1. Install **[`Singula-0.2.4.apk`](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-0.2.4.apk)** on Android 8.0 or later. Before upgrading, export important chats and leave free space for SQLite migration and local snapshots. Install over the existing app. Uninstalling or clearing app data removes local snapshots too.
2. Open **Settings → Models & API** and add your provider API keys (plus optional image-generation providers).
3. Enable optional superpowers as desired:
   - **Settings → Chat Memory**: Layered memory, nightly Dream, AI Diary & Heatmap.
   - **Settings → Phone Tools**: Camera2 vision, Floating Orb, offline OCR screen watcher & Heartbeat.
   - **Settings → UI**: Cosmic black hole presets & custom palette.

### 2. Connect Remote Coding (Code Mode) in 1 Command

Install **Node.js 24+** and extract the [Gateway ZIP](https://github.com/mulan2022/Singula/releases/download/v0.2.4/Singula-Gateway-for-0.2.4.zip) or clone this repository. Open a terminal in the folder containing `gateway/`.

For an upgrade, let active tasks finish, stop the old Gateway, keep `gateway/.local/` and update the files in place. Start Gateway again using the command below. Once paired over encrypted Relay, Code tries a direct WebRTC connection over LAN, then via STUN. Relay remains available if the direct connection fails. Set `SINGULA_P2P=lan` to skip external STUN or `SINGULA_P2P=off` to use Relay only.

```powershell
# Windows (PowerShell or Command Prompt)
.\gateway\start-singula.cmd
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

The setup script detects installed **Claude Code / Codex / Kimi Code / Antigravity / DSH** runtimes and starts Singula Gateway + Relay. It then prints your `sgr1.` pairing code and copies it when a clipboard helper is available. Open Singula on your phone → switch to **Code** → paste the pairing code → tap **Connect**.

See [gateway/README.md](gateway/README.md) for protocol, relay, and headless server details.

---

## 🛠️ Local Development & Build

Requires **Node.js 22.12+** (**Node.js 24+** for `gateway/`) and **pnpm**:

```sh
pnpm install
pnpm dev
```

Open [http://localhost:8090](http://localhost:8090). Useful scripts:
- `pnpm build` — Build the static web app to `dist/`
- `pnpm type` & `pnpm lint` — TypeScript check and Oxlint
- `cd gateway && npm test` — Run Singula Gateway & Relay unit tests

Build the Android APK on Windows (JDK 21 + Android SDK Platform 35 + Build Tools):

```powershell
./scripts/build-android.ps1 `
  -Jdk 'C:/path/to/jdk' `
  -BuildTools 'C:/path/to/build-tools' `
  -AndroidJar 'C:/path/to/android-35/android.jar'
```

The build produces `build/Singula-0.2.4.apk`.

---

## 🙏 Acknowledgments & License

- Originally evolved from [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT; not affiliated with DeepSeek).
- Unified coding agent runtime powered by [Open Agent Runtime (`@botiverse/oar`)](https://github.com/botiverse/oar) (Apache-2.0).
- End-to-end encrypted Relay transport powered by [Paseo Relay](https://github.com/getpaseo/paseo) (Apache-2.0).
- DSH integration interoperates with the user's local `dsh` CLI & session logs, and layered memory / Dream consolidation draws architectural inspiration from DSH (`dsh-go`) and [dsh-kimi-mem](https://github.com/mulan2022/dsh-kimi-mem) (no `dsh-go` source code is included).
- Remote coding workbench UX inspired by [T3 Code](https://github.com/pingdotgg/t3code).
- Real-time WebGL Gargantua raymarching shader inspired by [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) and [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine).
- Full third-party notices and licensing: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) · [MIT License](LICENSE).
