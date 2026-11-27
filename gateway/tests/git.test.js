import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { startTestGateway } from './helpers.js';

const execFileAsync = promisify(execFile);

test('git/status, git/diff, and sessions/active report workspace changes and live sessions', async (t) => {
  await mkdir(path.join(process.cwd(), '.local'), { recursive: true });
  const repo = await mkdtemp(path.join(process.cwd(), '.local', 'git-test-'));
  t.after(() => rm(repo, { recursive: true, force: true }));

  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'test@singula.local'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Singula Test'], { cwd: repo });
  await writeFile(path.join(repo, 'app.txt'), 'line 1\nline 2\n', 'utf8');
  await execFileAsync('git', ['add', 'app.txt'], { cwd: repo });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo });

  await writeFile(path.join(repo, 'app.txt'), 'line 1\nline 2 updated\n', 'utf8');
  await writeFile(path.join(repo, 'new.txt'), 'brand new file\n', 'utf8');

  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'session/create', agent: 'codex', cwd: repo });
  const created = await client.next('session/created');

  client.send({ type: 'sessions/active' });
  const active = await client.next('sessions/active/result');
  assert.equal(active.sessions.length, 1);
  assert.equal(active.sessions[0].sessionId, created.sessionId);
  assert.equal(active.sessions[0].agent, 'codex');

  client.send({ type: 'git/status', sessionId: created.sessionId });
  const status = await client.next('git/status/result');
  assert.equal(status.branch, 'main');
  assert.deepEqual(status.files.map((item) => [item.path, item.status]), [
    ['app.txt', 'M'],
    ['new.txt', '?'],
  ]);

  client.send({ type: 'git/diff', sessionId: created.sessionId, path: 'app.txt' });
  const modifiedDiff = await client.next('git/diff/result');
  assert.equal(modifiedDiff.path, 'app.txt');
  assert.equal(modifiedDiff.diff.includes('-line 2'), true);
  assert.equal(modifiedDiff.diff.includes('+line 2 updated'), true);

  client.send({ type: 'git/diff', sessionId: created.sessionId, path: 'new.txt' });
  const untrackedDiff = await client.next('git/diff/result');
  assert.equal(untrackedDiff.path, 'new.txt');
  assert.equal(untrackedDiff.diff.includes('+brand new file'), true);
});
