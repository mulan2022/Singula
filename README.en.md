# Singula

**Local-first all-in-one AI assistant for Android & Web** · **v0.2.0 · Android 8.0+** · [Changelog](CHANGELOG.md) · [简体中文](README.md)

Singula is a local-first AI client with no required application backend, available as an Android app and a static web app. It combines **multi-model chat**, **folder-isolated cross-chat memory**, **native Android phone tools (floating orb, offline OCR, Heartbeat wakeups)**, a **remote coding workspace (Codex, Claude Code, Kimi, Antigravity)**, and a **real-time WebGL Gargantua cosmic interface**.

Conversations, attachments, favorites, and memory stay on your device, connecting directly to your chosen model providers using your own API keys. Remote coding connects to your computer through **Singula Gateway** over an end-to-end encrypted Relay or SSH.

> Note: Chat, attachments, speech, Dream consolidation, compaction, and image analysis send required content to your configured API providers and may incur charges. Local storage does not mean local LLM inference.

## Highlights in v0.2.0

- **Real-time WebGL Gargantua Home & UI Settings**: Pitch-black cosmic welcome screen powered by a Schwarzschild gravitational-lensing fragment shader with smooth spacecraft-flyby camera interaction. Customize 6 cosmic presets, custom colors (Primary / Highlight / Rim Glow), spin speed, tilt, glow, and scale under **Settings → UI Settings**.
- **Remote Coding Workspace (Code + Singula Gateway)**:
  - Drive **Codex, Claude Code, Kimi, and Antigravity** running on your computer over **Singula Relay (E2EE, no public IP needed)** or **SSH**.
  - Includes native session history & search, workspace file browsing/preview/upload, **live Git Diff review**, **multi-session switching**, quick-prompt chips, and **Android heads-up completion notifications**.
- **Multi-Model Local-First Chat**: Supports DeepSeek, Claude, OpenAI, Gemini, Kimi, GLM, Qwen, and custom OpenAI-compatible APIs with streaming, branching, Markdown, syntax highlighting, KaTeX, Mermaid, local search, favorites, token accounting, and manual/automatic compaction.
- **Cross-Chat Memory & Folder Isolation**: Pinned memory, sections, observations, entities, BM25 recent recall, nightly Dream consolidation, and cross-folder conversation moving.
- **Native Android Phone Tools**: Floating chat orb, offline ML Kit OCR screen observation, AI-scheduled Heartbeat wakeups, and system shortcuts.

## Getting Started

1. Install `Singula-0.2.0.apk` (Android 8.0 / API 26+; same-key builds update in place without losing local data).
2. Open **Settings → Models & API** to configure your API keys, and **Settings → UI Settings** to customize the cosmic theme.
3. Enable memory under **Settings → Chat memory** and Android capabilities under **Settings → Phone tools**.
4. For remote coding, run `npm start` and `npm run pair` inside `gateway/` on your computer, then paste the `sgr1.` pairing code into **Code → Singula Relay** on your phone.

## Run Locally & Build

Requires Node.js 22.12+ (Node.js 24+ for Gateway) and pnpm:

```sh
pnpm install
pnpm dev
```

Open [http://localhost:8090](http://localhost:8090). Use `pnpm build` for `dist/`, `pnpm type` for TypeScript checks, and `pnpm lint` for linting.

On Windows, build the Android APK with JDK 21, Android SDK Platform 35, and Android SDK Build Tools:

```powershell
./scripts/build-android.ps1 -Jdk 'C:/path/to/jdk' -BuildTools 'C:/path/to/build-tools' -AndroidJar 'C:/path/to/android-35/android.jar'
```

Output: `build/Singula-0.2.0.apk`.

## Credits, References & License

- Originally evolved from [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo); unaffiliated with DeepSeek.
- End-to-end encrypted relay transport powered by [Paseo Relay](https://github.com/getpaseo/paseo) (Apache-2.0).
- Remote coding workflow UX (Git diff review, multi-session switching, completion alerts) inspired by [T3 Code](https://github.com/pingdotgg/t3code).
- Real-time WebGL Gargantua shader references Schwarzschild null-geodesic raymarching approaches from [rinDBeans/gargantua](https://github.com/rinDBeans/gargantua) and [Gargantua-Web-Based-Graphics-Engine](https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine).
- See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled Android/Java/OCR notices and [LICENSE](LICENSE) for the MIT License.
