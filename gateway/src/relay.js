import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import { createHostLink } from './direct-host.js';
import {
  exportPublicKey,
  exportSecretKey,
  generateKeyPair,
  importSecretKey,
  importPublicKey,
  openDaemonSecureChannel,
} from '@getpaseo/relay/e2ee';

export const DEFAULT_RELAY_ENDPOINT = 'wss://relay.paseo.sh';
const PAIRING_PREFIX = 'sgr1.';
export const RELAY_CHUNK_THRESHOLD = 48_000;
export const RELAY_CHUNK_SIZE = 48_000;
const RELAY_MAX_INFLIGHT = 16;
const RELAY_MAX_REASSEMBLED_CHARS = 28 * 1024 * 1024;

/** Split oversized JSON strings into WebSocket-safe frames (< 1 MiB Cloudflare DO cap). */
export function splitRelayChunks(data) {
  if (typeof data !== 'string' || data.length <= RELAY_CHUNK_THRESHOLD) return [data];
  const id = randomBytes(8).toString('hex');
  const total = Math.ceil(data.length / RELAY_CHUNK_SIZE);
  const frames = [];
  for (let i = 0; i < total; i += 1) {
    const slice = data.slice(i * RELAY_CHUNK_SIZE, (i + 1) * RELAY_CHUNK_SIZE);
    frames.push(JSON.stringify({ __sgrChunk: 1, id, i, n: total, d: slice }));
  }
  return frames;
}

/** Reassembles chunked relay frames while passing ordinary messages straight through. */
export class RelayChunkReassembler {
  #inflight = new Map();

  push(data) {
    if (typeof data !== 'string' || !data.startsWith('{"__sgrChunk":1,')) return data;
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      return data;
    }
    if (!frame || frame.__sgrChunk !== 1 || typeof frame.id !== 'string' || typeof frame.d !== 'string') return data;
    if (!Number.isInteger(frame.i) || !Number.isInteger(frame.n) || frame.n < 1 || frame.i < 0 || frame.i >= frame.n) {
      return null;
    }
    if (frame.n * RELAY_CHUNK_SIZE > RELAY_MAX_REASSEMBLED_CHARS) return null;

    let entry = this.#inflight.get(frame.id);
    if (!entry) {
      if (this.#inflight.size >= RELAY_MAX_INFLIGHT) {
        const oldestKey = this.#inflight.keys().next().value;
        if (oldestKey !== undefined) this.#inflight.delete(oldestKey);
      }
      entry = { parts: new Array(frame.n), received: 0, total: frame.n };
      this.#inflight.set(frame.id, entry);
    }
    if (entry.total !== frame.n) {
      this.#inflight.delete(frame.id);
      return null;
    }
    if (entry.parts[frame.i] === undefined) {
      entry.parts[frame.i] = frame.d;
      entry.received += 1;
    }
    if (entry.received === entry.total) {
      this.#inflight.delete(frame.id);
      return entry.parts.join('');
    }
    return null;
  }

  clear() {
    this.#inflight.clear();
  }
}

function relayUrl(endpoint, identity, role, connectionId) {
  const url = new URL('/ws', endpoint);
  url.searchParams.set('serverId', identity.serverId);
  url.searchParams.set('role', role);
  if (connectionId) url.searchParams.set('connectionId', connectionId);
  url.searchParams.set('v', '2');
  return url.toString();
}

/** Load or create the stable host identity used by pairing offers. */
export async function loadRelayIdentity({ cwd = process.cwd() } = {}) {
  const directory = path.join(cwd, '.local');
  const identityPath = path.join(directory, 'relay.json');
  let stored;
  try {
    stored = JSON.parse(await readFile(identityPath, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  if (stored !== undefined) {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)
      || typeof stored.serverId !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/u.test(stored.serverId)
      || typeof stored.secretKey !== 'string' || typeof stored.publicKey !== 'string') {
      throw new Error('The relay identity file is invalid.');
    }
    const keyPair = { secretKey: importSecretKey(stored.secretKey), publicKey: undefined };
    const publicKey = importPublicKey(stored.publicKey);
    keyPair.publicKey = publicKey;
    if (exportPublicKey(publicKey) !== stored.publicKey) {
      throw new Error('The relay identity public key is invalid.');
    }
    return { serverId: stored.serverId, keyPair, publicKey: stored.publicKey };
  }

  const keyPair = generateKeyPair();
  const identity = {
    serverId: `singula_${randomBytes(18).toString('base64url')}`,
    publicKey: exportPublicKey(keyPair.publicKey),
    secretKey: exportSecretKey(keyPair.secretKey),
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(identityPath, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  return { serverId: identity.serverId, keyPair, publicKey: identity.publicKey };
}

export function createPairingOffer({ token, identity, endpoint = DEFAULT_RELAY_ENDPOINT }) {
  if (typeof token !== 'string' || !token) throw new Error('A gateway token is required.');
  const payload = JSON.stringify({
    v: 1,
    serverId: identity.serverId,
    publicKey: identity.publicKey,
    endpoint,
    token,
  });
  return `${PAIRING_PREFIX}${Buffer.from(payload).toString('base64url')}`;
}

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

/** Minimal ws-compatible facade over one protected relay data channel. */
class RelayClientSocket {
  constructor(mode) {
    this.mode = mode;
    // Limit the burst even for older phones that cannot retry a lost response.
    this.downloadChunkBytes = 64 * 1024;
    this.readyState = 0;
    this.handlers = { message: new Set(), close: new Set(), error: new Set() };
    this.channel = null;
    this.transport = null;
    this.pending = [];
    this.reassembler = new RelayChunkReassembler();
    this.sendQueue = Promise.resolve();
  }

  on(event, handler) {
    this.handlers[event]?.add(handler);
  }

  emit(event, ...args) {
    if (event === 'close' || event === 'error') {
      if (this.ended) return;
      this.ended = true;
      this.readyState = 3;
      this.direct?.close();
      this.direct = undefined;
    }
    for (const handler of this.handlers[event] ?? []) handler(...args);
  }

  requireLan() {
    this.fixed = true;
  }

  enableDirect() {
    if (this.mode === 'off') return undefined;
    const mode = this.fixed ? 'fixed' : this.mode;
    this.direct ??= createHostLink(data => this.sendRelay(data), data => this.emit('message', data), mode);
    return mode;
  }

  transportLost() {
    if (this.ended || this.detached) return;
    this.reassembler.clear();
    if (this.direct?.detach(() => this.emit('close'))) {
      this.detached = true;
      this.channel = null;
      this.transport = null;
      this.rawSocket = null;
      return;
    }
    this.emit('close');
  }

  events() {
    return {
      onopen: () => { if (!this.ended) this.readyState = 1; },
      onmessage: (data) => {
        if (this.detached || this.ended) return;
        const full = this.reassembler.push(data);
        if (full === null || this.direct?.receive(full)) return;
        if (this.fixed && !this.direct && !full.startsWith('{"type":"gateway/config",')) return;
        if (!this.fixed || !this.direct) this.emit('message', full);
      },
      onclose: () => this.transportLost(),
      onerror: () => this.transportLost(),
    };
  }

  send(data) {
    if (this.direct?.send(data)) return;
    if (this.ended || this.detached) return;
    if (!this.fixed || data.startsWith('{"type":"gateway/config/result",') || data.startsWith('{"type":"welcome",')) {
      this.sendRelay(data);
    }
  }

  sendRelay(data) {
    if (this.readyState !== 1) throw new Error('Relay channel is not open.');
    if (!this.channel) {
      this.pending.push(data);
      return;
    }
    const channel = this.channel;
    const frames = splitRelayChunks(data);
    for (let idx = 0; idx < frames.length; idx += 1) {
      const frame = frames[idx];
      this.sendQueue = this.sendQueue
        .then(async () => {
          if (this.ended || this.detached) return;
          if (frames.length > 1 && idx > 0 && this.rawSocket && this.rawSocket.bufferedAmount > 256 * 1024) {
            while (this.rawSocket.readyState === WebSocket.OPEN && this.rawSocket.bufferedAmount > 256 * 1024) {
              await new Promise((resolve) => setTimeout(resolve, 15));
            }
          }
          await channel.send(frame);
        })
        .catch(() => this.transportLost());
    }
  }

  attach(channel) {
    if (this.ended) { channel.close(); return; }
    this.channel = channel;
    const pending = this.pending;
    this.pending = [];
    for (const data of pending) this.sendRelay(data);
  }

  close(code = 1000, reason = '') {
    this.emit('close');
    if (this.channel) this.channel.close(code, reason);
    else this.transport?.close(code, reason);
  }
}

// Local and relayed transports use the same pinned host key and encrypted
// handshake. The existing plaintext loopback endpoint is never exposed to LAN.
export function acceptProtected(gateway, identity, transport, mode = 'off', socket) {
  const client = new RelayClientSocket(mode);
  client.transport = transport;
  client.rawSocket = socket;
  const channel = openDaemonSecureChannel(transport, {
    daemonKeyPair: identity.keyPair, minimumMode: 'protected', events: client.events(),
  });
  gateway.handleConnection(client);
  channel.then(opened => client.attach(opened)).catch(() => client.close(1011, 'Handshake failed'));
  return client;
}

// A sleeping laptop can keep an ESTABLISHED socket long after its path died.
export function watchRelay(socket, interval = 30_000) {
  let missed = 0;
  const tick = setInterval(() => {
    if (missed >= 2) {
      clearInterval(tick);
      socket.terminate();
    } else if (socket.readyState === WebSocket.OPEN) {
      missed++;
      socket.ping();
    }
  }, interval);
  tick.unref?.();
  socket.on('pong', () => { missed = 0; });
  socket.once('close', () => clearInterval(tick));
}

/** Maintains an outbound host connection and one secure data channel per phone. */
export class RelayHost {
  constructor({ gateway, identity, endpoint = DEFAULT_RELAY_ENDPOINT, direct = process.env.SINGULA_P2P }) {
    this.directMode = direct === 'off' || direct === 'lan' ? direct : 'auto';
    this.gateway = gateway;
    this.identity = identity;
    this.endpoint = endpoint;
    this.closed = false;
    this.control = null;
    this.records = new Map();
    this.retry = null;
    this.attempt = 0;
  }

  start() {
    if (this.closed || this.control) return;
    const control = new WebSocket(relayUrl(this.endpoint, this.identity, 'server'), { handshakeTimeout: 15_000 });
    watchRelay(control);
    this.control = control;
    control.on('open', () => { this.attempt = 0; });
    control.on('message', (data) => {
      let message;
      try { message = JSON.parse(data.toString()); } catch { return; }
      if (message.type === 'connected' && typeof message.connectionId === 'string') {
        this.openData(message.connectionId);
      } else if (message.type === 'sync' && Array.isArray(message.connectionIds)) {
        for (const id of message.connectionIds) {
          if (typeof id === 'string') this.openData(id);
        }
      }
    });
    control.on('error', () => {});
    control.on('close', () => {
      if (this.control !== control) return;
      this.control = null;
      // Existing data sockets have their own keepalive. Losing the control
      // socket only affects discovery of new connections.
      this.scheduleRetry();
    });
  }

  scheduleRetry() {
    if (this.closed || this.retry) return;
    this.attempt += 1;
    const base = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempt - 1, 5));
    this.retry = setTimeout(() => {
      this.retry = null;
      this.start();
    }, Math.floor(base * (0.5 + Math.random() / 2)));
    this.retry.unref();
  }

  openData(connectionId) {
    if (this.closed || this.records.has(connectionId)) return;
    const socket = new WebSocket(relayUrl(this.endpoint, this.identity, 'server', connectionId), { handshakeTimeout: 15_000 });
    watchRelay(socket);
    const record = { socket, client: null };
    this.records.set(connectionId, record);
    socket.on('error', () => {});
    socket.on('close', () => {
      record.client?.transportLost();
      if (!record.client && this.records.get(connectionId) === record) this.records.delete(connectionId);
    });
    socket.on('open', () => {
      const transport = transportFor(socket);
      const client = acceptProtected(this.gateway, this.identity, transport, this.directMode, socket);
      record.client = client;
      client.on('close', () => {
        if (this.records.get(connectionId) === record) this.records.delete(connectionId);
        if (socket.readyState === WebSocket.OPEN) socket.close();
      });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.control?.close();
    this.control = null;
    for (const record of this.records.values()) {
      record.client?.close();
      record.socket.close();
    }
    this.records.clear();
  }
}
