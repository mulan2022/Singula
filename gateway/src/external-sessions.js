import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { clean } from './continuity.js';

const hash = entries => createHash('sha256').update(JSON.stringify(entries)).digest('hex');

export function externalSnapshot(entries, status = 'unknown', cursor) {
  let size = 0;
  const visible = [];
  for (let i = entries.length - 1; i >= 0 && visible.length < 200 && size < 96000; i--) {
    const { role, text } = entries[i];
    if (!['user', 'assistant'].includes(role) || typeof text !== 'string') continue;
    const value = clean(text).slice(-Math.min(32000, 96000 - size));
    if (value) visible.unshift({ role, text: value });
    size += value.length;
  }
  const count = visible.length;
  const revision = hash(visible);
  const append = Number.isSafeInteger(cursor?.count) && cursor.count > 0 && cursor.count <= count &&
    hash(visible.slice(0, cursor.count)) === cursor.revision;
  return { entries: append ? visible.slice(cursor.count) : visible, watch: { count, revision, append, status } };
}

// Read only the indexed, non-archived main sessions. Never follow a client-supplied path.
export class CodexLocal {
  constructor(home = process.env.CODEX_HOME || path.join(homedir(), '.codex')) { this.home = home; }

  rows(id, limit) {
    const db = new DatabaseSync(path.join(this.home, 'state_5.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT id,cwd,title,updated_at AS updatedAt,rollout_path AS file FROM threads WHERE archived=0 AND source IN ('cli','vscode','appServer','desktop') AND (? IS NULL OR id=?) ORDER BY updated_at DESC LIMIT ?")
        .all(id ?? null, id ?? null, limit);
    } finally { db.close(); }
  }

  list(limit) {
    return this.rows(null, limit).map(({ id, cwd, title, updatedAt }) =>
      ({ id, cwd, updatedAt, name: clean(title || '').slice(0, 160), preview: '' }));
  }

  async read(id) {
    const row = this.rows(id, 1)[0];
    if (!row) return;
    const root = await realpath(path.join(this.home, 'sessions'));
    const file = await realpath(row.file);
    const relative = path.relative(root, file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !path.basename(file).endsWith('-' + id + '.jsonl')) return;
    const handle = await open(file, 'r');
    let data, stamp;
    try {
      const { size, mtimeMs } = await handle.stat();
      if (this.last?.file === file && this.last.mtimeMs === mtimeMs && this.last.size === size) return this.last.snapshot;
      this.last = null;
      stamp = { file, size, mtimeMs };
      const length = Math.min(16 * 1024 * 1024, size);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, size - length);
      data = buffer.toString('utf8', 0, bytesRead);
    } finally { await handle.close(); }
    const entries = [], items = [];
    let status = 'unknown';
    for (const line of data.split('\n')) {
      if (!line.includes('"event_msg"')) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row.type !== 'event_msg') continue;
      const p = row.payload;
      if (p?.type === 'item_completed' && ['UserMessage', 'AgentMessage'].includes(p.item?.type)) {
        const text = p.item.content?.map?.(part => typeof part?.text === 'string' ? part.text : '').join('\n');
        if (text) items.push({ role: p.item.type === 'UserMessage' ? 'user' : 'assistant', text });
      }
      if (p?.type === 'task_started') status = 'running';
      if (p?.type === 'task_complete') status = 'completed';
      if (p?.type === 'turn_aborted') status = 'interrupted';
      if (typeof p?.message === 'string' && ['user_message', 'agent_message'].includes(p.type)) {
        entries.push({ role: p.type === 'user_message' ? 'user' : 'assistant', text: p.message });
      }
    }
    const snapshot = { entries: items.length ? items : entries, status, cwd: row.cwd };
    this.last = { ...stamp, snapshot };
    return snapshot;
  }
}

// A process is evidence of a running application only, never a login check.
export async function desktopPresence(agent) {
  if (process.platform !== 'win32') return [];
  const script = "$ErrorActionPreference='SilentlyContinue'; Get-Process -Name Codex,Claude,'Antigravity IDE',Antigravity,Code,Kimi,'DeepSeek Harness' | Where-Object { $_.Product -in @('Codex','Claude','Antigravity IDE','Antigravity','Kimi','DeepSeek Harness','Visual Studio Code') } | ForEach-Object { $_.Product }; exit 0";
  const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 }).catch(() => ({ stdout: '' }));
  const products = stdout.split(/\r?\n/u);
  const desktop = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', kimi: 'Kimi', dsh: 'DeepSeek Harness' }[agent];
  return [products.includes(desktop) && desktop,
    agent === 'antigravity' && products.includes('Antigravity IDE') && 'Antigravity IDE',
    products.includes('Visual Studio Code') && 'VS Code'].filter(Boolean);
}

