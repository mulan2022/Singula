import { CodexLocal } from './external-sessions.js';
import { spawn } from 'node:child_process';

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
  #pending = new Map();
  #rejectFailure;
  #resolveExit;

  constructor(child) {
    this.#child = child;
    this.failure = new Promise((resolve, reject) => {
      this.#rejectFailure = reject;
    });
    this.exited = new Promise((resolve) => {
      this.#resolveExit = resolve;
    });

    child.stdout.on('data', (chunk) => this.#readStdout(chunk));
    child.stdin.on('error', (error) => this.#fail(new Error('Codex app-server stdin failed.', { cause: error })));
    child.once('error', (error) => this.#fail(new Error('Codex app-server process failed.', { cause: error })));
    child.once('exit', (code, signal) => {
      this.#exited = true;
      this.#resolveExit();
      if (!this.#closing) {
        this.#fail(new Error(`Codex app-server exited before answering (code=${code}, signal=${signal}).`));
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

  notify(method) {
    this.#write({ jsonrpc: '2.0', method });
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
    if (this.#closing || this.#exited) throw new Error('Codex app-server is not available.');
    this.#child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8');
  }

  #readStdout(chunk) {
    this.#buffer += chunk.toString('utf8');
    if (this.#buffer.length > MAX_BUFFERED_STDOUT) {
      this.#fail(new Error('Codex app-server response exceeded the buffered output limit.'));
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
        this.#fail(new Error('Codex app-server returned invalid JSON-RPC.', { cause: error }));
        return;
      }
      if (message === null || typeof message !== 'object' || !this.#pending.has(message.id)) continue;

      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error !== undefined) {
        pending.reject(new Error(`Codex app-server ${pending.method} request failed.`, { cause: message.error }));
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

/** Run one read-only request against a freshly initialized Codex app-server. */
export async function runCodexAppServer(method, params, {
  spawnProcess = spawn,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const child = spawnProcess('codex', ['app-server'], {
    shell: platform === 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const rpc = new StdioJsonRpc(child);
  let timer;
  let failed = false;

  const operation = async () => {
    await rpc.request('initialize', {
      clientInfo: { name: 'singula-gateway', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    rpc.notify('initialized');
    return rpc.request(method, params);
  };
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Codex app-server timed out after ${timeoutMs} ms.`)), timeoutMs);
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

function mapThread(thread) {
  return {
    id: thread.id,
    preview: thread.preview,
    name: thread.name ?? null,
    cwd: thread.cwd,
    updatedAt: thread.updatedAt,
  };
}

function mapEntries(thread) {
  const entries = [];
  for (const turn of thread?.turns ?? []) {
    for (const item of turn?.items ?? []) {
      if (item?.type === 'userMessage') {
        const text = (item.content ?? [])
          .filter((part) => part?.type === 'text' && typeof part.text === 'string')
          .map((part) => part.text)
          .join('\n');
        if (text !== '') entries.push({ role: 'user', text });
      } else if (item?.type === 'agentMessage' && typeof item.text === 'string') {
        entries.push({ role: 'assistant', text: item.text });
      }
    }
  }
  return entries;
}

export class CodexHistory {
  #runner;

  constructor({ runner = runCodexAppServer, local = runner === runCodexAppServer ? new CodexLocal() : undefined } = {}) {
    this.local = local;
    this.#runner = runner;
  }

  async watch(id) {
    return this.local?.read(id).catch(() => undefined);
  }

  async listThreads(limit = 100) {
    try {
      const sessions = this.local?.list(limit);
      if (sessions?.length) return sessions;
    } catch { /* Local schema unavailable. Use the official transport. */ }
    const result = await this.#runner('thread/list', { limit });
    if (!Array.isArray(result?.data)) throw new Error('Codex returned an invalid thread list.');
    return result.data.map(mapThread);
  }

  async readThread(nativeSessionId) {
    const snapshot = await this.watch(nativeSessionId);
    if (snapshot?.entries.length) return snapshot.entries;
    const result = await this.#runner('thread/read', { threadId: nativeSessionId, includeTurns: true });
    return mapEntries(result?.thread);
  }
}
