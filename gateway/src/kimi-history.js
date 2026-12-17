import { spawn } from 'node:child_process';
import { KimiTranscript } from './kimi-transcript.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BUFFERED_STDOUT = 16 * 1024 * 1024;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    child.stdin.on('error', (error) => this.#fail(new Error('Kimi ACP stdin failed.', { cause: error })));
    child.once('error', (error) => this.#fail(new Error('Kimi ACP process failed.', { cause: error })));
    child.once('exit', (code, signal) => {
      this.#exited = true;
      this.#resolveExit();
      if (!this.#closing) {
        this.#fail(new Error(`Kimi ACP exited before answering (code=${code}, signal=${signal}).`));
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
    if (this.#closing || this.#exited) throw new Error('Kimi ACP is not available.');
    this.#child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8');
  }

  #readStdout(chunk) {
    this.#buffer += chunk.toString('utf8');
    if (this.#buffer.length > MAX_BUFFERED_STDOUT) {
      this.#fail(new Error('Kimi ACP response exceeded the buffered output limit.'));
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
        this.#fail(new Error('Kimi ACP returned invalid JSON-RPC.', { cause: error }));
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
        pending.reject(new Error(`Kimi ACP ${pending.method} request failed.`, { cause: message.error }));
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

/** Run one read-only request against a freshly authenticated Kimi ACP process. */
export async function runKimiAcp(method, params, {
  onNotification = () => {},
  spawnProcess = spawn,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const child = spawnProcess('kimi', ['acp'], {
    shell: platform === 'win32',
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
    await rpc.request('authenticate', { methodId: 'login' });
    return rpc.request(method, params);
  };
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Kimi ACP timed out after ${timeoutMs} ms.`)), timeoutMs);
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

function mapSession(session) {
  const updatedAt = typeof session.updatedAt === 'string' ? Date.parse(session.updatedAt) : Number.NaN;
  return {
    id: session.sessionId,
    preview: session.title ?? '',
    name: session.title ?? null,
    cwd: session.cwd,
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

export class KimiHistory {
  #cwd;
  #runner;
  #sessionCwds = new Map();
  #transcripts;

  constructor({ runner = runKimiAcp, transcripts = new KimiTranscript(), cwd = process.cwd() } = {}) {
    this.#runner = runner;
    this.#transcripts = transcripts;
    this.#cwd = cwd;
  }

  async listThreads(limit = 100) {
    const local = this.#runner === runKimiAcp && await this.#transcripts.localSessions?.(limit).catch(() => []);
    const result = local?.length ? { sessions: local } : await this.#runner('session/list', {});
    if (!Array.isArray(result?.sessions)) throw new Error('Kimi returned an invalid session list.');
    const sessions = (await this.#transcripts.visibleSessions(result.sessions, limit)).map(mapSession);
    for (const session of sessions) {
      if (typeof session.cwd === 'string' && session.cwd !== '') this.#sessionCwds.set(session.id, session.cwd);
    }
    return sessions;
  }

  async forkThread(nativeSessionId, cwd) {
    const result = await this.#runner('session/fork', {
      sessionId: nativeSessionId,
      cwd,
      mcpServers: [],
    });
    if (typeof result?.sessionId !== 'string' || result.sessionId === '') {
      throw new Error('Kimi did not return a forked session id.');
    }
    return result.sessionId;
  }

  async watch(id) {
    const entries = await this.#transcripts.readThread(id);
    if (entries !== undefined) return { entries };
  }

  async readThread(nativeSessionId) {
    // Native logs remain readable while another CLI has the session locked,
    // and reading them first avoids spawning an ACP process for normal history.
    const entries = await this.#transcripts.readThread(nativeSessionId);
    if (entries !== undefined) return entries;

    const updates = [];
    await this.#runner('session/load', {
      sessionId: nativeSessionId,
      cwd: this.#sessionCwds.get(nativeSessionId) ?? this.#cwd,
      mcpServers: [],
    }, {
      onNotification: (notification) => {
        if (notification.method === 'session/update') updates.push(notification.params?.update);
      },
    });
    return mapEntries(updates);
  }
}
