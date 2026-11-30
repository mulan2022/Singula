import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { createRuntimeRegistry } from '@botiverse/oar';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { exportPublicKey, openClientSecureChannel } from '@getpaseo/relay/e2ee';
import { Gateway } from '../src/gateway.js';
import {
  createPairingOffer,
  loadRelayIdentity,
  RELAY_CHUNK_THRESHOLD,
  RelayChunkReassembler,
  RelayHost,
  splitRelayChunks,
} from '../src/relay.js';

function transportFor(socket) {
  const transport = {
    send(data) { socket.send(typeof data === 'string' ? data : Buffer.from(data)); },
    close(code = 1000, reason = '') { socket.close(code, reason); },
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  socket.on('message', (data, isBinary) => {
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    transport.onmessage?.({ data: isBinary ? bytes : data.toString(), isBinary });
  });
  socket.on('close', (code, reason) => transport.onclose?.(code, reason.toString()));
  socket.on('error', (error) => transport.onerror?.(error));
  return transport;
}

function startRelayRouter(server) {
  const controls = new Map();
  const clients = new Map();
  const daemons = new Map();
  const observed = [];
  const key = (serverId, connectionId) => `${serverId}/${connectionId}`;
  const pipe = (source, target) => {
    source.on('message', (data, isBinary) => {
      observed.push(isBinary ? Buffer.from(data).toString('base64') : data.toString());
      if (target?.readyState === WebSocket.OPEN) target.send(data, { binary: isBinary });
    });
  };
  server.on('connection', (socket, request) => {
    const url = new URL(request.url, 'http://localhost');
    const serverId = url.searchParams.get('serverId');
    const role = url.searchParams.get('role');
    const connectionId = url.searchParams.get('connectionId');
    if (role === 'server' && !connectionId) {
      controls.set(serverId, socket);
      socket.send(JSON.stringify({ type: 'sync', connectionIds: [] }));
      return;
    }
    const id = key(serverId, connectionId);
    if (role === 'client') {
      clients.set(id, socket);
      controls.get(serverId)?.send(JSON.stringify({ type: 'connected', connectionId }));
      const daemon = daemons.get(id);
      if (daemon) { pipe(socket, daemon); pipe(daemon, socket); }
    } else if (role === 'server') {
      daemons.set(id, socket);
      const client = clients.get(id);
      if (client) { pipe(client, socket); pipe(socket, client); }
    }
  });
  return observed;
}

function clientInbox(channel, socket) {
  const messages = [];
  const waiters = new Set();
  const push = (message) => {
    for (const waiter of waiters) {
      if (waiter.predicate(message)) {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        waiter.resolve(message);
        return;
      }
    }
    messages.push(message);
  };
  return {
    next(predicate = () => true) {
      const index = messages.findIndex(predicate);
      if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error('Timed out waiting for relay message.'));
        }, 5000);
        waiters.add(waiter);
      });
    },
    transportEvents: {
      onmessage(data) {
        if (typeof data !== 'string') return;
        const message = JSON.parse(data);
        push(message);
      },
      onclose() {},
      onerror() {},
    },
    channel,
    socket,
  };
}

test('relay chunking splits large PDF payloads below 1 MiB and reassembles cleanly', () => {
  const small = JSON.stringify({ type: 'ping' });
  assert.deepEqual(splitRelayChunks(small), [small]);

  const payload = JSON.stringify({
    type: 'workspace/read/result',
    name: 'manual.pdf',
    mime: 'application/pdf',
    base64: 'A'.repeat(RELAY_CHUNK_THRESHOLD * 3 + 12345),
  });
  const frames = splitRelayChunks(payload);
  assert.ok(frames.length >= 4);
  for (const frame of frames) {
    assert.ok(frame.length < 56_000, `chunk exceeded safe limit: ${frame.length}`);
  }

  const reassembler = new RelayChunkReassembler();
  let assembled = null;
  for (let i = 0; i < frames.length; i += 1) {
    assembled = reassembler.push(frames[i]);
    if (i < frames.length - 1) assert.equal(assembled, null);
  }
  assert.equal(assembled, payload);
});

test('relay identity persists and pairing offers retain the host public key', async (t) => {
  const cwd = await mkdtemp(path.join(process.cwd(), '.local', 'relay-identity-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const first = await loadRelayIdentity({ cwd });
  const second = await loadRelayIdentity({ cwd });
  assert.equal(first.serverId, second.serverId);
  assert.equal(first.publicKey, second.publicKey);
  const offer = createPairingOffer({ token: 'secret', identity: first });
  const decoded = JSON.parse(Buffer.from(offer.slice(5), 'base64url').toString());
  assert.equal(decoded.publicKey, first.publicKey);
  assert.equal(decoded.serverId, first.serverId);
  assert.equal(decoded.token, 'secret');
});

test('Gateway exchanges protected E2EE protocol messages through an opaque relay', async (t) => {
  const cwd = await mkdtemp(path.join(process.cwd(), '.local', 'relay-gateway-'));
  const identity = await loadRelayIdentity({ cwd });
  const runtimes = createRuntimeRegistry([
    scriptedRuntime({ id: 'codex', turn: ({ say }) => say('ok') }),
    scriptedRuntime({ id: 'kimi', turn: ({ say }) => say('ok') }),
    scriptedRuntime({ id: 'claude', turn: ({ say }) => say('ok') }),
  ]);
  const token = 'relay-secret-token';
  const gateway = new Gateway({ token, runtimes });
  const router = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(router, 'listening');
  const observed = startRelayRouter(router);
  const endpoint = `ws://127.0.0.1:${router.address().port}`;
  const host = new RelayHost({ gateway, identity, endpoint });
  host.start();
  const sockets = new Set();
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    host.close();
    await gateway.close();
    for (const client of router.clients) client.terminate();
    await new Promise((resolve) => router.close(resolve));
    await rm(cwd, { recursive: true, force: true });
  });

  const openClient = async () => {
    const connectionId = `client_${Math.random().toString(36).slice(2)}`;
    const url = `${endpoint}/ws?serverId=${identity.serverId}&role=client&connectionId=${connectionId}&v=2`;
    const socket = new WebSocket(url);
    sockets.add(socket);
    const events = {};
    const channelPromise = openClientSecureChannel(transportFor(socket), {
      daemonPublicKeyB64: exportPublicKey(identity.keyPair.publicKey),
      minimumMode: 'protected',
      events: {
        onopen() { events.onopen?.(); },
        onmessage(data) { events.onmessage?.(data); },
        onclose() {},
        onerror() {},
      },
    });
    const channel = await channelPromise;
    const inbox = clientInbox(channel, socket);
    events.onmessage = inbox.transportEvents.onmessage;
    return { channel, socket, inbox };
  };

  const first = await openClient();
  await first.channel.send(JSON.stringify({ type: 'hello', token }));
  assert.equal((await first.inbox.next((message) => message.type === 'welcome')).version, '0.1.0');
  await first.channel.send(JSON.stringify({ type: 'agents/list' }));
  const agents = await first.inbox.next((message) => message.type === 'agents/list/result');
  assert.deepEqual(agents.agents.map((agent) => agent.id), ['codex', 'kimi', 'claude', 'antigravity', 'dsh']);
  assert.equal(first.channel.securityMode(), 'protected');
  assert.equal(observed.join('\n').includes(token), false);

  first.channel.close();
  const second = await openClient();
  await second.channel.send(JSON.stringify({ type: 'hello', token }));
  assert.equal((await second.inbox.next((message) => message.type === 'welcome')).type, 'welcome');
  await second.channel.send(JSON.stringify({ type: 'agents/list' }));
  assert.equal((await second.inbox.next((message) => message.type === 'agents/list/result')).agents.length, 5);
  second.channel.close();
});
