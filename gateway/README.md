# Singula Gateway

Singula Code 0.1.10 adds api.deepseek.com to the bypass list for Gateway-launched DSH only. Other CLIs, including Codex, keep their proxy environment. On startup and every 15 seconds the launcher checks whether the configured proxy TCP port accepts connections. Codex users see a warning until the port recovers. This does not test authentication or reachability beyond the proxy.

Singula Code 0.1.9 uses stable transcript IDs on negotiated connections. Keep the entire private `.local/` directory across upgrades. The Gateway now also keeps cleaned, visible conversation text from successful turns in `.local/continuity/conversation-text.sqlite`. This local file is unencrypted and has no automatic expiry. Switching harnesses shares unseen text with the selected provider on the next prompt. Native tool state, raw attachments and hidden reasoning are excluded. Older excerpts cannot restore text that was already discarded. Long handoffs may cost more or exceed a provider's input limit.


Minimal local Node.js 24 service that exposes OAR-managed **Codex**, **Claude Code**, **Kimi Code**, **Antigravity**, and **DSH** sessions to the Singula Android app over end-to-end encrypted **Singula Relay** (and local WebSocket). It has no accounts or database — a local pairing token is the only credential.

## One-Command Setup (Recommended)

Install **Node.js 24+**, clone or extract the repository, and open a terminal in the repository folder.

Windows (PowerShell or Command Prompt):

```powershell
.\gateway\start-singula.cmd
```

macOS / Linux:

```sh
./gateway/start-singula.sh
```

`start-singula.ps1` also works in PowerShell sessions that allow local scripts. The launchers install the locked dependencies on first run and retry an incomplete installation on the next run.

Gateway installs default to the official HTTPS npm registry via `gateway/.npmrc`. If your network requires a different registry, set `npm_config_registry` for the terminal session before running setup.

Or inside `gateway/`:

```sh
npm install
npm run setup
```

On first run, `npm run setup` creates `.local/config.json` and `.local/relay.json`. It starts the Gateway, prints the private `sgr1.` pairing code, then checks your installed coding harnesses. Paste the code in Singula's model settings or in Singula Code.

Use `npm run setup -- --pair-only` (or `npm run pair`) if you only want to print the pairing code without starting the server.

### Start the Windows CLIProxyAPI console with Gateway

This optional integration uses your installed multi-channel console and its original CLIProxyAPI accounts. In the Gateway folder, create `.local/cliproxy.json` using the absolute paths of the console folder containing `control.py` and the Python interpreter that runs it.

```json
{
  "home": "D:/Apps/codex-api",
  "python": "D:/Apps/Python313/python.exe",
  "showPanel": true
}
```

Run `start-singula.cmd`, `start-singula.ps1`, `npm run setup` or `npm start`. Repeat the launch to reopen a closed console or start a stopped API. The local API keeps its original URL, key and account directory. Set `showPanel` to `false` for background service only. Stopping Gateway leaves the separate API and console running. Pairing-only commands skip both. Keep the private `.local` directory on upgrades. The distribution contains no local account files, machine paths or API keys.

## Run Manually

```sh
npm install
npm start
```

The default endpoint is `ws://127.0.0.1:8787/gateway`; `GET http://127.0.0.1:8787/health` returns `{ "ok": true }` without authentication. Keep the default loopback binding unless the surrounding network is trusted and secured.

If port 8787 is occupied, use the existing Singula Gateway window if it is already running. If another application owns the port, set `SINGULA_GATEWAY_PORT` to an available port or to `0` and run the launcher again.

On first start, the gateway creates `.local/config.json` with a random token, host, and port. It also mirrors the same config to `~/.singula/gateway.json`, which an SSH client can read for automatic pairing without re-entering the token. The token is never printed. Environment variables override file values for one run:

- `SINGULA_GATEWAY_TOKEN`
- `SINGULA_GATEWAY_HOST`
- `SINGULA_GATEWAY_PORT` (`0` asks the OS for an ephemeral port)

## Relay pairing

The gateway starts an outbound connection to `wss://relay.paseo.sh` by default. This does not open a public listening port and does not require Tailscale, router changes, or a Singula account. The hosted relay routes `Noise_NK_25519_ChaChaPoly_SHA256` protected records; prompts, tokens, workspace paths, and file contents are encrypted before they reach the relay. As with any hosted relay, the service can still observe connection metadata.

Generate the private pairing code on the computer:

```sh
npm run pair
```

Paste the `sgr1.` code into **Code → Singula Relay** on the phone. The code contains the gateway token and must be treated as a password. The app stores it only through Android Keystore-backed encryption, not localStorage. Relay pairing is separate from the SSH host, username, and password fields. Set `SINGULA_RELAY_DISABLED=1` to run only the loopback/SSH transport, or set `SINGULA_RELAY_ENDPOINT` and `SINGULA_RELAY_DISABLED` appropriately for a custom deployment (the current mobile CSP allows the default Paseo endpoint).

The stable relay identity is stored in `.local/relay.json`; keep its secret key private. Deleting it creates a new host identity and invalidates old pairing codes. The host reconnects automatically, and each phone receives an independent protected data channel while using the same Gateway protocol below.

Codex, Kimi, and Claude Code must already be installed and authenticated to use their respective runtimes. The gateway probes each independently and reports unavailable installation and authentication states explicitly; it never substitutes another runtime. It does not run login or installation flows.

## Direct connections with Singula Chat 0.2.7 and Singula Code 0.1.12

Keep your existing pairing. In automatic mode the phone first looks for its paired Gateway on the same private IPv4 subnet. Discovery uses a signed query with a fresh nonce on UDP port 47877. A valid query opens a single-use TCP listener for the requesting address for up to three seconds. The phone verifies the signed response and authenticates the Gateway using its pinned public key. The Gateway checks the pairing token inside the encrypted channel. The phone can connect even when the public Relay is unreachable. Cloud models still require Internet access from the PC.

If Wi-Fi isolation, a firewall or a different subnet prevents discovery, automatic mode uses the encrypted Relay to exchange WebRTC descriptions and ICE candidates. The phone tries host candidates first, then [Cloudflare STUN](https://developers.cloudflare.com/realtime/turn/). STUN observes network addresses and ports. It does not carry prompts or file contents. The paired endpoints can learn one another's network addresses.

During WebRTC negotiation, automatic mode carries application traffic over the encrypted Relay. Once both ends switch to the ordered data channel, losing the Relay leaves that channel running. If the channel fails while the original Relay socket is healthy, unacknowledged frames can fall back to that socket with duplicate suppression. If both paths fail, a fresh connection must be set up. Outstanding commands are never replayed across that boundary by the transport. The Gateway pings the Relay every 30 seconds and closes a stale socket after two missed responses.

Set `SINGULA_LAN_DISABLED=1` to turn off local discovery only. Set `SINGULA_P2P=lan` to allow discovery and host candidates without an external STUN lookup, or `SINGULA_P2P=off` to keep paired traffic on the encrypted Relay. The default is `auto`. Setting `SINGULA_RELAY_DISABLED=1` keeps only loopback/SSH and disables discovery too. The optional native WebRTC component runs in a separate child process per paired connection. Local discovery and Relay connections work without it.

For upgrades, stop the existing host after active tasks finish. Keep its `.local` directory and replace only the program files in the same folder. Run `start-singula.cmd` on Windows or `sh start-singula.sh` on Unix to refresh dependencies.

## Protocol

Messages are JSON objects. Send `hello` before every other WebSocket message:

```json
{ "type": "hello", "token": "LOCAL_PAIRING_TOKEN" }
```

A valid hello returns `{ "type": "welcome", "version": "0.1.0", "agents": ["codex", "kimi", "claude", "antigravity", "dsh"] }`. An invalid token returns an `unauthorized` error and closes the socket with code `4001`.

Requests and successful replies:

- `{"type":"agents/list"}` → `agents/list/result` with all three agents' sanitized `installation`, `models`, and optional structured `error` values. One failed probe does not suppress the other agents.
- `{"type":"sessions/list","agent":"codex"}` → `sessions/list/result` with `sessions`, an array of `{id,preview,name,cwd,updatedAt}` native sessions. `agent` is `codex` (the default), `kimi`, or `claude`; `name` and an unavailable `updatedAt` are nullable, and timestamps are Unix seconds.
- `{"type":"session/history","agent":"kimi","nativeSessionId":"..."}` → `session/history/result` with the same `nativeSessionId` and `entries`, an ordered array of `{role:"user"|"assistant",text}` messages. `agent` defaults to `codex`. Non-message and non-text items are omitted.
- `{"type":"session/create","agent":"codex","cwd":"/absolute/project","model":"optional","resume":"optional-native-id"}` → `session/created` with gateway `sessionId` and OAR `nativeSessionId`. Set `agent` to `codex`, `kimi`, or `claude` to select the OAR runtime.
- `{"type":"session/prompt","sessionId":"...","text":"...","inputId":"optional-uuid"}` → `session/prompt/result` with `accepted`, `status`, and the effective `inputId`. Rejections also carry OAR's typed `code`.
- `{"type":"session/abort","sessionId":"..."}` → `session/abort/result` with `accepted` and `status`.
- `{"type":"session/dispose","sessionId":"..."}` → `session/disposed`.
- `{"type":"workspace/list","sessionId":"...","path":"optional/relative/directory","includeDotfiles":false}` → `workspace/list/result` with `sessionId`, normalized `relativePath`, `entries`, and `truncated`. Entries contain `{name,relativePath,type:"directory"|"file",size,mtime}` and are sorted by name with directories first. Dotfiles are omitted unless `includeDotfiles` is true; at most 500 entries are returned. `path` defaults to the workspace root.
- `workspace/read` returns UTF-8 text up to 1 MiB or Base64 previews of images up to 8 MiB and other files up to 16 MiB. Protocol 2 clients use `workspace/download` and a revision key for larger files up to 512 MiB. They use `workspace/upload` for blocks of 192 KiB with a 128 MiB file limit.
- `{"type":"workspace/write","sessionId":"...","path":"relative/upload.pdf","base64":"..."}` → `workspace/write/result` with the stored path, MIME type, and size. Uploads accept arbitrary file types up to 16 MiB, create missing nested directories, and refuse to overwrite an existing file. The same workspace confinement and symlink checks apply before and after directory creation.

Workspace paths always use the cwd recorded by `session/create`; clients cannot select a filesystem root. Absolute paths, `..` traversal, missing read paths, and symlinks resolving outside that root are rejected. Directory listings omit symlinks that escape the workspace. Files are only listed, read, or uploaded through the bounded protocol, never executed by the Gateway.

Codex history requests each start a short-lived `codex app-server` stdio process, initialize it with `experimentalApi: true`, and issue only `thread/list` (limit 100) or `thread/resume` with `excludeTurns: false`. Kimi history requests use a fresh `kimi acp` process, initialize ACP with filesystem and terminal client capabilities disabled, authenticate with `methodId: "login"`, then issue `session/list` or `session/load`. Historical `user_message_chunk` and `agent_message_chunk` text updates become history entries; tool and other updates are ignored. `session/load` reuses the session cwd returned by `session/list`. History reads first try the native `~/.kimi-code/sessions/*/<session-id>/agents/main/wire.jsonl` event log, which remains readable even when another Kimi Code CLI has the session open; ACP `session/load` is the compatibility fallback when no native log exists. The native reader includes only user prompts and assistant text, skips hooks, system messages, thoughts, and tool events, reads at most the newest 16 MiB, and tolerates an incomplete final line while the CLI is writing.

Claude Code history is read directly from native JSONL transcripts under `CLAUDE_CONFIG_DIR/projects`, or `~/.claude/projects` when `CLAUDE_CONFIG_DIR` is unset. Recursive scans return at most the 100 newest files by modification time, with scans bounded to 1,000 files and 32 MiB per file. Session previews use the first ordinary user text; history includes only ordinary user/assistant text and skips metadata, sidechains, tool results, and empty text. Missing transcripts and malformed JSONL produce explicit errors.

History readers never submit a prompt or intentionally mutate a session. Codex and Kimi processes are closed after their responses and killed after an error or timeout, so history replay finishes before a client opens an OAR session with `resume`. Claude transcripts and Kimi native event logs are opened read-only and are never modified.

OAR events are broadcast to every authenticated client as:

```json
{ "type": "session/event", "sessionId": "...", "event": { "kind": "text_delta", "text": "..." } }
```

The gateway subscribes with `session.events(..., { coalesceText: { maxHoldMs: 50 } })`. Control responses and OAR events describe native acknowledgements, not necessarily completed model work; watch `turn_ended` for turn completion.

Protocol failures use `{ "type": "error", "code": "...", "message": "..." }`. Messages and native error details are deliberately fixed/sanitized so secrets and raw runtime failures are not reflected to clients. Errors name the selected agent. As a diagnostic exception, `session_create_failed` may append at most 300 characters of an underlying cwd/model/config error when it contains no credential-like material.

A disconnected WebSocket client does **not** dispose its OAR sessions. Another paired client can continue using their gateway `sessionId`. Sessions end only after explicit `session/dispose` or gateway process shutdown. `resume` is the selected runtime's native conversation id used when opening a session, not the gateway's in-memory id.

## Test

```sh
npm test
```

Tests use `@botiverse/oar/testing`'s `scriptedRuntime`; they do not invoke a real Codex, Kimi, or Claude Code prompt. Kimi history tests use fake stdio JSON-RPC processes and temporary native event-log fixtures, and Claude history tests use temporary JSONL fixtures. Relay tests use a local opaque WebSocket router to verify protected application messages, token secrecy, reconnecting clients, and stable pairing identities. The real server smoke test checks only HTTP health and WebSocket hello/welcome with Relay disabled.
