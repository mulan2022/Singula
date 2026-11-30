import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const DEFAULT_MAX_FILES = 1_000;
const DEFAULT_MAX_FILE_SIZE = 32 * 1024 * 1024;
const LIST_FRAME_LIMIT = 48;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const SESSION_FILE_PRIORITY = [
  'session.v4.jsonl.zstd',
  'session.v3.jsonl.zstd',
  'session.jsonl.zstd',
  'session.v4.jsonl',
  'session.v3.jsonl',
  'session.jsonl',
];

function findZstdFrameOffsets(buffer) {
  const offsets = [];
  let index = 0;
  while (index < buffer.length) {
    const found = buffer.indexOf(ZSTD_MAGIC, index);
    if (found === -1) break;
    offsets.push(found);
    index = found + 4;
  }
  return offsets;
}

/**
 * DSH appends incremental zstd frames to a single `session*.jsonl.zstd` file.
 * Node's `zstdDecompressSync` stops after the first frame, so split by frame
 * magic bytes and decode each frame independently.
 */
export function decodeDshSessionBuffer(buffer, { maxFrames } = {}) {
  if (buffer.length === 0) return '';
  if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZSTD_MAGIC)) {
    return buffer.toString('utf8');
  }
  const offsets = findZstdFrameOffsets(buffer);
  if (offsets.length === 0) return '';

  const limit = maxFrames === undefined ? offsets.length : Math.min(offsets.length, maxFrames);
  const chunks = [];
  for (let i = 0; i < limit; i += 1) {
    const start = offsets[i];
    const end = i + 1 < offsets.length ? offsets[i + 1] : buffer.length;
    try {
      chunks.push(zstdDecompressSync(buffer.subarray(start, end)).toString('utf8'));
    } catch {
      // Ignore a trailing partial frame being flushed by a live DSH process.
      if (i === offsets.length - 1) break;
    }
  }
  return chunks.join('');
}

function parseJsonlRecords(source) {
  const records = [];
  for (const line of source.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const record = JSON.parse(trimmed);
      if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
        records.push(record);
      }
    } catch {
      // Skip malformed/partial trailing JSON lines safely.
    }
  }
  return records;
}

function joinTextParts(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function userText(record) {
  if (record?.type !== 'user/message') return undefined;
  if (record.data?.source?.kind !== 'user') return undefined;
  const text = joinTextParts(record.data?.content);
  return text === '' ? undefined : text;
}

function assistantText(record) {
  if (record?.type !== 'assistant/message') return undefined;
  const text = joinTextParts(record.data?.message?.content);
  return text === '' ? undefined : text;
}

function mapEntries(records) {
  const entries = [];
  for (const record of records) {
    const user = userText(record);
    if (user !== undefined) {
      entries.push({ role: 'user', text: user });
      continue;
    }
    const assistant = assistantText(record);
    if (assistant !== undefined) {
      entries.push({ role: 'assistant', text: assistant });
    }
  }
  return entries;
}

function mapThread(file, records) {
  const header = records.find((record) => record.type === 'session');
  if (!header) return null;
  // Filter out internal subagent/delegated sessions (e.g., background memory dreams).
  if (typeof header.parentSession === 'string' && header.parentSession.trim() !== '') return null;
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return null;

  const id = typeof header.id === 'string' && header.id.trim() !== ''
    ? header.id.trim()
    : file.folderName;
  const cwd = typeof header.cwd === 'string' ? header.cwd : '';

  let title = null;
  let preview = '';
  for (const record of records) {
    if (record.type === 'session/title' && typeof record.data?.title === 'string' && record.data.title.trim() !== '') {
      title = record.data.title.trim();
    }
    if (preview === '') {
      const prompt = userText(record);
      if (prompt !== undefined) preview = prompt;
    }
  }

  return {
    id,
    preview,
    name: title,
    cwd,
    updatedAt: Math.floor(file.mtimeMs / 1_000),
  };
}

function pickSessionFile(names) {
  for (const preferred of SESSION_FILE_PRIORITY) {
    if (names.includes(preferred)) return preferred;
  }
  return names.find((name) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/u.test(name));
}

/** Read DeepSeek Harness (DSH) native sessions without starting a process. */
export class DshHistory {
  #rootDir;
  #maxFiles;
  #maxFileSize;

  constructor({
    rootDir,
    env = process.env,
    homeDir = os.homedir(),
    maxFiles = DEFAULT_MAX_FILES,
    maxFileSize = DEFAULT_MAX_FILE_SIZE,
  } = {}) {
    const dshHome = env.DSH_HOME?.trim() || path.join(homeDir, '.dsh');
    this.#rootDir = rootDir ?? path.join(dshHome, 'sessions');
    this.#maxFiles = maxFiles;
    this.#maxFileSize = maxFileSize;
  }

  async listThreads(limit = 100) {
    const files = await this.#listFiles();
    const maxResults = Math.min(limit, 100);
    const threads = [];
    for (const file of files) {
      if (threads.length >= maxResults) break;
      try {
        const buffer = await readFile(file.path);
        const records = parseJsonlRecords(decodeDshSessionBuffer(buffer, { maxFrames: LIST_FRAME_LIMIT }));
        const thread = mapThread(file, records);
        if (thread !== null) threads.push(thread);
      } catch {
        // One unreadable or corrupt session must not hide other sessions.
      }
    }
    return threads;
  }

  async readThread(nativeSessionId) {
    const files = await this.#listFiles();
    const direct = files.find((file) => file.folderName === nativeSessionId);
    if (direct !== undefined) {
      const buffer = await readFile(direct.path);
      return mapEntries(parseJsonlRecords(decodeDshSessionBuffer(buffer)));
    }

    for (const file of files) {
      try {
        const buffer = await readFile(file.path);
        const headerRecords = parseJsonlRecords(decodeDshSessionBuffer(buffer, { maxFrames: 2 }));
        const header = headerRecords.find((record) => record.type === 'session');
        if (header?.id === nativeSessionId) {
          return mapEntries(parseJsonlRecords(decodeDshSessionBuffer(buffer)));
        }
      } catch {
        // Ignore unreadable sessions while scanning for a matching id.
      }
    }

    const error = new Error(`DSH session was not found for ${nativeSessionId}.`);
    error.name = 'SessionNotFoundError';
    throw error;
  }

  async #listFiles() {
    let projectDirs;
    try {
      projectDirs = await readdir(this.#rootDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }

    const files = [];
    for (const projectDir of projectDirs) {
      if (!projectDir.isDirectory() || projectDir.isSymbolicLink()) continue;
      const projectPath = path.join(this.#rootDir, projectDir.name);
      let sessionDirs;
      try {
        sessionDirs = await readdir(projectPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const sessionDir of sessionDirs) {
        if (!sessionDir.isDirectory() || sessionDir.isSymbolicLink()) continue;
        const sessionPath = path.join(projectPath, sessionDir.name);
        let names;
        try {
          names = await readdir(sessionPath);
        } catch {
          continue;
        }
        const chosen = pickSessionFile(names);
        if (!chosen) continue;

        const filePath = path.join(sessionPath, chosen);
        let info;
        try {
          info = await stat(filePath);
        } catch {
          continue;
        }
        if (!info.isFile() || info.size > this.#maxFileSize) continue;

        files.push({
          path: filePath,
          folderName: sessionDir.name,
          mtimeMs: info.mtimeMs,
        });
        if (files.length >= this.#maxFiles) break;
      }
      if (files.length >= this.#maxFiles) break;
    }

    return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }
}
