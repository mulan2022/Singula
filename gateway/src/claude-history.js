import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_MAX_FILES = 1_000;
const DEFAULT_MAX_FILE_SIZE = 32 * 1024 * 1024;

function messageText(record, role) {
  if (record?.type !== role || record.isMeta === true || record.isSidechain === true) return undefined;
  const content = record.message?.content;
  let text;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  } else {
    return undefined;
  }
  return text.trim() === '' ? undefined : text;
}

function mapEntries(records) {
  const entries = [];
  for (const record of records) {
    for (const role of ['user', 'assistant']) {
      const text = messageText(record, role);
      if (text !== undefined) entries.push({ role, text });
    }
  }
  return entries;
}

function mapThread(file, records) {
  const sessionId = records.find((record) => typeof record.sessionId === 'string' && record.sessionId !== '')?.sessionId
    ?? path.basename(file.path, '.jsonl');
  const cwd = records.find((record) => typeof record.cwd === 'string')?.cwd ?? '';
  const preview = records.map((record) => messageText(record, 'user')).find((text) => text !== undefined) ?? '';
  return {
    id: sessionId,
    preview,
    name: null,
    cwd,
    updatedAt: Math.floor(file.mtimeMs / 1_000),
  };
}

async function readTranscript(file) {
  let source;
  try {
    source = await readFile(file.path, 'utf8');
  } catch (error) {
    throw new Error(`Claude transcript could not be read: ${file.path}.`, { cause: error });
  }

  const records = [];
  const lines = source.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === '') continue;
    let record;
    try {
      record = JSON.parse(lines[index]);
    } catch (error) {
      throw new Error(`Claude transcript is corrupt: ${file.path}, line ${index + 1} is not valid JSON.`, { cause: error });
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error(`Claude transcript is corrupt: ${file.path}, line ${index + 1} is not a JSON object.`);
    }
    records.push(record);
  }
  return records;
}

/** Read Claude Code's native JSONL transcripts without starting or changing a session. */
export class ClaudeHistory {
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
    const configDir = env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
    this.#rootDir = rootDir ?? path.join(configDir, 'projects');
    this.#maxFiles = maxFiles;
    this.#maxFileSize = maxFileSize;
  }

  async listThreads(limit = 100) {
    const files = await this.#listFiles();
    const selected = files.slice(0, Math.min(limit, 100));
    const threads = [];
    for (const file of selected) {
      try {
        threads.push(mapThread(file, await readTranscript(file)));
      } catch {
        // One unreadable or corrupt transcript must not hide every other session.
      }
    }
    return threads;
  }

  async readThread(nativeSessionId) {
    const files = await this.#listFiles();
    const filenameMatch = files.find((file) => path.basename(file.path, '.jsonl') === nativeSessionId);
    if (filenameMatch !== undefined) return mapEntries(await readTranscript(filenameMatch));

    for (const file of files) {
      const records = await readTranscript(file);
      if (records.some((record) => record.sessionId === nativeSessionId)) return mapEntries(records);
    }

    const error = new Error(`Claude transcript was not found for session ${nativeSessionId}.`);
    error.name = 'SessionNotFoundError';
    throw error;
  }

  async #listFiles() {
    const files = [];
    const walk = async (directory, isRoot = false) => {
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (isRoot && error?.code === 'ENOENT') return;
        throw new Error(`Claude transcript directory could not be read: ${directory}.`, { cause: error });
      }

      for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(entryPath);
        } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          if (files.length >= this.#maxFiles) {
            throw new Error(`Claude transcript scan exceeded the ${this.#maxFiles}-file limit.`);
          }
          let details;
          try {
            details = await stat(entryPath);
          } catch (error) {
            throw new Error(`Claude transcript metadata could not be read: ${entryPath}.`, { cause: error });
          }
          if (details.size > this.#maxFileSize) {
            continue;
          }
          files.push({ path: entryPath, mtimeMs: details.mtimeMs, size: details.size });
        }
      }
    };

    await walk(this.#rootDir, true);
    files.sort((left, right) => right.mtimeMs - left.mtimeMs || left.path.localeCompare(right.path));
    return files;
  }
}
