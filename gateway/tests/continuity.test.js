import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { Continuity } from '../src/continuity.js';
import { startTestGateway, scriptedRuntime } from './helpers.js';

function harness(id, calls) {
  const runtime = scriptedRuntime({ id, turn({ input, say }) {
    calls.push([id, input]);
    say(id + ' finished ' + calls.length);
  } });
  return async (installation, options) => {
    const session = await runtime.session(installation, { cwd: options.cwd });
    return { id: options.resume || session.id, events: session.events.bind(session),
      prompt: session.prompt.bind(session), dispose: session.dispose.bind(session) };
  };
}

test('Claude recovery replaces only a confirmed missing, unused session once', async t => {
  const attempts = [];
  const open = harness('claude', []);
  const server = await startTestGateway(t, undefined, {
    claudeSession: async (installation, options) => {
      attempts.push(options.resume);
      if (options.resume) throw Object.assign(Error('not found'), { name: 'SessionNotFoundError' });
      return open(installation, options);
    },
  });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'gateway/config', protocol: 2 });
  await client.next('gateway/config/result');
  const create = resume => client.send({ type: 'session/create', agent: 'claude', cwd: process.cwd(),
    continuity: 1, requestId: randomUUID(), interruptible: 1, resume, emptyResume: 1 });
  const close = async sessionId => {
    client.send({ type: 'session/dispose', sessionId });
    await client.next('session/disposed');
  };
  create();
  const first = await client.next('session/created');
  await close(first.sessionId);
  create(first.nativeSessionId);
  const second = await client.next('session/created');
  assert.deepEqual(attempts, [undefined, first.nativeSessionId, undefined]);
  assert.notEqual(second.nativeSessionId, first.nativeSessionId);
  client.send({ type: 'session/prompt', sessionId: second.sessionId, agent: 'claude', text: 'keep', inputId: randomUUID() });
  await client.next('session/prompt/result');
  await client.next('session/event', m => m.event.kind === 'turn_ended');
  await close(second.sessionId);
  create(second.nativeSessionId);
  assert.equal((await client.next('error')).code, 'resume_not_found');
  assert.equal(attempts.length, 4);
});

test('cancelled Claude startup cannot hold the queue or leak a late session', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const disposed = Promise.withResolvers();
  const server = await startTestGateway(t, undefined, {
    claudeSession: async () => {
      started.resolve();
      await gate.promise;
      return { id: 'cancelled', dispose: async () => disposed.resolve() };
    },
  });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'gateway/config', protocol: 2 });
  await client.next('gateway/config/result');
  const requestId = randomUUID();
  const create = { type: 'session/create', cwd: process.cwd(), continuity: 1, interruptible: 1 };
  client.send({ ...create, agent: 'claude', requestId });
  await started.promise;
  client.send({ type: 'session/cancel-create', requestId });
  client.send({ ...create, agent: 'codex', requestId: randomUUID() });
  const next = await client.next('session/created');
  gate.resolve();
  await disposed.promise;
  client.send({ type: 'sessions/active' });
  assert.deepEqual((await client.next('sessions/active/result')).sessions.map(item => item.sessionId), [next.sessionId]);
});

async function setup(t, extra = {}) {
  const calls = [];
  const server = await startTestGateway(t, undefined, { session: harness('codex', calls),
    claudeSession: harness('claude', calls), ...extra });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'gateway/config', protocol: 2 });
  assert.equal((await client.next('gateway/config/result')).continuity, 1);
  client.send({ type: 'session/create', cwd: process.cwd(), agent: 'codex', continuity: 1 });
  const { sessionId, nativeSessionId } = await client.next('session/created');
  const send = (type, fields) => client.send({ type, sessionId, requestId: randomUUID(), ...fields });
  async function ask(agent, text) {
    send('session/prompt', { agent, text, inputId: randomUUID() });
    const response = await client.next('session/prompt/result');
    assert.ok(response.accepted);
    await client.next('session/event', m => m.event.kind === 'turn_ended');
    return response;
  }
  return { client, sessionId, nativeSessionId, send, ask, calls };
}

test('project pages are new per native binding, skip repeats and respect folder opt-out', async t => {
  let requests = 0;
  const aiMemory = {
    scope: () => ({ workspace: 'default', project: 'my-app' }),
    retrieve: async () => {
      requests++;
      return { status: 'matched', pages: [{ path: 'decisions/nav.md', excerpt: 'green nav' }] };
    },
  };
  const { client, send, ask, calls } = await setup(t, { aiMemory });
  assert.deepEqual((await ask('codex', 'navigation')).memory.sources, ['decisions/nav.md']);
  assert.match(calls[0][1], /green nav/);
  assert.deepEqual((await ask('codex', 'navigation again')).memory.sources, []);
  assert.equal(calls[1][1], 'navigation again');
  send('session/switch', { from: 'codex', agent: 'claude' });
  await client.next('session/sync/result');
  await ask('claude', 'navigation review');
  assert.equal(calls[2][1].split('green nav').length, 2);
  const preferences = { wasRecall: true, wasUpdates: true, recall: false, updates: false };
  send('session/memory', { note: '', previous: '', preferences });
  assert.equal((await client.next('session/sync/result')).memory.updates, false);
  assert.equal((await ask('claude', 'nothing extra')).memory.status, 'off');
  assert.equal(requests, 3);
  send('session/memory', { note: '', previous: '', preferences });
  assert.equal((await client.next('error')).code, 'memory_changed');
});

test('aborting pending memory lookup never dispatches later and a failure does not block sending', async t => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const aiMemory = {
    scope: () => ({ workspace: 'default', project: 'my-app' }),
    retrieve: async (_, text, signal) => {
      if (text === 'cancel') {
        started();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      throw new Error('service down');
    },
  };
  const { client, send, ask, calls } = await setup(t, { aiMemory });
  send('session/prompt', { agent: 'codex', text: 'cancel', inputId: randomUUID() });
  await ready;
  send('session/abort');
  assert.equal((await client.next('session/prompt/result')).accepted, false);
  assert.equal((await client.next('session/abort/result')).accepted, true);
  assert.equal((await ask('codex', 'keep going')).memory.status, 'offline');
  assert.deepEqual(calls, [['codex', 'keep going']]);
});

test('one conversation, idle switches, same native binding on return and only missing turns', async t => {
  const { client, send, sessionId, nativeSessionId, ask, calls } = await setup(t);
  await ask('codex', 'initial token=redactme');
  send('session/switch', { from: 'codex', agent: 'claude' });
  const second = await client.next('session/sync/result');
  assert.equal(second.sessionId, sessionId);
  assert.equal(second.agent, 'claude');
  assert.equal(calls.length, 1);
  send('session/prompt', { agent: 'codex', text: 'stale client', inputId: randomUUID() });
  assert.equal((await client.next('session/prompt/result')).accepted, false);
  await ask('claude', 'continue');
  assert.match(calls[1][1], /initial.*codex finished 1/);
  assert.doesNotMatch(calls[1][1], /redactme/);
  await ask('claude', 'another');
  assert.equal(calls[2][1], 'another');
  send('session/switch', { from: 'claude', agent: 'codex' });
  const back = await client.next('session/sync/result');
  assert.equal(back.nativeSessionId, nativeSessionId);
  assert.equal(back.entries.length, 6);
  await ask('codex', 'finish');
  assert.match(calls[3][1], /continue.*claude finished 3/);
  assert.doesNotMatch(calls[3][1], /initial|codex finished 1/);
  send('session/history', { agent: 'codex', nativeSessionId, continuity: 1, cwd: process.cwd() });
  const restored = await client.next('session/history/result');
  assert.equal(restored.entries.length, 8);
  assert.equal(restored.entries[3].text, 'claude finished 2');
});

test('a current phone does not transfer the transcript again on a switch', async t => {
  const { client, send, ask } = await setup(t);
  await ask('codex', 'old prompt');
  send('session/sync');
  const current = await client.next('session/sync/result');
  send('session/switch', { from: 'codex', agent: 'claude', revision: current.revision });
  assert.deepEqual((await client.next('session/sync/result')).entries, []);
  send('session/sync');
  assert.equal((await client.next('session/sync/result')).entries.length, 2);
});

test('a working harness cannot be replaced and native events cannot change ownership', async t => {
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const runtime = scriptedRuntime({ id: 'codex', turn: async ({ say }) => { await waiting; say('done'); } });
  const { client, send } = await setup(t, { session: runtime.session.bind(runtime) });
  send('session/prompt', { agent: 'codex', text: 'running', inputId: randomUUID() });
  assert.ok((await client.next('session/prompt/result')).accepted);
  send('session/switch', { from: 'codex', agent: 'claude' });
  try { assert.equal((await client.next('error')).code, 'busy'); }
  finally { finish(); }
  await client.next('session/event', e => e.event.kind === 'turn_ended');
  send('session/sync');
  assert.equal((await client.next('session/sync/result')).agent, 'codex');
});

test('failed switch preserves old owner and editable note', async t => {
  const { client, send, ask, calls } = await setup(t, { claudeSession: async () => { throw new Error('offline'); } });
  send('session/memory', { previous: '', note: 'blue theme' });
  assert.equal((await client.next('session/sync/result')).note, 'blue theme');
  send('session/switch', { agent: 'claude', from: 'codex' });
  await client.next('error');
  await ask('codex', 'go');
  assert.match(calls[0][1], /blue theme/);
  await ask('codex', 'go again');
  assert.equal(calls[1][1], 'go again');
});

test('folder notes and updates survive restart without sharing other user prompts or projects', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'continuity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Continuity(dir);
  const first = store.open('.', 'codex');
  first.project.data.note = 'use light theme';
  first.bind('codex', 'a', '', false);
  first.prepare('codex', 'one').commit([{ role: 'user', text: 'only this thread' }, { role: 'assistant', text: 'build passed' }]);
  const restarted = new Continuity(dir);
  const other = restarted.open('.', 'kimi');
  other.bind('kimi', 'b', '', false);
  const delta = other.prepare('kimi', 'next');
  assert.match(delta.wire, /use light theme.*build passed/);
  assert.doesNotMatch(delta.wire, /only this thread/);
  assert.equal(other.prepare('kimi', 'next').wire, delta.wire);
  delta.commit([{ role: 'user', text: 'next' }]);
  assert.equal(other.prepare('kimi', 'last').wire, 'last');
  const outside = restarted.open('..', 'codex');
  outside.bind('codex', 'a', '', false);
  assert.equal(outside.prepare('codex', 'isolated').wire, 'isolated');
  const same = restarted.open('.', 'codex', 'a');
  same.bind('claude', 'c', '', false);
  assert.match(same.prepare('claude', 'back').wire, /only this thread/);
});

test('timeline retains two identical prompts and their identities after a switch and a late retry', async t => {
  const { client, send, calls } = await setup(t);
  send('gateway/config', { protocol: 2, timeline: 1 });
  await client.next('gateway/config/result');
  const inputs = [randomUUID(), randomUUID()];
  for (const inputId of inputs) {
    send('session/prompt', { inputId, agent: 'codex', text: 'continue' });
    assert.ok((await client.next('session/prompt/result')).accepted);
    await client.next('session/event', e => e.event.kind === 'turn_ended');
  }
  send('session/sync');
  const before = await client.next('session/sync/result');
  assert.equal(before.entries.length, 4);
  assert.deepEqual(before.entries.filter(e => e.role === 'user').map(e => e.id), inputs);
  assert.equal(new Set(before.entries.map(e => e.id)).size, 4);
  send('session/prompt', { inputId: inputs[0], agent: 'codex', text: 'continue' });
  assert.ok((await client.next('session/prompt/result')).accepted);
  assert.equal(calls.length, 2);
  send('session/switch', { from: 'codex', agent: 'claude' });
  assert.deepEqual((await client.next('session/sync/result')).entries, before.entries);
});

test('the phone preview window does not truncate a long handoff, even after restart', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'long-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const chat = new Continuity(dir).open('.', 'codex');
  chat.bind('codex', 'first', '', false);
  const text = 'opening-marker ' + '文'.repeat(10000) + ' end-marker';
  for (let i = 0; i < 50; i++) {
    chat.prepare('codex', 'q' + i).commit([
      { role: 'user', text: 'q' + i }, { role: 'assistant', text: i ? 'x'.repeat(1500) : text },
    ]);
  }
  assert.equal(chat.thread.entries.length, 80);
  const restored = new Continuity(dir).open('.', 'codex', 'first');
  restored.bind('claude', 'second', '', false);
  const handoff = restored.prepare('claude', 'continue');
  const history = JSON.parse(handoff.wire.slice(handoff.wire.indexOf('{'))).conversation;
  assert.equal(history.length, 100);
  assert.equal(history[0].text, 'q0');
  assert.equal(history[1].text, text);
  assert.equal(history[98].text, 'q49');
  assert.equal(restored.prepare('claude', 'continue').wire, handoff.wire);
  handoff.commit([{ role: 'user', text: 'continue' }, { role: 'assistant', text: 'Claude response' }]);
  assert.equal(restored.prepare('claude', 'next').wire, 'next');
  const again = new Continuity(dir).open('.', 'claude', 'second');
  again.bind('codex', 'first', '', true);
  const delta = again.prepare('codex', 'finish').wire;
  assert.match(delta, /Claude response/);
  assert.doesNotMatch(delta, /opening-marker|q49/);
});

test('actual adapter input receives the beginning of a long answer once and no internal row ids', async t => {
  const longAnswer = 'beginning-of-result ' + 'q'.repeat(40000) + ' end-of-result';
  const runtime = scriptedRuntime({ id: 'codex', turn({ say }) { say(longAnswer); } });
  const { send, ask, client, calls } = await setup(t, { session: runtime.session.bind(runtime) });
  await ask('codex', 'first task');
  send('session/switch', { from: 'codex', agent: 'claude' });
  await client.next('session/sync/result');
  await ask('claude', 'second task');
  assert.ok(calls[0][1].includes(longAnswer));
  const wire = JSON.parse(calls[0][1].slice(calls[0][1].indexOf('{')));
  assert.deepEqual(Object.keys(wire.conversation[0]).sort(), ['agent', 'role', 'text']);
  await ask('claude', 'third task');
  assert.equal(calls[1][1], 'third task');
});
