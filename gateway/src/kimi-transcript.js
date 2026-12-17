import { createReadStream } from 'node:fs';
import { open, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// Kimi creates a wire log for session/new even when the client only reads its model menu.
const STARTUP_RECORDS = new Set([
  'metadata', 'config.update', 'tools.set_active_tools', 'mcp.tools_discovered', 'permission.set_mode',
  'environment.set_binding', 'profile.bind', 'plan_mode.cancel', 'changeNotifier.snapshot',
]);

const wirePath = (sessionDir) => path.join(sessionDir, 'agents', 'main', 'wire.jsonl');

async function isUnstartedSession(sessionDir, id) {
  try {
    const state = JSON.parse(await readFile(path.join(sessionDir, 'state.json'), 'utf8'));
    return state?.version === 2 && state.id === id && !state.lastPrompt && !state.title &&
      state.isCustomTitle === false && state.agents && Object.keys(state.agents).length === 0;
  } catch {
    return false;
  }
}

async function onlyStartupRecords(sessionDir, id) {
  let handle;
  try {
    handle = await open(wirePath(sessionDir), 'r');
    const { size } = await handle.stat();
    // Leave a session visible when the native file cannot prove it has no conversation.
    if (!size || size > 256 * 1024) return false;
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes, 0, size, 0);
    if (bytesRead !== size || bytes.at(-1) !== 10) return false;
    const lines = bytes.toString('utf8').trimEnd().split('\n');
    return JSON.parse(lines[0])?.type === 'metadata' &&
      lines.every((line) => STARTUP_RECORDS.has(JSON.parse(line)?.type));
  } catch (error) {
    return error?.code === 'ENOENT' && await isUnstartedSession(sessionDir, id);
  } finally {
    await handle?.close().catch(() => {});
  }
}

function textContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}

function isWantedRecord(line) {
  return line.includes('"type":"turn.prompt"')
    || line.includes('"type":"context.clear"')
    || (line.includes('"type":"context.append_loop_event"')
      && line.includes('"type":"content.part"')
      && line.includes('"type":"text"'));
}

async function readWireTranscript(file, maxBytes) {
  const entries = [];
  const handle = await open(file, 'r');
  let size;
  try {
    size = (await handle.stat()).size;
  } finally {
    await handle.close();
  }

  const start = Math.max(0, size - maxBytes);
  let discardPartialLine = start > 0;
  const input = createReadStream(file, { encoding: 'utf8', start });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let trailingParseError;

  try {
    for await (const line of lines) {
      if (discardPartialLine) {
        discardPartialLine = false;
        continue;
      }
      if (trailingParseError !== undefined && line.trim() !== '') {
        throw new Error('Kimi transcript contains a malformed JSONL record.', { cause: trailingParseError });
      }
      if (!isWantedRecord(line)) continue;

      let record;
      try {
        record = JSON.parse(line);
      } catch (error) {
        // A running CLI can leave only its newest, still-being-appended line incomplete.
        trailingParseError = error;
        continue;
      }

      if (record.type === 'context.clear') {
        entries.length = 0;
      } else if (record.type === 'turn.prompt' && record.origin?.kind === 'user') {
        const text = textContent(record.input);
        if (text !== '') entries.push({ role: 'user', text });
      } else if (record.type === 'context.append_loop_event'
        && record.event?.type === 'content.part'
        && record.event.part?.type === 'text'
        && typeof record.event.part.text === 'string'
        && record.event.part.text !== '') {
        entries.push({ role: 'assistant', text: record.event.part.text });
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }

  return entries;
}

/** Locate and read Kimi Code's native main-agent event log without locking a session. */
export class KimiTranscript {
  #maxBytes;
  #rootDir;

  constructor({
    rootDir = path.join(process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code'), 'sessions'),
    maxBytes = 16 * 1024 * 1024,
  } = {}) {
    this.#rootDir = rootDir;
    this.#maxBytes = maxBytes;
  }

  async #findSessionDirs(sessionIds) {
    const found = new Map();
    let workspaces;
    try {
      workspaces = await readdir(this.#rootDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return found;
      throw error;
    }

    for (const workspace of workspaces) {
      if (!workspace.isDirectory()) continue;
      const workspacePath = path.join(this.#rootDir, workspace.name);
      let sessions;
      try {
        sessions = await readdir(workspacePath, { withFileTypes: true });
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      for (const session of sessions) {
        if (session.isDirectory() && (!sessionIds || sessionIds.has(session.name)) && !found.has(session.name)) {
          found.set(session.name, path.join(workspacePath, session.name));
        }
      }
      if (found.size === sessionIds?.size) break;
    }
    return found;
  }

  async localSessions(limit) {
    const sessions = [];
    for (const [sessionId, dir] of await this.#findSessionDirs()) {
      try {
        const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
        if (state.id !== sessionId || state.archived || !state.cwd || !(state.lastPrompt || state.title)) continue;
        sessions.push({ sessionId, cwd: state.cwd, title: String(state.title || state.lastPrompt).slice(0, 160),
          updatedAt: new Date(state.updatedAt).toISOString() });
      } catch { /* A partially written state file can be retried on refresh. */ }
    }
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  async visibleSessions(sessions, limit) {
    if (limit <= 0) return [];
    const directories = await this.#findSessionDirs(new Set(sessions.map((session) => session.sessionId)))
      .catch(() => new Map());
    const visible = [];
    for (const session of sessions) {
      const directory = directories.get(session.sessionId);
      if (directory && await onlyStartupRecords(directory, session.sessionId)) continue;
      visible.push(session);
      if (visible.length >= limit) break;
    }
    return visible;
  }

  async readThread(nativeSessionId) {
    const directory = (await this.#findSessionDirs(new Set([nativeSessionId]))).get(nativeSessionId);
    if (!directory) return undefined;
    try {
      return await readWireTranscript(wirePath(directory), this.#maxBytes);
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
  }
}
