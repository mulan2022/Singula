import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { CodexHistory, runCodexAppServer } from '../src/codex-history.js';

class FakeAppServer extends EventEmitter {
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
  return new FakeAppServer((request, respond) => {
    if (request.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: request.id, result: { serverInfo: {} } });
    } else if (request.method === method) {
      respond({ jsonrpc: '2.0', id: request.id, result });
    }
  }, options.exitOnEnd);
}

test('listThreads maps only the public session fields and defaults to 100', async () => {
  const calls = [];
  const history = new CodexHistory({
    runner: async (method, params) => {
      calls.push({ method, params });
      return {
        data: [{
          id: 'thread-1',
          preview: 'First prompt',
          name: null,
          cwd: 'C:\\work',
          updatedAt: 1_763_000_000,
          turns: [{ items: ['not public'] }],
        }],
        nextCursor: 'private-cursor',
      };
    },
  });

  assert.deepEqual(await history.listThreads(), [{
    id: 'thread-1',
    preview: 'First prompt',
    name: null,
    cwd: 'C:\\work',
    updatedAt: 1_763_000_000,
  }]);
  assert.deepEqual(calls, [{ method: 'thread/list', params: { limit: 100 } }]);
});

test('readThread loads text messages in order without resuming the thread', async () => {
  const calls = [];
  const history = new CodexHistory({
    runner: async (method, params) => {
      calls.push({ method, params });
      return {
        thread: {
          turns: [
            {
              items: [
                {
                  type: 'userMessage',
                  content: [
                    { type: 'text', text: 'Hello' },
                    { type: 'image', url: 'not text' },
                    { type: 'text', text: 'world' },
                  ],
                },
                { type: 'agentMessage', text: 'Hi there' },
                { type: 'commandExecution', command: 'do not expose this' },
              ],
            },
            {
              items: [
                { type: 'userMessage', content: [{ type: 'image', url: 'ignored' }] },
                { type: 'agentMessage', text: 'Second answer' },
              ],
            },
          ],
        },
      };
    },
  });

  assert.deepEqual(await history.readThread('thread-1'), [
    { role: 'user', text: 'Hello\nworld' },
    { role: 'assistant', text: 'Hi there' },
    { role: 'assistant', text: 'Second answer' },
  ]);
  assert.deepEqual(calls, [{
    method: 'thread/read',
    params: { threadId: 'thread-1', includeTurns: true },
  }]);
});

test('listThreads rejects malformed app-server results', async () => {
  const history = new CodexHistory({ runner: async () => ({}) });
  await assert.rejects(history.listThreads(2), /invalid thread list/u);
});

test('stdio client initializes experimentalApi and performs only the requested read', async () => {
  let spawnOptions;
  const child = successfulServer('thread/list', { data: [] });
  const result = await runCodexAppServer('thread/list', { limit: 100 }, {
    spawnProcess: (command, args, options) => {
      assert.equal(command, 'codex');
      assert.deepEqual(args, ['app-server']);
      spawnOptions = options;
      return child;
    },
    platform: 'win32',
    timeoutMs: 1_000,
  });

  assert.deepEqual(result, { data: [] });
  assert.equal(spawnOptions.shell, true);
  assert.deepEqual(child.requests, [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'singula-gateway', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
    },
    { jsonrpc: '2.0', method: 'initialized' },
    { jsonrpc: '2.0', id: 2, method: 'thread/list', params: { limit: 100 } },
  ]);
  assert.equal(child.killed, false);
  assert.equal(child.exitCode, 0);
});

test('stdio client disables shell on POSIX', async () => {
  let shell;
  const result = await runCodexAppServer('thread/list', { limit: 1 }, {
    spawnProcess: (command, args, options) => {
      shell = options.shell;
      return successfulServer('thread/list', { data: [] });
    },
    platform: 'linux',
    timeoutMs: 1_000,
  });
  assert.deepEqual(result, { data: [] });
  assert.equal(shell, false);
});

test('JSON-RPC errors are rejected and the app-server is killed', async () => {
  const child = new FakeAppServer((request, respond) => {
    if (request.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: request.id, result: {} });
    } else if (request.method === 'thread/resume') {
      respond({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32602, message: 'private native failure' },
      });
    }
  }, false);

  await assert.rejects(
    runCodexAppServer('thread/resume', { threadId: 'missing', excludeTurns: false }, {
      spawnProcess: () => child,
      platform: 'linux',
      timeoutMs: 1_000,
    }),
    (error) => {
      assert.match(error.message, /thread\/resume request failed/u);
      assert.equal(error.message.includes('private native failure'), false);
      return true;
    },
  );
  assert.equal(child.killed, true);
  assert.equal(child.signalCode, 'SIGTERM');
});

test('request timeout kills a stalled app-server', async () => {
  const child = new FakeAppServer((request, respond) => {
    if (request.method === 'initialize') respond({ jsonrpc: '2.0', id: request.id, result: {} });
  }, false);

  await assert.rejects(
    runCodexAppServer('thread/list', { limit: 100 }, {
      spawnProcess: () => child,
      platform: 'linux',
      timeoutMs: 20,
    }),
    /timed out after 20 ms/u,
  );
  assert.equal(child.killed, true);
  assert.equal(child.signalCode, 'SIGTERM');
});
