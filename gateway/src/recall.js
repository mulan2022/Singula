import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const defaultFile = fileURLToPath(new URL('../.local/recall.sqlite', import.meta.url));
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validSource = s => s && id(s.sessionId) && id(s.messageId) && ['user', 'assistant'].includes(s.role)
  && Number.isSafeInteger(s.offset) && s.offset >= 0 && (!Object.hasOwn(s, 'fileId') || id(s.fileId))
  && hash(s.digest) && hash(s.key);

function search(db, library, q, { auto, exclude }) {
  const groups = [[], []];
  const rows = db.prepare('SELECT source, vector FROM recall_v1 WHERE library=? AND session<>?');
  for (const row of rows.iterate(library, exclude || '')) {
    const source = JSON.parse(row.source);
    const image = !!source.fileId;
    if (auto && !image && source.role !== 'user') continue;
    const vector = new Float32Array(row.vector.buffer, row.vector.byteOffset, 768);
    let score = 0;
    for (let i = 0; i < 768; i++) score += q[i] * vector[i];
    if (score < (image ? (auto ? 0.60 : 0.57) : (auto ? 0.77 : 0.72))) continue;
    const list = groups[image ? 0 : 1];
    if (list.length === 12 && score <= list[11].score) continue;
    list.push({ source, score });
    list.sort((a, b) => b.score - a.score);
    if (list.length > 12) list.pop();
  }
  return groups.flat().map(item => item.source);
}

// All access requires an authenticated Gateway connection and an unguessable
// per-folder capability. A fresh sync supersedes work queued by a lost connection.
export class RecallLibrary {
  #db;
  #runs = new Map();
  #encoder;
  #file;

  constructor(encoder, file = defaultFile) {
    this.#encoder = encoder;
    this.#file = file;
  }

  #open() {
    if (this.#db) return this.#db;
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.#file);
    db.exec(`PRAGMA busy_timeout=3000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS recall_v1(
        library TEXT NOT NULL, key TEXT NOT NULL, session TEXT NOT NULL,
        run TEXT NOT NULL, source TEXT NOT NULL, vector BLOB NOT NULL,
        PRIMARY KEY (library,key)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS recall_session ON recall_v1(library,session);`);
    this.#db = db;
    return db;
  }

  close() {
    this.#runs.clear();
    this.#db?.close();
    this.#db = undefined;
  }

  request(owner, { requestId, action, library: token, data }, send) {
    const reply = result => send({ type: 'recall/result', requestId, result });
    if (!uuid(token) || !data || typeof data !== 'object') { reply(null); return; }
    const library = createHash('sha256').update('embeddinggemma-2/768/mean-search-v1:' + token).digest('hex');
    const { run, sessionId, keys, items } = data;
    const current = () => uuid(run) && this.#runs.get(library) === run;
    const encode = (kind, values, done) => {
      this.#encoder.request(owner, { kind, items: values, requestId }, ({ vectors }) => {
        try {
          if (!vectors || vectors.length !== values.length || vectors.some(v =>
            v.length !== 768 || !v.every(Number.isFinite) || Math.abs(Math.hypot(...v) - 1) > 0.01)) {
            reply(null); return;
          }
          reply(done(vectors));
        } catch { reply(null); }
      });
    };
    try {
      const db = this.#open();
      if (action === 'drop' && (!sessionId || id(sessionId))) {
        this.#runs.delete(library);
        if (sessionId) db.prepare('DELETE FROM recall_v1 WHERE library=? AND session=?').run(library, sessionId);
        else db.prepare('DELETE FROM recall_v1 WHERE library=?').run(library);
        reply(true);
      } else if (action === 'begin' && uuid(run)) {
        this.#runs.set(library, run);
        encode('ready', [], () => current());
      } else if (action === 'query' && typeof data.query === 'string' && (!data.exclude || id(data.exclude))) {
        encode('query', [data.query], ([q]) => search(db, library, q, data));
      } else if (!current()) {
        reply(null);
      } else if (action === 'check' && id(sessionId) && Array.isArray(keys) && keys.length <= 512 && keys.every(hash)) {
        const seen = db.prepare('UPDATE recall_v1 SET run=? WHERE library=? AND session=? AND key=?');
        const missing = [];
        db.exec('BEGIN');
        try {
          for (const key of keys) {
            if (!seen.run(run, library, sessionId, key).changes) missing.push(key);
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        reply(missing);
      } else if (action === 'put' && Array.isArray(items) && items.length && items.length <= 4 &&
        items.every(item => validSource(item?.source) && item.source.sessionId === sessionId &&
          !!item.source.fileId === !!items[0].source.fileId)) {
        const kind = items[0].source.fileId ? 'image' : 'text';
        encode(kind, items.map(item => item.content), vectors => {
          if (!current()) return null;
          const put = db.prepare('INSERT OR REPLACE INTO recall_v1 VALUES (?,?,?,?,?,?)');
          for (const [i, { source }] of items.entries()) {
            const { key, messageId, role, offset, fileId, digest } = source;
            const metadata = JSON.stringify({ sessionId, messageId, role, offset, fileId, digest });
            put.run(library, key, sessionId, run, metadata, new Uint8Array(new Float32Array(vectors[i]).buffer));
          }
          return true;
        });
      } else if (action === 'finish' && (sessionId === undefined || id(sessionId))) {
        if (sessionId) db.prepare('DELETE FROM recall_v1 WHERE library=? AND session=? AND run<>?').run(library, sessionId, run);
        else db.prepare('DELETE FROM recall_v1 WHERE library=? AND run<>?').run(library, run);
        reply(true);
      } else reply(null);
    } catch { reply(null); }
  }
}
