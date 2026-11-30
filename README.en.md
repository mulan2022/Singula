# Singula

**Local-first all-in-one AI assistant for Android & Web** · **v0.2.0 · Android 8.0+** · [Changelog](CHANGELOG.md) · [简体中文](README.md)

Singula is a local-first AI client with no required application backend, available as a native Android app and a static web app. It brings together **multi-model AI chat & creation (Chat)**, **native Android perception & automation tools**, a **remote coding workspace (Code)**, and a **real-time WebGL Gargantua cosmic interface**.

All conversations, attachments, memories, diaries, and favorites stay on your device, talking directly to your chosen model providers with your own API keys. Remote coding connects to your computer through **Singula Gateway** over end-to-end encrypted **Singula Relay** — no public IP, port forwarding, or SSH setup required.

> Note: Chat, image generation, attachment vision, speech transcription, Dream memory consolidation, diaries, and compaction send required content to your configured API providers and may incur charges. Local-first means no third-party app backend stores your personal data — it does not mean on-device LLM inference.

---

## Key Features

### 1. Chat · Multi-Model Conversation, Creation & Companion Memory

- **11 Model Providers Out of the Box**
  - Built-in support for **DeepSeek, Claude, OpenAI / ChatGPT, Gemini, Kimi, GLM (Zhipu), Qwen (DashScope), Tencent Hunyuan (TokenHub), Grok (xAI)**, plus **custom OpenAI- and Anthropic-compatible endpoints** with independent per-provider API keys and model lists.
  - Streaming responses, collapsible reasoning, web search, conversation branching & edit-resend, Markdown, syntax highlighting, KaTeX math, Mermaid diagrams, full-text local search, token & cache accounting, and manual/automatic context compaction.
- **AI Image Generation, Reference Editing & Office Artifacts**
  - **Multi-provider AI Drawing**: Supports **Volcengine Seedream** (up to 10 reference images), **Alibaba Qwen-Image** (up to 3 reference images), **OpenAI GPT Image**, and **Google Gemini (Nano Banana)** — seamlessly referencing photos or previously generated images in the conversation.
  - **Downloadable Artifacts**: Ask AI to generate **Excel spreadsheets (`.xlsx`)**, **Word documents (`.docx`)**, and **bar/line chart PNGs** directly inside chat.
  - **Local File Parsing & Chat File Library**: Locally reads images, PDFs (text extraction + on-demand page images), DOCX, XLSX, CSV, Markdown, Python, and TXT; reuse attachments across chats from the built-in file library.
- **Layered Cross-Chat Memory, AI Diary & Intimacy Heatmap**
  - **Folder-Isolated Workspaces**: Each folder maintains its own separate chats, memory bank, and diary timeline, with cross-folder conversation moving.
  - **Layered Memory & Nightly Dream Consolidation**: Pinned memory, structured sections, observations, entity cards, and BM25 recent chat recall.
  - **AI Private Diary & Annual Intimacy Heatmap**: Visualizes daily conversation turns in a GitHub-style annual activity heatmap and lets AI write first-person daily diary cards you can browse on a calendar.
  - **Reply Favorites & Request Snapshots**: Bookmark any specific reply branch (with jump-back highlighting) and optionally inspect sanitized final request JSON snapshots.

### 2. Native Android Phone Tools & Perception

- **Camera Capture (Camera2)**: With user permission, AI can capture photos via the front or rear camera to see and understand the real world.
- **Floating Chat Orb & Native Voice Input**: Keep a compact floating chat bubble over any app; long-press for native microphone speech-to-text, double-tap for replies and screenshot previews.
- **100% Offline Screen OCR Observation**: Powered by on-device ML Kit (Chinese & English), notifying AI only on meaningful text changes and letting AI pull full-screen frames on demand.
- **Autonomous Heartbeat Wakeups & Background Notifications**: Schedule one-shot, fixed-time, interval, or daily AI wakeups with Android heads-up notifications when replies finish in the background.
- **System Intents**: Open URLs, maps, dialer, SMS, email, alarms, calendar events, and Android Share sheets.

### 3. Code · Mobile Remote Coding Workspace (Singula Gateway + Relay)

- **5 Local Coding Harnesses via One Encrypted Relay**
  - Drive **Codex, Claude Code, Kimi Code, Antigravity, and DSH** on your computer over end-to-end encrypted **Singula Relay** (`Noise_NK_25519_ChaChaPoly_SHA256` via Paseo Relay — no public IP or SSH needed).
- **One-Command PC Setup**
  - Run `.\gateway\start-singula.ps1` on Windows (`./gateway/start-singula.sh` on macOS/Linux, or `cd gateway && npm run setup`) to auto-detect installed harnesses, copy your `sgr1.` pairing code to the clipboard, and launch Singula Gateway immediately.
- **Dedicated Code Sidebar & True Multi-Session Multitasking**
  - Switch harnesses right in the sidebar, browse and search sessions grouped by **Open Live Sessions** and **Project Folders**, and create new sessions directly inside any folder.
  - Keep multiple sessions running concurrently in the background, close any session manually, or configure the **auto-close idle timeout** (30 min – 24 h or never) and disconnect safely under **Settings → Code & Relay**.
- **Touch-First Remote Development Flow**
  - Switch models mid-session, tap the composer **■ Pause** button to interrupt a running turn and steer immediately, and upload photos/files straight into the project folder (auto-compressed with 48 KB Relay chunk pacing).
  - Access **Git Changes** (inline diff review with nested Git repo auto-discovery) and **Project Files** directly from the sidebar footer — featuring inline code, image, **offline PDF**, and **sandboxed live HTML / WebGL / 3D previews**, plus Android completion notifications.

### 4. Real-Time WebGL Gargantua UI & Theme Customizer

- Pitch-black cosmic welcome screen rendered with a real-time WebGL Schwarzschild gravitational-lensing black hole shader and smooth flyby camera motion.
- Customize 6 cosmic presets or tune Primary / Highlight / Rim Glow colors, spin speed, tilt, glow, and scale under **Settings → UI Settings**, alongside Light / Dark / System themes and Chinese / English localization.

---

## Getting Started

### 1. Android App

1. Install `Singula-0.2.0.apk` (Android 8.0 / API 26+; same-key builds upgrade in place without losing local data).
2. Open **Settings → Models & API** to add your provider API keys (and optional image generation channel).
3. Enable memory, Dream consolidation, and Diary/Heatmap under **Settings → Chat memory**; enable Camera, Floating Orb, offline OCR, and Heartbeat under **Settings → Phone tools**; customize the cosmic theme under **Settings → UI Settings**.

### 2. One-Command Remote Coding Setup (Code Mode)

On your computer (Node.js 24+ required):

```powershell
# Windows (PowerShell)
.\gateway\start-singula.ps1
```

```sh
# macOS / Linux
./gateway/start-singula.sh
```

It auto-detects installed **Codex / Claude Code / Kimi Code / Antigravity / DSH** runtimes, copies your `sgr1.` pairing code, and starts the gateway. Open **Singula → Code** on your phone, paste the code, and tap **Connect**. See [gateway/README.md](gateway/README.md) for full protocol details.

---

## Local Development & Build

Requires Node.js 22.12+ (Node.js 24+ for `gateway/`) and pnpm:

```sh
pnpm install
pnpm dev
```

Open [http://localhost:8090](http://localhost:8090). Use `pnpm build` to build `dist/`, `pnpm type` for TypeScript checks, and `pnpm lint` for linting.

On Windows, build the Android APK with JDK 21, Android SDK Platform 35, and Android SDK Build Tools:

```powershell
./scripts/build-android.ps1 -Jdk 'C:/path/to/jdk' -BuildTools 'C:/path/to/build-tools' -AndroidJar 'C:/path/to/android-35/android.jar'
```

Output: `build/Singula-0.2.0.apk`.

---

## Credits, References & License

- Originally evolved from [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo); unaffiliated with DeepSeek.
- End-to-end encrypted relay transport powered by [Paseo Relay](https://github.com/getpaseo/paseo) (Apache-2.0).
- Remote coding workflow UX inspired by [T3 Code](https://github.com/pingdotgg/t3code).
- Real-time WebGL Gargantua shader references Schwarzschild null-geodesic raymarching approaches from [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) and [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine).
- See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled third-party notices and [LICENSE](LICENSE) for the MIT License.
