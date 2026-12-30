<div align="center">

# Singula

**One end-to-end encrypted PC hub that turns your Android phone into both a 5-agent coding workbench (Singula Code) and an embodied native AI companion (Singula Chat).**

**English** · [简体中文](README.zh-CN.md) · [Singula Code Docs](singula-code/README.md) · [Gateway Model Tunnel](docs/gateway-model-api.md) · [Multimodal RAG](docs/semantic-recall.md)

[![Platform](https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white)](https://github.com/mulan2022/Singula/releases)
[![Gateway](https://img.shields.io/badge/Gateway-Node.js%2024%2B-339933?logo=nodedotjs&logoColor=white)](gateway/)
[![Encryption](https://img.shields.io/badge/E2EE-Noise__NK__25519-0F766E)](docs/gateway-model-api.md)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[**Download Latest APKs (GitHub Releases)**](https://github.com/mulan2022/Singula/releases)

</div>

---

## One Hub, Two Standalone Android Apps

| Component | What It Does | Form / Path |
| :--- | :--- | :--- |
| **Singula Code** `v0.1.11` | Mobile coding workbench that controls all 5 local CLI coding harnesses on your PC | Standalone Android App (`local.singula.code`) · [`singula-code/`](singula-code/) |
| **Singula Chat** `v0.2.6` | Native AI companion: 11 cloud providers + PC subscription tunnel + multimodal RAG + Orb / OCR / Camera / Diary | Standalone Android App (`local.deepseek.chat`) · [`src/`](src/) |
| **Singula Gateway** | Zero-config E2EE PC daemon that powers both Singula Code and Singula Chat over one pairing | Local Node.js 24+ daemon · [`gateway/`](gateway/) |

**Upgrading Singula Chat** · Back up important conversations outside the app, then install the signed APK over your existing copy. Leave the app open during the first migration. Uninstalling or clearing app data also removes local snapshots. [Upgrade and recovery guide (Chinese)](docs/local-history-recovery.md)

> **Coexistence**: Singula Code and Singula Chat ship with distinct application IDs and launcher icons, so both install side-by-side on the same phone and share one Singula Gateway.

---

## Singula Code · Five Coding Harnesses, One Phone

<p align="center">
  <img src="docs/assets/code-bento-en.svg" alt="Singula Code — Five Coding Harnesses, One Phone" width="100%" />
</p>

| Harness | Integration & Highlights |
| :---: | :--- |
| <img src="docs/assets/icons/codex.svg" width="28" height="28" alt="Codex" /> | **OpenAI Codex** (CLI & Windows App Server) — Follows live PC sessions every 5s with instant header switching between CLI and App Server. |
| <img src="docs/assets/icons/claude.svg" width="28" height="28" alt="Claude Code" /> | **Anthropic Claude Code** — Multi-session concurrency, mid-stream stop & steer, quota checks, and one-tap [Claude Remote Control](https://code.claude.com/docs/en/remote-control). |
| <img src="docs/assets/icons/antigravity.svg" width="28" height="28" alt="Antigravity" /> | **Google Antigravity (`agy`)** — Auto-discovers local models & logs, inherits Windows user proxy settings, with [Antigravity Remote Control](https://antigravity.google/docs/remote-control) jump. |
| <img src="docs/assets/icons/kimi.svg" width="28" height="28" alt="Kimi Code" /> | **Kimi Code** — Streams ordered tool timelines, patches, and file diffs via OAR with cross-agent branch continuation. |
| <img src="docs/assets/icons/dsh.svg" width="28" height="28" alt="DSH" /> | **DeepSeek Harness (`dsh`)** — Native reader for local `dsh` CLI session logs inside the same unified mobile workbench. |

- **Mid-Thread Agent Handoff**: Switch from Codex to Claude, Antigravity, Kimi, or DSH mid-conversation with automatic 32K context handoff.
- **On-Demand Route Picker**: Toggle **Auto (LAN → WebRTC P2P → Encrypted Relay) / LAN-only / Relay-only** from the top menu.
- **Built for Mobile Code Review**: Ordered tool timeline, color Git Diffs, lazy pinch-zoom originals, fullscreen HTML/PDF previews, and built-in `ai-memory` cross-project MCP.

### How Singula Code Compares (e.g. vs. Orca)

| Dimension | Singula Code | Desktop-First ADEs (e.g. Orca) |
| :--- | :--- | :--- |
| **Setup** | **No sign-up, no login** — scan a QR code and go | Often requires account login or configuring a managed workspace |
| **Existing Sessions** | **Auto-discovers existing PC sessions** in-place — no need to reorganize projects | Built around creating new managed workspaces or Git worktrees inside the tool |
| **Interaction Design** | **Mobile-first** — every layout and gesture designed for phone use (swipeable diffs, lazy pinch-zoom, one-tap route switch) | Desktop-first hub with mobile primarily as a companion monitor/approver |
| **Mobile APK Size** | **Ultra-lightweight** — standalone Android APK is only **1.89 MB** | Mobile package is around **127 MB** |
| **Project Memory & Handoff** | Switch agents anytime mid-thread (32K context handoff) with **unified cross-agent project memory** (project notes + local `ai-memory` knowledge & cross-project MCP) | Supports switching agents to continue conversations, but lacks unified cross-agent project memory like `ai-memory` |

---

## Singula Gateway · One Encrypted PC Hub

- **Zero-Config E2EE**: Pair by QR code with no public IP or port forwarding; the relay only forwards `Noise_NK_25519_ChaChaPoly_SHA256` ciphertext.
- **Chat Subscription-Quota & Image Tunnel**: Co-launches local CLIProxyAPI to stream your PC-logged **Codex / Antigravity / Claude / Gemini / Kimi** subscription quotas and image-gen models (`codex/gpt-image-2`, `antigravity/gemini-3.1-flash-image`, `antigravity/gemini-nano-banana-3`) straight to Singula Chat using SHA-256 `modelDelta` delta sync ([gateway-model-api.md](docs/gateway-model-api.md)).
- **Local Multimodal Text + Image RAG**: Runs `EmbeddingGemma 2` (768-dim) on your PC to index chat text, captionless photos, and AI-generated images into a vector-only local store for fast mobile semantic recall ([semantic-recall.md](docs/semantic-recall.md)).

---

## Singula Chat · Embodied Native AI Companion

- **11 Cloud Providers + Gateway Subscriptions**: Direct API support plus paired-Gateway subscription chat & image generation, with `Temperature / Top P / Top K` controls and partial-output preservation on upstream truncation.
- **Layered Memory, Multimodal RAG & AI Diary**: Automated Dream memory consolidation (entity merging & 30-day decay), cross-chat text+image recall, daily AI diary, intimacy heatmap, and ChatGPT / Claude / Kimi memory import.
- **Embodied Android Tools**: Floating Orb, offline ML Kit OCR screen observer, Camera2 capture, scheduled Heartbeat check-ins, and AI tools to revisit chat files and historical images.

---

## Quick Start

1. **Start the PC Hub**: Run `gateway/start-gateway.cmd` (requires Node.js 24+) to get your pairing QR code.
2. **Install the APK(s)**: Download **Singula Code** and/or **Singula Chat** from [GitHub Releases](https://github.com/mulan2022/Singula/releases).
3. **Scan & Go**: Pair once to control all 5 coding harnesses remotely and unlock subscription models + multimodal RAG in Singula Chat.

### Build From Source

```powershell
# 1. Install dependencies
npm install

# 2. Build Singula Chat APK (set ANDROID_HOME and JAVA_HOME first)
powershell -ExecutionPolicy Bypass -File .\scripts\build-android.ps1

# 3. Build standalone Singula Code APK
powershell -ExecutionPolicy Bypass -File .\singula-code\build.ps1
```

---

## Repository Layout & Attribution

- `src/` + `android/` — Singula Chat web frontend & native Android shell
- `singula-code/` — Standalone Singula Code entry & Android project
- `gateway/` — Desktop Singula Gateway (OAR, Noise E2EE, CLIProxyAPI tunnel, `EmbeddingGemma 2` RAG)

Licensed under the [MIT License](LICENSE). Third-party components and official brand icon attributions are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Not affiliated with DeepSeek, OpenAI, Anthropic, Google, or Moonshot AI.
