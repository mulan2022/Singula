import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { startTestGateway, TEST_TOKEN } from './helpers.js';

test('hello validates the pairing token and closes an invalid client', async (t) => {
  const gateway = await startTestGateway(t);
  const invalid = await gateway.connect();
  invalid.send({ type: 'hello', token: 'wrong-token' });
  const error = await invalid.next('error');
  assert.equal(error.code, 'unauthorized');
  assert.equal(JSON.stringify(error).includes('wrong-token'), false);
  assert.equal(await invalid.closed, 4001);

  const valid = await gateway.connect();
  const welcome = await valid.hello();
  assert.equal(welcome.version, '0.1.0');
  assert.deepEqual(welcome.agents, ['codex', 'kimi', 'claude', 'antigravity', 'dsh']);
});

test('request and session IDs keep late successes and failures scoped to their origin', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();
  const first = randomUUID();
  const second = randomUUID();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd(), requestId: first });
  client.send({ type: 'session/create', agent: 'claude', cwd: process.cwd(), requestId: second });
  const a = await client.next('session/created');
  const b = await client.next('session/created');
  assert.equal(a.requestId, first);
  assert.equal(b.requestId, second);
  assert.notEqual(a.sessionId, b.sessionId);

  const missing = randomUUID();
  const write = randomUUID();
  const sync = randomUUID();
  client.send({ type: 'workspace/write', requestId: write, sessionId: missing, path: 'same.png', base64: 'YWJj' });
  client.send({ type: 'session/sync', requestId: sync, sessionId: b.sessionId });
  const failure = await client.next('error');
  assert.equal(failure.code, 'invalid_session');
  assert.equal(failure.requestId, write);
  assert.equal(failure.sessionId, missing);
  const result = await client.next('session/sync/result');
  assert.equal(result.requestId, sync);
  assert.equal(result.sessionId, b.sessionId);
  assert.equal(result.agent, 'claude');
  assert.deepEqual(result.entries, []);
});

test('create, prompt, and coalesced OAR events use one gateway session', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'agents/list' });
  const list = await client.next('agents/list/result');
  assert.deepEqual(list.agents.map((agent) => agent.id), ['codex', 'kimi', 'claude', 'antigravity', 'dsh']);
  assert.equal(list.agents[0].installation.kind, 'available');
  assert.deepEqual(list.agents[0].models, []);
  assert.equal(list.agents[1].installation.kind, 'available');

  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd(), model: 'scripted-1' });
  const created = await client.next('session/created');
  assert.equal(typeof created.sessionId, 'string');
  assert.equal(typeof created.nativeSessionId, 'string');

  const inputId = randomUUID();
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'world', inputId });
  const prompt = await client.next('session/prompt/result');
  assert.equal(prompt.accepted, true);
  assert.equal(prompt.status, 'accepted');
  assert.equal(prompt.inputId, inputId);

  const text = await client.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.sessionId, created.sessionId);
  assert.equal(text.event.text, 'Hello, world');
  const ended = await client.next('session/event', (message) => message.event.kind === 'turn_ended');
  assert.equal(ended.event.outcome.kind, 'completed');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  assert.equal((await client.next('session/disposed')).sessionId, created.sessionId);
});

test('session controls use the selected Kimi runtime', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'session/create', agent: 'kimi', cwd: process.cwd(), resume: 'kimi-native-1' });
  const created = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'hello' });
  assert.equal((await client.next('session/prompt/result')).accepted, true);
  const text = await client.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.event.text, 'Kimi: hello');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  await client.next('session/disposed');
});

test('session controls use the selected Claude runtime', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'session/create', agent: 'claude', cwd: process.cwd(), resume: 'claude-native-1' });
  const created = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'hello' });
  assert.equal((await client.next('session/prompt/result')).accepted, true);
  const text = await client.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.event.text, 'Claude: hello');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  await client.next('session/disposed');
});

test('session controls use the selected Antigravity runtime', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'session/create', agent: 'antigravity', cwd: process.cwd(), resume: 'agy-native-1' });
  const created = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'hello' });
  assert.equal((await client.next('session/prompt/result')).accepted, true);
  const text = await client.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.event.text, 'Antigravity: hello');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  await client.next('session/disposed');
});

test('session controls use the selected DSH runtime', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'session/create', agent: 'dsh', cwd: process.cwd(), resume: 'dsh-native-1' });
  const created = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'hello' });
  assert.equal((await client.next('session/prompt/result')).accepted, true);
  const text = await client.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.event.text, 'DSH: hello');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  await client.next('session/disposed');
});

test('agents/list probes Kimi independently of Codex', async (t) => {
  const gateway = await startTestGateway(t, undefined, {
    kimiInstallation: async () => { throw new Error('private probe failure'); },
  });
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'agents/list' });
  const result = await client.next('agents/list/result');
  assert.equal(result.agents[0].installation.kind, 'available');
  assert.equal(result.agents[0].error, undefined);
  assert.deepEqual(result.agents[1], {
    id: 'kimi',
    models: [],
    error: { code: 'agent_unavailable', message: 'Kimi Code is not available.' },
  });
});

test('abort and explicit dispose control the native session', async (t) => {
  const gateway = await startTestGateway(t, async ({ signal }) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  });
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });
  const created = await client.next('session/created');

  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'wait' });
  assert.equal((await client.next('session/prompt/result')).accepted, true);
  client.send({ type: 'session/abort', sessionId: created.sessionId });
  assert.equal((await client.next('session/abort/result')).accepted, true);
  const ended = await client.next('session/event', (message) => message.event.kind === 'turn_ended');
  assert.equal(ended.event.outcome.kind, 'aborted');

  client.send({ type: 'session/dispose', sessionId: created.sessionId });
  await client.next('session/disposed');
  client.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'after dispose' });
  assert.equal((await client.next('error')).code, 'invalid_session');
});

test('completion before acknowledgement stays final and the same input is not run twice', async (t) => {
  let calls = 0;
  let emit;
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const server = await startTestGateway(t, undefined, { session: async () => ({
    id: 'mock-fast',
    events(listener) { emit = listener; return () => {}; },
    async prompt(text, { inputId }) {
      calls++;
      emit({ kind: 'text_delta', text: 'done' });
      emit({ kind: 'turn_ended', outcome: { kind: 'completed' } });
      await waiting;
      return { kind: 'accepted', request: { body: { inputId } } };
    },
    async dispose() {},
  }) });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });
  const { sessionId } = await client.next('session/created');
  const inputId = randomUUID();
  const ask = { type: 'session/prompt', sessionId, inputId, text: 'question' };
  client.send(ask);
  await client.next('session/event', evt => evt.event.kind === 'turn_ended');
  client.send({ type: 'session/status', sessionId, requestId: randomUUID() });
  assert.equal((await client.next('session/status/result')).pending, true);
  release();
  assert.equal((await client.next('session/prompt/result')).running, false);
  client.send(ask);
  assert.equal((await client.next('session/prompt/result')).running, false);
  assert.equal(calls, 1);
  client.send({ type: 'session/sync', sessionId });
  const sync = await client.next('session/sync/result');
  assert.equal(sync.running, false);
  assert.deepEqual(sync.entries.map(e => e.text), ['question', 'done']);
});

test('discovery and a stalled adapter do not block sync and abort or revive the cancelled turn', async (t) => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const server = await startTestGateway(t, undefined, {
    kimiInstallation: async () => { await waiting; return { kind: 'missing' }; },
    session: async () => ({
      id: 'mock-blocked',
      events() { return () => {}; },
      async prompt(text, { inputId }) {
        await waiting;
        return { kind: 'accepted', request: { body: { inputId } } };
      },
      async abort() { return { kind: 'accepted' }; },
      async dispose() {},
    }),
  });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'agents/list' });
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });
  const { sessionId } = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId, inputId: randomUUID(), text: 'slow' });
  client.send({ type: 'session/sync', sessionId });
  assert.equal((await client.next('session/sync/result')).pending, true);
  client.send({ type: 'session/abort', sessionId });
  assert.equal((await client.next('session/abort/result')).accepted, true);
  release();
  await client.next('agents/list/result');
  client.send({ type: 'session/sync', sessionId });
  const sync = await client.next('session/sync/result');
  assert.equal(sync.pending, false);
  assert.equal(sync.running, false);
});

test('an unknown session returns a sanitized invalid_session error', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/prompt', sessionId: randomUUID(), text: 'nobody' });
  const error = await client.next('error');
  assert.deepEqual(error, {
    type: 'error',
    code: 'invalid_session',
    message: 'Unknown or disposed session.',
  });
});

test('client disconnect leaves the harness session usable by another client', async (t) => {
  const gateway = await startTestGateway(t);
  const first = await gateway.connect();
  await first.hello();
  first.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });
  const created = await first.next('session/created');
  first.socket.close();
  await first.closed;

  const second = await gateway.connect();
  await second.hello();
  second.send({ type: 'session/prompt', sessionId: created.sessionId, text: 'still alive' });
  assert.equal((await second.next('session/prompt/result')).accepted, true);
  const text = await second.next('session/event', (message) => message.event.kind === 'text_delta');
  assert.equal(text.event.text, 'Hello, still alive');
  second.send({ type: 'session/dispose', sessionId: created.sessionId });
  await second.next('session/disposed');
});

test('sessions/list and session/history return native Codex history', async (t) => {
  const calls = [];
  const history = {
    listThreads: async () => {
      calls.push('list');
      return [{ id: 'native-1', preview: 'Question', name: 'Named', cwd: 'C:\\work', updatedAt: 123 }];
    },
    readThread: async (nativeSessionId) => {
      calls.push(nativeSessionId);
      return [{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Answer' }];
    },
  };
  const gateway = await startTestGateway(t, undefined, { history });
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'sessions/list' });
  assert.deepEqual(await client.next('sessions/list/result'), {
    type: 'sessions/list/result',
    agent: 'codex',
    sessions: [{ id: 'native-1', preview: 'Question', name: 'Named', cwd: 'C:\\work', updatedAt: 123 }],
  });

  client.send({ type: 'session/history', nativeSessionId: 'native-1' });
  assert.deepEqual(await client.next('session/history/result'), {
    type: 'session/history/result',
    agent: 'codex',
    nativeSessionId: 'native-1',
    entries: [{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Answer' }],
  });
  assert.deepEqual(calls, ['list', 'native-1']);
});

test('history requests route to Codex by default and the selected Kimi or Claude reader', async (t) => {
  const calls = [];
  const histories = {
    codex: {
      listThreads: async () => {
        calls.push('codex:list');
        return [{ id: 'codex-1', preview: 'Codex', name: null, cwd: 'C:\\codex', updatedAt: 1 }];
      },
      readThread: async (id) => {
        calls.push(`codex:${id}`);
        return [{ role: 'assistant', text: 'Codex answer' }];
      },
    },
    kimi: {
      listThreads: async () => {
        calls.push('kimi:list');
        return [{ id: 'kimi-1', preview: 'Kimi', name: 'Kimi', cwd: 'C:\\kimi', updatedAt: 2 }];
      },
      readThread: async (id) => {
        calls.push(`kimi:${id}`);
        return [{ role: 'assistant', text: 'Kimi answer' }];
      },
    },
    claude: {
      listThreads: async () => {
        calls.push('claude:list');
        return [{ id: 'claude-1', preview: 'Claude', name: null, cwd: 'C:\\claude', updatedAt: 3 }];
      },
      readThread: async (id) => {
        calls.push(`claude:${id}`);
        return [{ role: 'assistant', text: 'Claude answer' }];
      },
    },
  };
  const gateway = await startTestGateway(t, undefined, { histories });
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'sessions/list' });
  assert.equal((await client.next('sessions/list/result')).sessions[0].id, 'codex-1');
  client.send({ type: 'sessions/list', agent: 'kimi' });
  assert.equal((await client.next('sessions/list/result')).sessions[0].id, 'kimi-1');
  client.send({ type: 'sessions/list', agent: 'claude' });
  assert.equal((await client.next('sessions/list/result')).sessions[0].id, 'claude-1');
  client.send({ type: 'session/history', nativeSessionId: 'codex-1' });
  assert.equal((await client.next('session/history/result')).entries[0].text, 'Codex answer');
  client.send({ type: 'session/history', agent: 'kimi', nativeSessionId: 'kimi-1' });
  assert.equal((await client.next('session/history/result')).entries[0].text, 'Kimi answer');
  client.send({ type: 'session/history', agent: 'claude', nativeSessionId: 'claude-1' });
  assert.equal((await client.next('session/history/result')).entries[0].text, 'Claude answer');
  assert.deepEqual(calls, [
    'codex:list', 'kimi:list', 'claude:list',
    'codex:codex-1', 'kimi:kimi-1', 'claude:claude-1',
  ]);

  client.send({ type: 'sessions/list', agent: 'other' });
  const error = await client.next('error');
  assert.equal(error.code, 'unsupported_agent');
  assert.match(error.message, /codex, kimi, claude/u);
});

test('history failures are fixed and native details are not reflected', async (t) => {
  const secret = 'raw-native-token';
  const history = {
    listThreads: async () => { throw new Error(secret); },
    readThread: async () => { throw new Error(secret); },
  };
  const gateway = await startTestGateway(t, undefined, { history });
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'sessions/list' });
  const listError = await client.next('error');
  assert.equal(listError.code, 'sessions_list_failed');
  assert.equal(JSON.stringify(listError).includes(secret), false);

  client.send({ type: 'session/history', nativeSessionId: 'native-1' });
  const historyError = await client.next('error');
  assert.equal(historyError.code, 'session_history_failed');
  assert.equal(JSON.stringify(historyError).includes(secret), false);

  client.send({ type: 'session/history' });
  assert.equal((await client.next('error')).code, 'invalid_request');
});

test('session_create_failed includes a bounded safe diagnostic cause', async (t) => {
  const detail = `Invalid model configuration: ${'x'.repeat(500)}`;
  const gateway = await startTestGateway(t, undefined, {
    session: async () => {
      throw new Error('Native session creation failed.', { cause: new Error(detail) });
    },
  });
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd(), model: 'bad-model' });

  const error = await client.next('error');
  assert.equal(error.code, 'session_create_failed');
  assert.match(error.message, /The Codex session could not be created\. Cause: Invalid model configuration:/u);
  assert.ok(error.message.length < 400);
});

test('session_create_failed omits causes that may contain credentials', async (t) => {
  const secret = 'do-not-leak-this-token';
  const gateway = await startTestGateway(t, undefined, {
    session: async () => {
      throw new Error('Native session creation failed.', {
        cause: new Error(`Invalid model configuration for token=${secret}`),
      });
    },
  });
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });

  const error = await client.next('error');
  assert.deepEqual(error, {
    type: 'error',
    code: 'session_create_failed',
    message: 'The Codex session could not be created.',
  });
  assert.equal(JSON.stringify(error).includes(secret), false);
});

test('a Codex thread with an active writer reports that the session is in use', async (t) => {
  const gateway = await startTestGateway(t, undefined, {
    session: async () => {
      throw Object.assign(new Error('Native writer details'), { name: 'SessionUnavailableError', reason: 'in_use' });
    },
  });
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd(), resume: 'thread-1' });
  assert.deepEqual(await client.next('error'), {
    type: 'error', code: 'resume_in_use', message: 'Another Codex client is using this conversation.',
  });
});

test('gateway/config updates sessionIdleMs including disabling auto-close with 0', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();

  client.send({ type: 'gateway/config', sessionIdleMs: 3_600_000 });
  assert.deepEqual(await client.next('gateway/config/result'), {
    type: 'gateway/config/result',
    sessionIdleMs: 3_600_000,
    subscriptionQuotas: true,
    subscriptionQuotaAgents: ['codex', 'kimi', 'claude', 'antigravity'],
  });

  client.send({ type: 'gateway/config', sessionIdleMs: 0 });
  assert.deepEqual(await client.next('gateway/config/result'), {
    type: 'gateway/config/result',
    sessionIdleMs: 0,
    subscriptionQuotas: true,
    subscriptionQuotaAgents: ['codex', 'kimi', 'claude', 'antigravity'],
  });

  client.send({ type: 'gateway/config', sessionIdleMs: 500 });
  assert.equal((await client.next('error')).code, 'invalid_request');
});
