import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RecallLibrary } from '../src/recall.js';

const digest = text => createHash('sha256').update(text).digest('hex');
const encoder = {
  request(owner, { items }, send) {
    send({ vectors: items.map(() => [1, ...Array(767).fill(0)]) });
  },
};
const call = (db, library, action, data) => new Promise(resolve =>
  db.request({}, { requestId: randomUUID(), action, library, data }, ({ result }) => resolve(result)));
const item = (id, content, role = 'user') => ({
  content, source: { sessionId: id, messageId: 'turn', role, offset: 0, digest: digest(content), key: digest(id + content) },
});

test('Gateway keeps only vectors and metadata, resumes partial uploads, and prunes edits, deleted chats and folders', async t => {
  const parent = fileURLToPath(new URL('../.local/', import.meta.url));
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'recall-test-'));
  const path = join(dir, 'index.sqlite');
  let db = new RecallLibrary(encoder, path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const library = randomUUID();
  const request = (action, data) => call(db, library, action, data);
  const run = randomUUID();
  assert.equal(await request('begin', { run }), true);
  for (let i = 0; i < 45; i++) {
    const sessionId = String(i);
    const items = [item(sessionId, 'private-sentence-' + i, i === 44 ? 'assistant' : 'user')];
    assert.equal(await request('put', { run, sessionId, items }), true);
  }
  db.close();
  assert.equal(readFileSync(path).includes('private-sentence-'), false);
  db = new RecallLibrary(encoder, path);
  assert.deepEqual(await call(db, randomUUID(), 'query', { query: 'abc' }), []);
  const next = randomUUID();
  const saved = item('0', 'private-sentence-0').source.key;
  const updated = item('0', 'changed');
  assert.equal(await request('begin', { run: next }), true);
  assert.deepEqual(await request('check', { run: next, sessionId: '0', keys: [saved, updated.source.key] }), [updated.source.key]);
  assert.equal(await request('put', { run, sessionId: '0', items: [updated] }), null);
  assert.equal(await request('put', { run: next, sessionId: '0', items: [updated] }), true);
  assert.equal(await request('finish', { run: next }), true);
  assert.equal((await request('query', { query: 'abc' })).length, 2);
  assert.deepEqual(await request('query', { query: 'abc', exclude: '0' }), []);
  const edit = randomUUID();
  await request('begin', { run: edit });
  await request('check', { run: edit, sessionId: '0', keys: [updated.source.key] });
  await request('finish', { run: edit, sessionId: '0' });
  assert.deepEqual((await request('query', { query: 'abc' })).map(x => x.digest), [updated.source.digest]);
  await request('drop', { sessionId: '0' });
  assert.deepEqual(await request('query', { query: 'abc' }), []);
  assert.equal(await call(db, '../invalid', 'begin', { run }), null);
});

test('a cancelled import cannot recreate a cleared library', async () => {
  let deliver;
  const db = new RecallLibrary({ request(owner, task, send) {
    if (task.kind === 'ready') send({ vectors: [] });
    else deliver = () => encoder.request(owner, task, send);
  } }, ':memory:');
  const library = randomUUID();
  const run = randomUUID();
  await call(db, library, 'begin', { run });
  const late = call(db, library, 'put', { run, sessionId: 'a', items: [item('a', 'late')] });
  await call(db, library, 'drop', {});
  deliver();
  assert.equal(await late, null);
  db.close();
});
