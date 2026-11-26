import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { KimiHistory, runKimiAcp } from '../src/kimi-history.js';

class FakeAcpServer extends EventEmitter {
  constructor(onRequest, exitOnEnd = true) {
    super();
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.requests = [];
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new Writable({
      write: (chunk, encoding, callback) => {
        const request = JSON.parse(chunk.toString('utf8'));
        this.requests.push(request);
        onRequest(request, (response) => {
          this.stdout.write(`${JSON.stringify(response)}\n`);
        }, (notification) => {
          this.stdout.write(`${JSON.stringify(notification)}\n`);
        });
        callback();
      },
    });
    this.stdin.on('finish', () => {
      if (exitOnEnd) this.exit(0);
    });
  }

  exit(code, signal = null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }

  kill() {
    this.killed = true;
    queueMicrotask(() => this.exit(null, 'SIGTERM'));
    return true;
  }
}

function successfulServer(method, result, options = {}) {
  return new FakeAcpServer((request, respond, notify) => {
    if (request.method === 'initialize' || request.method === 'authenticate') {
      respond({ jsonrpc: '2.0', id: request.id, result: {} });
    } else if (request.method === method) {
      options.beforeResponse?.(notify);
      respond({ jsonrpc: '2.0', id: request.id, result });
    }
  }, options.exitOnEnd);
}

test('listThreads maps ACP sessions to public history fields', async () => {
  const calls = [];
  const history = new KimiHistory({
    runner: async (method, params) => {
      calls.push({ method, params });
      return {
        sessions: [
          {
            sessionId: 'kimi-1',
            title: 'First question',
            cwd: 'C:\\work',
            updatedAt: '2025-11-01T00:00:00.999Z',
            additionalDirectories: ['not public'],
          },
          { sessionId: 'kimi-2', title: null, cwd: '/work', updatedAt: null },
        ],
        nextCursor: 'private-cursor',
      };
    },
  });

  assert.deepEqual(await history.listThreads(), [{
    id: 'kimi-1',
    preview: 'First question',
    name: 'First question',
    cwd: 'C:\\work',
    updatedAt: Math.floor(Date.parse('2025-11-01T00:00:00.999Z') / 1_000),
  }, {
    id: 'kimi-2',
    preview: '',
    name: null,
    cwd: '/work',
    updatedAt: null,
  }]);
  assert.deepEqual(calls, [{ method: 'session/list', params: {} }]);
});

test('readThread loads a session and maps only user and agent text updates', async () => {
  const calls = [];
  const history = new KimiHistory({
    runner: async (method, params, options) => {
      calls.push({ method, params });
      for (const update of [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hello' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } },
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private thought' } },
        { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'not public' },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'not text' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Second chunk' } },
      ]) {
        options.onNotification({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'kimi-1', update } });
      }
      options.onNotification({ jsonrpc: '2.0', method: 'other/notification', params: {} });
      return {};
    },
  });

  assert.deepEqual(await history.readThread('kimi-1'), [
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hi' },
    { role: 'assistant', text: 'Second chunk' },
  ]);
  assert.deepEqual(calls, [{
    method: 'session/load',
    params: { sessionId: 'kimi-1', cwd: process.cwd(), mcpServers: [] },
  }]);
});

test('listThreads rejects malformed Kimi results', async () => {
  const history = new KimiHistory({ runner: async () => ({}) });
  await assert.rejects(history.listThreads(), /invalid session list/u);
});

test('stdio client initializes and authenticates before the read, then closes', async () => {
  let spawnOptions;
  const child = successfulServer('session/list', { sessions: [] });
  const result = await runKimiAcp('session/list', {}, {
    spawnProcess: (command, args, options) => {
      assert.equal(command, 'kimi');
      assert.deepEqual(args, ['acp']);
      spawnOptions = options;
      return child;
    },
    platform: 'win32',
    timeoutMs: 1_000,
  });

  assert.deepEqual(result, { sessions: [] });
  assert.equal(spawnOptions.shell, true);
  assert.deepEqual(child.requests, [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
      },
    },
    { jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: 'login' } },
    { jsonrpc: '2.0', id: 3, method: 'session/list', params: {} },
  ]);
  assert.equal(child.killed, false);
  assert.equal(child.exitCode, 0);
});

test('stdio client disables shell on POSIX and captures replay notifications', async () => {
  let shell;
  const updates = [];
  const child = successfulServer('session/load', {}, {
    beforeResponse: (notify) => notify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'kimi-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer' } },
      },
    }),
  });
  await runKimiAcp('session/load', { sessionId: 'kimi-1', cwd: '/work', mcpServers: [] }, {
    onNotification: (notification) => updates.push(notification),
    spawnProcess: (command, args, options) => {
      shell = options.shell;
      return child;
    },
    platform: 'linux',
    timeoutMs: 1_000,
  });

  assert.equal(shell, false);
  assert.equal(updates[0].params.update.content.text, 'Answer');
  assert.equal(child.killed, false);
});

test('JSON-RPC errors are rejected and Kimi is killed', async () => {
  const child = new FakeAcpServer((request, respond) => {
    if (request.method === 'initialize' || request.method === 'authenticate') {
      respond({ jsonrpc: '2.0', id: request.id, result: {} });
    } else if (request.method === 'session/load') {
      respond({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32602, message: 'private native failure' },
      });
    }
  }, false);

  await assert.rejects(
    runKimiAcp('session/load', { sessionId: 'missing', cwd: '/work', mcpServers: [] }, {
      spawnProcess: () => child,
      platform: 'linux',
      timeoutMs: 1_000,
    }),
    (error) => {
      assert.match(error.message, /session\/load request failed/u);
      assert.equal(error.message.includes('private native failure'), false);
      return true;
    },
  );
  assert.equal(child.killed, true);
  assert.equal(child.signalCode, 'SIGTERM');
});

test('request timeout kills a stalled Kimi process', async () => {
  const child = new FakeAcpServer((request, respond) => {
    if (request.method === 'initialize') respond({ jsonrpc: '2.0', id: request.id, result: {} });
  }, false);

  await assert.rejects(
    runKimiAcp('session/list', {}, {
      spawnProcess: () => child,
      platform: 'linux',
      timeoutMs: 20,
    }),
    /timed out after 20 ms/u,
  );
  assert.equal(child.killed, true);
  assert.equal(child.signalCode, 'SIGTERM');
});

test('readThread reuses the native session cwd from the latest list', async () => {
  const calls = [];
  const history = new KimiHistory({
    cwd: 'C:\\gateway',
    runner: async (method, params) => {
      calls.push({ method, params });
      if (method === 'session/list') {
        return { sessions: [{ sessionId: 'kimi-1', title: 'Work', cwd: 'D:\\work', updatedAt: null }] };
      }
      return {};
    },
  });

  await history.listThreads();
  assert.deepEqual(await history.readThread('kimi-1'), []);
  assert.deepEqual(calls[1], {
    method: 'session/load',
    params: { sessionId: 'kimi-1', cwd: 'D:\\work', mcpServers: [] },
  });
});

test('readThread prefers native transcripts and retains ACP for unknown sessions', async () => {
  const history = new KimiHistory({
    runner: async () => {
      throw new Error('This session is in use by another Kimi Code CLI instance.');
    },
    transcripts: {
      readThread: async (id) => id === 'kimi-active'
        ? [{ role: 'user', text: 'Still readable' }]
        : undefined,
    },
  });

  assert.deepEqual(await history.readThread('kimi-active'), [{ role: 'user', text: 'Still readable' }]);
  await assert.rejects(history.readThread('kimi-missing'), /in use/u);
});
