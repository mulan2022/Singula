import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_BUFFERED_STDOUT = 16 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const SAFE_SESSION_ID = /^[a-zA-Z0-9._-]+$/;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveAntigravityCommand({ env = process.env, platform = process.platform, homeDir = os.homedir(), exists = existsSync } = {}) {
  const configured = env.OAR_ANTIGRAVITY_BIN?.trim();
  if (configured) return configured;
  const candidate = platform === 'win32'
    ? path.win32.join(env.LOCALAPPDATA?.trim() || path.win32.join(homeDir, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
    : path.posix.join(homeDir, '.local', 'bin', 'agy');
  return exists(candidate) ? candidate : 'agy';
}

export function antigravityHistoryArgs(env = process.env) {
  const geminiHome = env.GEMINI_HOME?.trim();
  return ['acp', '--process-per-session', ...(geminiHome ? ['--gemini-dir', geminiHome] : [])];
}

class StdioJsonRpc {
  #buffer = '';
  #child;
  #closing = false;
  #exited = false;
  #nextId = 1;
  #onNotification;
  #pending = new Map();
  #rejectFailure;
  #resolveExit;

  constructor(child, onNotification) {
    this.#child = child;
    this.#onNotification = onNotification;
    this.failure = new Promise((resolve, reject) => {
      this.#rejectFailure = reject;
    });
    this.exited = new Promise((resolve) => {
      this.#resolveExit = resolve;
    });

    child.stdout.on('data', (chunk) => this.#readStdout(chunk));
    child.stdin.on('error', (error) => this.#fail(new Error('Antigravity ACP stdin failed.', { cause: error })));
    child.once('error', (error) => this.#fail(new Error('Antigravity ACP process failed.', { cause: error })));
    child.once('exit', (code, signal) => {
      this.#exited = true;
      this.#resolveExit();
      if (!this.#closing) {
        this.#fail(new Error(`Antigravity ACP exited before answering (code=${code}, signal=${signal}).`));
      }
    });
  }

  request(method, params) {
    const id = this.#nextId++;
    const promise = new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject });
    });
    try {
      this.#write({ jsonrpc: '2.0', id, method, params });
    } catch (error) {
      this.#pending.delete(id);
      throw error;
    }
    return promise;
  }

  async close(force = false) {
    if (this.#closing) return;
    this.#closing = true;
    try {
      this.#child.stdin.end();
    } catch {
      // Process termination below is the fallback for a broken stdio pipe.
    }

    if (!this.#exited && force) this.#kill();
    if (!this.#exited && !await this.#waitForExit(250)) this.#kill();
    if (!this.#exited) await this.#waitForExit(1_000);
  }

  #write(message) {
    if (this.#closing || this.#exited) throw new Error('Antigravity ACP is not available.');
    this.#child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8');
  }

  #readStdout(chunk) {
    this.#buffer += chunk.toString('utf8');
    if (this.#buffer.length > MAX_BUFFERED_STDOUT) {
      this.#fail(new Error('Antigravity ACP response exceeded the buffered output limit.'));
      return;
    }

    let newline;
    while ((newline = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line === '') continue;

      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        this.#fail(new Error('Antigravity ACP returned invalid JSON-RPC.', { cause: error }));
        return;
      }
      if (message === null || typeof message !== 'object') continue;
      if (message.id === undefined && typeof message.method === 'string') {
        this.#onNotification(message);
        continue;
      }
      if (!this.#pending.has(message.id)) continue;

      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error !== undefined) {
        pending.reject(new Error(`Antigravity ACP ${pending.method} request failed.`, { cause: message.error }));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  #fail(error) {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#rejectFailure(error);
  }

  #kill() {
    try {
      this.#child.kill();
    } catch {
      // The exit wait remains bounded even if the process already disappeared.
    }
  }

  async #waitForExit(timeoutMs) {
    if (this.#exited) return true;
    await Promise.race([this.exited, delay(timeoutMs)]);
    return this.#exited;
  }
}

/** Run one read-only request against a fresh Antigravity ACP process. */
export async function runAntigravityAcp(method, params, {
  onNotification = () => {},
  spawnProcess = spawn,
  env = process.env,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const command = resolveAntigravityCommand({ env, platform });
  const args = antigravityHistoryArgs(env);
  const child = spawnProcess(command, args, {
    shell: platform === 'win32' && command === 'agy',
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const rpc = new StdioJsonRpc(child, onNotification);
  let timer;
  let failed = false;

  const operation = async () => {
    await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    return rpc.request(method, params);
  };
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Antigravity ACP timed out after ${timeoutMs} ms.`)), timeoutMs);
  });

  try {
    return await Promise.race([operation(), timeout, rpc.failure]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    clearTimeout(timer);
    try {
      await rpc.close(failed);
    } catch {
      // Cleanup is best-effort and never replaces the request result or failure.
    }
  }
}

export function normalizeAntigravityCwd(rawCwd, platform = process.platform) {
  if (typeof rawCwd !== 'string' || rawCwd === '') return '';
  if (rawCwd.startsWith('file://')) {
    try {
      return fileURLToPath(rawCwd, { windows: platform === 'win32' });
    } catch {
      return '';
    }
  }
  let decoded = rawCwd;
  if (decoded.includes('%')) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep raw value when percent-encoding is malformed.
    }
  }
  if (platform === 'win32') {
    const winMatch = decoded.match(/^\/([a-zA-Z]:\/.*)$/);
    if (winMatch) {
      return winMatch[1].replace(/\//g, '\\');
    }
  }
  return decoded;
}

function antigravityDataDir(env, homeDir) {
  return path.join(env.GEMINI_HOME?.trim() || path.join(homeDir, '.gemini'), 'antigravity');
}

function readNativeSessions(dataDir, limit) {
  const index = path.join(dataDir, 'conversation_summaries.db');
  if (!existsSync(index)) return [];
  let db;
  try {
    db = new DatabaseSync(index, { readOnly: true });
    return db.prepare(`
      SELECT conversation_id, title, preview, workspace_uris, last_modified_time
      FROM conversation_summaries
      WHERE step_count > 0 AND nesting_depth = 0
      ORDER BY last_modified_time DESC
      LIMIT ?
    `).all(limit).map((row) => {
      let cwd = '';
      try {
        const workspaces = JSON.parse(row.workspace_uris);
        if (Array.isArray(workspaces)) cwd = workspaces.find((uri) => typeof uri === 'string') ?? '';
      } catch {
        // A malformed workspace does not prevent the conversation from appearing.
      }
      return {
        sessionId: row.conversation_id, title: row.title || row.preview,
        cwd, updatedAt: row.last_modified_time,
      };
    });
  } catch {
    // Older installs and temporarily unavailable indexes can still use ACP.
    return [];
  } finally {
    db?.close();
  }
}

function extractUserRequestText(content) {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (match) return match[1].trim();
  return content.trim();
}

export async function readNativeAntigravityTranscript(sessionId, { env = process.env, homeDir = os.homedir() } = {}) {
  if (typeof sessionId !== 'string' || !SAFE_SESSION_ID.test(sessionId)) return null;
  const transcriptPath = path.join(antigravityDataDir(env, homeDir), 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');

  let info;
  try {
    info = await stat(transcriptPath);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;

  const start = Math.max(0, info.size - MAX_TRANSCRIPT_BYTES);
  const length = info.size - start;
  const buffer = Buffer.alloc(length);
  const handle = await open(transcriptPath, 'r');
  try {
    await handle.read(buffer, 0, length, start);
  } finally {
    await handle.close();
  }

  let raw = buffer.toString('utf8');
  if (start > 0) {
    const firstNewline = raw.indexOf('\n');
    raw = firstNewline === -1 ? '' : raw.slice(firstNewline + 1);
  }

  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (record?.type === 'USER_INPUT' && record?.source === 'USER_EXPLICIT' && typeof record.content === 'string') {
      const text = extractUserRequestText(record.content);
      if (text) entries.push({ role: 'user', text });
    } else if (record?.type === 'PLANNER_RESPONSE' && record?.source === 'MODEL' && typeof record.content === 'string') {
      const text = record.content.trim();
      if (text) entries.push({ role: 'assistant', text });
    }
  }
  return entries;
}

function mapSession(session, platform = process.platform) {
  const updatedAt = typeof session.updatedAt === 'string'
    ? Date.parse(session.updatedAt)
    : typeof session.updatedAt === 'number' ? session.updatedAt * 1_000 : Number.NaN;
  return {
    id: session.sessionId,
    preview: session.title ?? '',
    name: session.title ?? null,
    cwd: normalizeAntigravityCwd(session.cwd ?? '', platform),
    updatedAt: Number.isFinite(updatedAt) ? Math.floor(updatedAt / 1_000) : null,
  };
}

function mapEntries(updates) {
  const entries = [];
  for (const update of updates) {
    const role = update?.sessionUpdate === 'user_message_chunk'
      ? 'user'
      : update?.sessionUpdate === 'agent_message_chunk' ? 'assistant' : undefined;
    if (role === undefined || update.content?.type !== 'text' || typeof update.content.text !== 'string') continue;
    if (update.content.text !== '') entries.push({ role, text: update.content.text });
  }
  return entries;
}

export class AntigravityHistory {
  #cwd;
  #env;
  #homeDir;
  #platform;
  #runner;
  #sessionCwds = new Map();

  constructor({
    runner = runAntigravityAcp,
    cwd = process.cwd(),
    env = process.env,
    homeDir = os.homedir(),
    platform = process.platform,
  } = {}) {
    this.#runner = runner;
    this.#cwd = cwd;
    this.#env = env;
    this.#homeDir = homeDir;
    this.#platform = platform;
  }

  async listThreads(limit = 100) {
    if (limit <= 0) return [];
    let rows = readNativeSessions(antigravityDataDir(this.#env, this.#homeDir), limit);
    if (rows.length === 0) {
      const result = await this.#runner('session/list', {}, { env: this.#env, platform: this.#platform });
      if (!Array.isArray(result?.sessions)) throw new Error('Antigravity returned an invalid session list.');
      rows = result.sessions.slice(0, limit);
    }
    const sessions = rows.map((session) => mapSession(session, this.#platform));
    for (const session of sessions) {
      if (typeof session.cwd === 'string' && session.cwd !== '') this.#sessionCwds.set(session.id, session.cwd);
    }
    return sessions;
  }

  async watch(id) {
    const entries = await readNativeAntigravityTranscript(id, { env: this.#env, homeDir: this.#homeDir });
    if (entries !== null) return { entries };
  }

  async readThread(nativeSessionId) {
    const nativeEntries = await readNativeAntigravityTranscript(nativeSessionId, {
      env: this.#env,
      homeDir: this.#homeDir,
    });
    if (nativeEntries !== null) {
      return nativeEntries;
    }
    const updates = [];
    await this.#runner('session/load', {
      sessionId: nativeSessionId,
      cwd: this.#sessionCwds.get(nativeSessionId) ?? this.#cwd,
      mcpServers: [],
    }, {
      env: this.#env,
      platform: this.#platform,
      onNotification: (notification) => {
        if (notification.method === 'session/update') updates.push(notification.params?.update);
      },
    });
    return mapEntries(updates);
  }
}
