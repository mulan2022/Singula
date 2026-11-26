import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { ClaudeHistory } from '../src/claude-history.js';

async function fixtureRoot(t) {
  await mkdir(path.join(process.cwd(), '.local'), { recursive: true });
  const rootDir = await mkdtemp(path.join(process.cwd(), '.local', 'claude-history-test-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  return rootDir;
}

async function transcript(rootDir, relativePath, records, mtimeSeconds = 100) {
  const filePath = path.join(rootDir, relativePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  const source = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  await writeFile(filePath, source, 'utf8');
  await utimes(filePath, mtimeSeconds, mtimeSeconds);
  return { filePath, source };
}

function user(text, extra = {}) {
  return { type: 'user', message: { role: 'user', content: text }, ...extra };
}

function assistant(content, extra = {}) {
  return { type: 'assistant', message: { role: 'assistant', content }, ...extra };
}

test('listThreads recursively maps native fields and returns the newest transcripts first', async (t) => {
  const rootDir = await fixtureRoot(t);
  await transcript(rootDir, 'old.jsonl', [
    user('Old question', { sessionId: 'record-session', cwd: 'C:\\old' }),
  ], 100);
  await transcript(rootDir, 'nested/new.jsonl', [
    { type: 'summary', summary: 'Not a preview' },
    user('Metadata', { isMeta: true }),
    user('New question', { cwd: '/work/new' }),
  ], 200);
  await writeFile(path.join(rootDir, 'ignored.txt'), 'not a transcript', 'utf8');

  const history = new ClaudeHistory({ rootDir });
  assert.deepEqual(await history.listThreads(), [
    { id: 'new', preview: 'New question', name: null, cwd: '/work/new', updatedAt: 200 },
    { id: 'record-session', preview: 'Old question', name: null, cwd: 'C:\\old', updatedAt: 100 },
  ]);
  assert.deepEqual((await history.listThreads(1)).map((thread) => thread.id), ['new']);
});

test('CLAUDE_CONFIG_DIR selects the projects directory', async (t) => {
  const configDir = await fixtureRoot(t);
  await transcript(configDir, 'projects/session-1.jsonl', [user('Configured root')]);
  const history = new ClaudeHistory({ env: { CLAUDE_CONFIG_DIR: configDir }, homeDir: '/unused' });
  assert.equal((await history.listThreads())[0].id, 'session-1');
});

test('readThread finds a record sessionId and maps only ordinary user and assistant text', async (t) => {
  const rootDir = await fixtureRoot(t);
  const { filePath, source } = await transcript(rootDir, 'different-filename.jsonl', [
    user('First question', { sessionId: 'native-session', cwd: '/work' }),
    assistant([
      { type: 'text', text: 'First answer' },
      { type: 'tool_use', id: 'tool-1', name: 'Read' },
      { type: 'text', text: 'continued' },
    ]),
    user([{ type: 'tool_result', tool_use_id: 'tool-1', content: 'private output' }]),
    user([{ type: 'tool_result', tool_use_id: 'tool-1' }, { type: 'text', text: 'Follow-up' }]),
    user('Meta prompt', { isMeta: true }),
    assistant('Sidechain answer', { isSidechain: true }),
    assistant([{ type: 'text', text: '' }]),
    { type: 'system', subtype: 'informational', content: 'ignored' },
  ]);

  const history = new ClaudeHistory({ rootDir });
  assert.deepEqual(await history.readThread('native-session'), [
    { role: 'user', text: 'First question' },
    { role: 'assistant', text: 'First answer\ncontinued' },
    { role: 'user', text: 'Follow-up' },
  ]);
  assert.deepEqual(await history.readThread('different-filename'), [
    { role: 'user', text: 'First question' },
    { role: 'assistant', text: 'First answer\ncontinued' },
    { role: 'user', text: 'Follow-up' },
  ]);
  assert.equal(await readFile(filePath, 'utf8'), source);
});

test('readThread reports a missing native session clearly', async (t) => {
  const rootDir = await fixtureRoot(t);
  const history = new ClaudeHistory({ rootDir });
  await assert.rejects(history.readThread('missing'), (error) => {
    assert.equal(error.name, 'SessionNotFoundError');
    assert.match(error.message, /Claude transcript was not found for session missing/u);
    return true;
  });
});

test('corrupt JSONL reports the transcript and line without exposing its contents', async (t) => {
  const rootDir = await fixtureRoot(t);
  const filePath = path.join(rootDir, 'bad.jsonl');
  await writeFile(filePath, `${JSON.stringify(user('valid'))}\nprivate invalid line\n`, 'utf8');
  const history = new ClaudeHistory({ rootDir });

  await assert.rejects(history.readThread('bad'), (error) => {
    assert.match(error.message, /corrupt: .*bad\.jsonl, line 2 is not valid JSON/u);
    assert.equal(error.message.includes('private invalid line'), false);
    return true;
  });
  assert.deepEqual(await history.listThreads(), []);
});

test('transcript scans enforce file count and size bounds', async (t) => {
  const rootDir = await fixtureRoot(t);
  await transcript(rootDir, 'one.jsonl', [user('One')]);
  await transcript(rootDir, 'two.jsonl', [user('Two')]);
  await assert.rejects(new ClaudeHistory({ rootDir, maxFiles: 1 }).listThreads(), /1-file limit/u);
  assert.deepEqual(await new ClaudeHistory({ rootDir, maxFileSize: 1 }).listThreads(), []);
});

test('an absent projects directory lists no sessions', async (t) => {
  const rootDir = await fixtureRoot(t);
  const history = new ClaudeHistory({ rootDir: path.join(rootDir, 'absent') });
  assert.deepEqual(await history.listThreads(), []);
});
