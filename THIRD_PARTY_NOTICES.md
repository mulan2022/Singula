# Third-Party Notices & Attributions

Singula is distributed under the [MIT License](LICENSE). This project builds upon and integrates the open-source libraries, runtime components, and architectural references listed below.

---

## Base Project

- **DeepSeek chat-demo** — Base web chat client from which Singula originally evolved (not affiliated with DeepSeek):
  https://github.com/deepseek-ai/chat-demo  
  Licensed under the MIT License.

---

## Remote Coding & Gateway Components

- Chat transfer uses [uqr 0.1.2](https://github.com/unjs/uqr) under MIT (see `android/ocr-licenses/uqr.txt`) and [jsQR 1.4.0](https://github.com/cozmo/jsQR) under Apache 2.0 (see `android/ocr-licenses/Apache-2.0.txt`).

- **Open Agent Runtime (`@botiverse/oar` 0.129.0)** — Unified programming interface for controlling and observing coding agent harnesses (Codex, Claude Code, Kimi Code, Antigravity) in `gateway/`:
  https://github.com/botiverse/oar  
  Licensed under the Apache License 2.0.
- **Paseo Relay (`@getpaseo/relay` 0.17.4)** and its Noble cryptography dependencies — End-to-end encrypted Singula Relay transport (`Noise_NK_25519_ChaChaPoly_SHA256`) in the Web app and Gateway:
  https://github.com/getpaseo/paseo/tree/main/packages/relay  
  Licensed under the Apache License 2.0. The hosted relay only routes protected ciphertext; pairing credentials remain in Android Keystore-backed storage.
- **ws (`ws` 8.23.0)** — Local WebSocket server in `gateway/`:
  https://github.com/websockets/ws  
  Licensed under the MIT License.
- **JSch 0.2.26** (maintained by mwiede) — SSH transport and port forwarding on Android:
  https://github.com/mwiede/jsch  
  Licensed under a BSD-style license. Pinned and SHA-256 checked by `scripts/prepare-ssh.ps1` (see `scripts/ssh-dependencies.json`).
- **OkHttp 4.12.0 and Okio 3.6.0** — Local Gateway WebSocket & HTTP client on Android:
  https://github.com/square/okhttp and https://github.com/square/okio  
  Licensed under the Apache License 2.0. Pinned and SHA-256 checked by `scripts/prepare-ssh.ps1` (see `scripts/ssh-dependencies.json`).

---

## Offline OCR Components (Android)

The Android OCR observer uses ML Kit's bundled Chinese text recognizer. Recognition runs on the device; the OCR engine does not require Google Play services or an OCR cloud API.

- **ML Kit Text Recognition v2 Chinese 16.0.1** and its bundled Latin/Chinese models:
  https://developers.google.com/ml-kit/vision/text-recognition/v2/android  
  Subject to the ML Kit Terms of Service: https://developers.google.com/ml-kit/terms
- The ML Kit, Google Play services, AndroidX, Firebase, Kotlin, and related transitive dependencies are distributed with their respective license notices. AAR-provided `third_party_licenses.txt` / `third_party_licenses.json` files are included in the APK's OCR assets.

All OCR dependencies are pinned and SHA-256 checked by `scripts/prepare-ocr.ps1` (see `scripts/ocr-dependencies.json`).

---

## Web UI, Rendering & Document Generation Libraries

- **React & React DOM** (MIT) — https://github.com/facebook/react
- **Zustand** (MIT) — https://github.com/pmndrs/zustand
- **idb** (ISC) — https://github.com/jakearchibald/idb
- **PDF.js (`pdfjs-dist`)** (Apache-2.0) — https://github.com/mozilla/pdf.js
- **KaTeX** (MIT) — https://github.com/KaTeX/KaTeX
- **Mermaid** (MIT) — https://github.com/mermaid-js/mermaid
- **PrismJS** (MIT) — https://github.com/PrismJS/prism
- **micromark & mdast-util** (MIT) — https://github.com/micromark/micromark
- **ExcelJS** (MIT) — https://github.com/exceljs/exceljs
- **docx** (MIT) — https://github.com/dolanmiu/docx
- **Chart.js** (MIT) — https://github.com/chartjs/Chart.js
- **fflate** (MIT) — https://github.com/101arrowz/fflate
- **clsx** (MIT) — https://github.com/lukeed/clsx
- **LobeHub Icons (`@lobehub/icons-static-svg`)** (MIT) — https://github.com/lobehub/lobe-icons (official AI brand SVG icons embedded in README documentation assets under `docs/assets/`)

---

## Protocol, CLI & Architectural References (No Source Code Included)

- **DSH (`dsh` / `dsh-go`)** — Singula Gateway interoperates with a user's locally installed `dsh` CLI and includes an independent Node.js reader for concatenated `.jsonl.zstd` session logs (`gateway/src/dsh-history.js`); Singula's layered cross-chat memory and Dream consolidation workflow also draw architectural inspiration from DSH and [dsh-kimi-mem](https://github.com/mulan2022/dsh-kimi-mem). No `dsh` / `dsh-go` source code is included in this repository.
- **T3 Code** (https://github.com/pingdotgg/t3code) — Workflow inspiration for remote Git diff review, multi-session switching, and completion notifications.
- **Gargantua WebGL Shaders** (https://github.com/rinDBeans/gargantua, https://github.com/borhanihesam10-beep/Gargantua-Web-Based-Graphics-Engine) — Schwarzschild null-geodesic gravitational-lensing raymarching reference for the cosmic home screen.
