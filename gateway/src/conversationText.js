import { existsSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

// The phone's rolling sync frame and the native provider's progress pointer
// must never be used as storage limits for a conversation.
export class ConversationText {
  constructor(directory, project, thread, seed) {
    this.file = directory && path.join(directory, 'conversation-text.sqlite');
    this.project = project;
    this.thread = thread;
    this.saved = 0;
    this.entries = seed.slice();
    if (!this.file || !existsSync(this.file)) return;
    const db = new DatabaseSync(this.file, { readOnly: true });
    try {
      const rows = db.prepare('SELECT n, id, agent, role, text FROM messages WHERE project=? AND thread=? ORDER BY n')
        .all(project, thread);
      if (rows.length) {
        this.saved = rows.length;
        this.entries = rows.concat(seed.filter(e => e.n > rows.at(-1).n));
      }
    } finally { db.close(); }
  }

  flush() {
    if (!this.file || this.saved === this.entries.length) return;
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS messages (
        project TEXT NOT NULL, thread TEXT NOT NULL, n INTEGER NOT NULL,
        id TEXT NOT NULL, agent TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
        PRIMARY KEY(project, thread, n)
      ) WITHOUT ROWID`);
      const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)');
      db.exec('BEGIN IMMEDIATE');
      for (let i = this.saved; i < this.entries.length; i++) {
        const e = this.entries[i];
        insert.run(this.project, this.thread, e.n, e.id, e.agent, e.role, e.text);
      }
      db.exec('COMMIT');
      this.saved = this.entries.length;
    } finally { db.close(); }
  }
}
