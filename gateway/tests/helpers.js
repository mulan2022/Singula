import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { createRuntimeRegistry } from '@botiverse/oar';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { Gateway } from '../src/gateway.js';

export const TEST_TOKEN = 'test-pairing-token';

export class TestClient {
  #messages = [];
  #waiters = new Set();

  constructor(socket) {
    this.socket = socket;
    this.closed = new Promise((resolve) => {
      socket.once('close', (code) => {
        for (const waiter of this.#waiters) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error('WebSocket closed while waiting for a message.'));
        }
        this.#waiters.clear();
        resolve(code);
      });
    });
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString('utf8'));
      for (const waiter of this.#waiters) {
        if (waiter.matches(message)) {
          this.#waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
          return;
        }
      }
      this.#messages.push(message);
    });
  }

  send(message) {
    this.socket.send(JSON.stringify(message));
  }

  next(type, predicate = () => true, timeoutMs = 4000) {
    const matches = (message) => message.type === type && predicate(message);
    const index = this.#messages.findIndex(matches);
    if (index !== -1) return Promise.resolve(this.#messages.splice(index, 1)[0]);

    return new Promise((resolve, reject) => {
      const waiter = { matches, resolve, reject, timer: undefined };
      waiter.timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`Timed out waiting for ${type}.`));
      }, timeoutMs);
      this.#waiters.add(waiter);
    });
  }

  async hello(token = TEST_TOKEN) {
    this.send({ type: 'hello', token });
    return this.next('welcome');
  }
}

export async function connect(url, clients) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  const client = new TestClient(socket);
  clients.add(client);
  return client;
}

export async function startTestGateway(t, turn, {
  history,
  histories,
  session,
  kimiSession,
  kimiInstallation,
  claudeSession,
  claudeInstallation,
  antigravitySession,
  antigravityInstallation,
  dshSession,
  dshInstallation,
} = {}) {
  const runtime = scriptedRuntime({
    id: 'codex',
    turn: turn ?? (({ input, say }) => {
      say('Hello, ');
      say(input);
    }),
  });
  const kimiRuntime = scriptedRuntime({
    id: 'kimi',
    turn: ({ input, say }) => say(`Kimi: ${input}`),
  });
  const claudeRuntime = scriptedRuntime({
    id: 'claude',
    turn: ({ input, say }) => say(`Claude: ${input}`),
  });
  const antigravityRuntime = scriptedRuntime({
    id: 'antigravity',
    turn: ({ input, say }) => say(`Antigravity: ${input}`),
  });
  const dshRuntime = scriptedRuntime({
    id: 'dsh',
    turn: ({ input, say }) => say(`DSH: ${input}`),
  });
  if (session !== undefined) runtime.session = session;
  if (kimiSession !== undefined) kimiRuntime.session = kimiSession;
  if (kimiInstallation !== undefined) kimiRuntime.installation = kimiInstallation;
  if (claudeSession !== undefined) claudeRuntime.session = claudeSession;
  if (claudeInstallation !== undefined) claudeRuntime.installation = claudeInstallation;
  if (antigravitySession !== undefined) antigravityRuntime.session = antigravitySession;
  if (antigravityInstallation !== undefined) antigravityRuntime.installation = antigravityInstallation;
  if (dshSession !== undefined) dshRuntime.session = dshSession;
  if (dshInstallation !== undefined) dshRuntime.installation = dshInstallation;
  const gateway = new Gateway({
    token: TEST_TOKEN,
    runtimes: createRuntimeRegistry([runtime, kimiRuntime, claudeRuntime, antigravityRuntime, dshRuntime]),
    ...(history === undefined ? {} : { history }),
    ...(histories === undefined ? {} : { histories }),
  });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', (socket) => gateway.handleConnection(socket));
  await once(server, 'listening');
  const clients = new Set();
  const address = server.address();
  const url = `ws://127.0.0.1:${address.port}/gateway`;

  t.after(async () => {
    for (const client of clients) client.socket.terminate();
    await gateway.close();
    await new Promise((resolve) => server.close(resolve));
  });

  return {
    gateway,
    connect: () => connect(url, clients),
  };
}
