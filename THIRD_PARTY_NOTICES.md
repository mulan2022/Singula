# Offline OCR components

The Android OCR observer uses ML Kit's bundled Chinese text recognizer.
Recognition runs on the device; the OCR engine does not require Google Play
services or an OCR cloud API.

- ML Kit Text Recognition v2 Chinese 16.0.1 and its bundled Latin/Chinese models:
  https://developers.google.com/ml-kit/vision/text-recognition/v2/android
  Subject to the ML Kit Terms of Service: https://developers.google.com/ml-kit/terms
- The ML Kit, Google Play services, AndroidX, Firebase, Kotlin and related
  transitive dependencies are distributed with their respective license notices.
  AAR-provided `third_party_licenses.txt` / `third_party_licenses.json` files are
  included in the APK's OCR assets.

All dependencies are pinned and SHA-256 checked by scripts/prepare-ocr.ps1.
The dependency list and mirror URLs are in scripts/ocr-dependencies.json.

# Remote Code components

- JSch 0.2.26, maintained by mwiede, for SSH transport and port forwarding:
  https://github.com/mwiede/jsch
  Licensed under a BSD-style license. The dependency is pinned and SHA-256
  checked by scripts/prepare-ssh.ps1; see scripts/ssh-dependencies.json.
- OkHttp 4.12.0 and Okio 3.6.0, for the local Gateway WebSocket client:
  https://github.com/square/okhttp and https://github.com/square/okio
  Licensed under Apache License 2.0. Pinned and SHA-256 checked by
  scripts/prepare-ssh.ps1; see scripts/ssh-dependencies.json.
- Paseo Relay 0.17.4 and its Noble cryptography dependencies, for the optional
  end-to-end encrypted Singula Relay transport in the Web app and Gateway:
  https://github.com/getpaseo/paseo/tree/main/packages/relay
  Licensed under Apache License 2.0. The hosted relay only routes protected
  ciphertext; pairing credentials remain in Android Keystore-backed storage.
