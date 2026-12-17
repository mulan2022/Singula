import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { AiMemory } from '../src/ai-memory.js';
import { Continuity } from '../src/continuity.js';

const cwd = process.cwd();
const entry = { cwd, project: 'code', workspace: 'default' };
const config = { executable: process.execPath, dataDir: cwd, folders: [entry] };

test('only exact bound folders, both scope fields, no global, raw, session or other-project hits', async () => {
  const requests = [];
  const memory = new AiMemory(config, async (_, args) => {
    requests.push(args);
    const forbidden = { path: 'decisions/secret.md', snippet: 'other-project' };
    return {
      raw_hits: [forbidden], global_scope_hits: [forbidden], profile: [forbidden],
      hits: [
        { ...forbidden, project: 'other' }, { ...forbidden, workspace: 'other' }, { ...forbidden, scope: 'global' },
        { ...forbidden, path: 'sessions/prompt.md' }, { ...forbidden, path: 'decisions/../session.md' },
        { path: 'decisions/gateway.md', snippet: 'Use the <b>gateway</b> token=private-value' },
      ],
    };
  });
  assert.equal((await memory.retrieve(path.resolve('..'), 'gateway')).status, 'unbound');
  assert.equal((await memory.retrieve(path.resolve('src'), 'gateway')).status, 'unbound');
  assert.equal((await memory.retrieve(cwd, '继续')).status, 'skipped');
  assert.equal(requests.length, 0);
  const { pages } = await memory.retrieve(cwd, 'gateway token=private-value\n\n[Singula Workspace Note: private-dir]');
  assert.deepEqual(pages, [{ path: 'decisions/gateway.md', excerpt: 'Use the gateway [redacted]', rank: 0 }]);
  assert.deepEqual(requests.map(r => r.tier), ['semantic', 'procedural']);
  for (const args of requests) {
    assert.equal(args.workspace, 'default');
    assert.equal(args.project, 'code');
    assert.equal(args.query, 'gateway');
    assert.equal(args.global, undefined);
    assert.equal(args.answer, false);
  }
});

test('reject ambiguous directory or scope and never use global fallback on error', async () => {
  assert.throws(() => new AiMemory({ ...config, folders: [entry, { ...entry, cwd: path.resolve('src') }] }));
  assert.throws(() => new AiMemory({ ...config, folders: [entry, { ...entry, project: 'test' }] }));
  const memory = new AiMemory(config, async () => { throw new Error('unavailable'); });
  assert.deepEqual(await memory.retrieve(cwd, 'fault'), { status: 'offline', pages: [] });
});

test('turn handoff continues with both optional memory sources off', () => {
  const store = new Continuity();
  const one = store.open(cwd, 'codex');
  one.bind('codex', 'one', '', false);
  one.prepare('codex', 'question').commit([{ role: 'assistant', text: 'unrelated progress' }]);
  const two = store.open(cwd, 'codex');
  Object.assign(two.project.data, { updates: false, recall: false });
  two.bind('codex', 'two', '', false);
  two.prepare('codex', 'other').commit([{ role: 'assistant', text: 'relevant task' }]);
  two.bind('claude', 'three', '', false);
  const { wire } = two.prepare('claude', 'continue', [{ path: 'decisions/a.md', excerpt: 'hidden' }]);
  assert.match(wire, /relevant task/);
  assert.doesNotMatch(wire, /unrelated|hidden/);
});
