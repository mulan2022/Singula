import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { startTestGateway } from './helpers.js';
import { serverSession, serverAvailable } from '../src/codex-bridge.js';
import { externalSnapshot } from '../src/external-sessions.js';

const cwd = process.cwd();
test('watch a logged-out source without opening a writer, then branch after confirmation', async t => {
  const entries = [{ role: 'user', text: 'local task' }];
  let started = 0, received = '', status = 'running';
  const server = await startTestGateway(t, ({ input, say }) => { received = input; say('done'); }, {
    histories: { claude: { listThreads: async () => [{ id: 'original', cwd }],
      watch: async () => ({ entries, status }) } },
    claudeInstallation: async () => { started++; return { kind: 'unavailable' }; },
  });
  const client = await server.connect();
  await client.hello();
  async function watch(cursor) {
    client.send({ type: 'session/history', watch: 1, cwd, agent: 'claude', nativeSessionId: 'original', cursor });
    return client.next('session/history/result');
  }
  const first = await watch();
  assert.equal(first.watch.status, 'running');
  assert.deepEqual(first.entries, entries);
  assert.equal(started, 0);
  const branch = (revision, folder = cwd) => client.send({ type: 'session/create', agent: 'codex', cwd: folder,
    continuity: 1, resume: 'original', fromHistory: { agent: 'claude', revision } });
  branch(first.watch.revision);
  assert.equal((await client.next('error')).code, 'resume_busy');
  entries.push({ role: 'assistant', text: 'finished work' });
  status = 'completed';
  const second = await watch(first.watch);
  assert.equal(second.watch.append, true);
  assert.deepEqual(second.entries, [entries[1]]);
  assert.equal((await watch(second.watch)).entries.length, 0);
  branch(first.watch.revision);
  assert.equal((await client.next('error')).code, 'history_changed');
  branch(second.watch.revision, cwd + '-different');
  assert.equal((await client.next('error')).code, 'resume_mismatch');
  branch(second.watch.revision);
  const created = await client.next('session/created');
  assert.equal(created.agent, 'codex');
  assert.notEqual(created.nativeSessionId, 'original');
  assert.equal(received, '');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, agent: 'codex', text: 'continue', inputId: randomUUID() });
  await client.next('session/prompt/result');
  await client.next('session/event', m => m.event.kind === 'turn_ended');
  assert.match(received, /finished work/);
  assert.equal(started, 0);
});

test('rewrites replace stale rows and strip context envelopes', () => {
  const first = externalSnapshot([{ role: 'user', text: 'abc' }]);
  const result = externalSnapshot([{ role: 'user', text: 'new\n\n[Singula Context v1]\nsecret' },
    { role: 'system', text: 'hidden' }], undefined, first.watch);
  assert.equal(result.watch.append, false);
  assert.deepEqual(result.entries, [{ role: 'user', text: 'new' }]);
});

test('loopback server checks account, project and turn ownership without a CLI', async t => {
  assert.equal(await serverAvailable('ws://192.0.2.1:8888'), false);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => { for (const ws of server.clients) ws.terminate(); server.close(); });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port;
  let signedIn = false;
  const thread = { id: 'local', cwd, status: { type: 'idle' } };
  server.on('connection', ws => ws.on('message', raw => {
    const { method, id } = JSON.parse(raw);
    if (!id) return;
    const send = msg => ws.send(JSON.stringify(msg));
    if (method === 'account/read') send({ id, result: { account: signedIn ? {} : null } });
    else if (method === 'turn/start') {
      const params = { threadId: 'local', turnId: 'one', itemId: 'assistant' };
      send({ method: 'item/agentMessage/delta', params: { ...params, turnId: 'another', delta: 'private' } });
      send({ method: 'item/agentMessage/delta', params: { ...params, delta: 'ok' } });
      send({ id, result: { turn: { id: 'one' } } });
      send({ method: 'turn/completed', params: { ...params, turn: { id: 'one', status: 'completed' } } });
    } else send({ id, result: { thread } });
  }));
  assert.equal(await serverAvailable(url), false);
  signedIn = true;
  assert.equal(await serverAvailable(url), true);
  await assert.rejects(serverSession('local', cwd + '-other', url));
  const { session } = await serverSession('local', cwd, url);
  const events = [];
  const done = new Promise(resolve => session.events(e => { events.push(e); if (e.kind === 'turn_ended') resolve(); }));
  await session.prompt('probe');
  await done;
  assert.deepEqual(events.map(e => e.text || e.kind), ['ok', 'turn_ended']);
  await session.dispose();
});

