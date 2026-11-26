import { createReadStream } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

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
    rootDir = path.join(os.homedir(), '.kimi-code', 'sessions'),
    maxBytes = 16 * 1024 * 1024,
  } = {}) {
    this.#rootDir = rootDir;
    this.#maxBytes = maxBytes;
  }

  async readThread(nativeSessionId) {
    let workspaces;
    try {
      workspaces = await readdir(this.#rootDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined;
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
      if (!sessions.some((session) => session.isDirectory() && session.name === nativeSessionId)) continue;
      return readWireTranscript(path.join(workspacePath, nativeSessionId, 'agents', 'main', 'wire.jsonl'), this.#maxBytes);
    }

    return undefined;
  }
}
