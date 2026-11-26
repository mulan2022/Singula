import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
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
  constructor() {
    this.readyState = 0;
    this.handlers = { message: new Set(), close: new Set(), error: new Set() };
    this.channel = null;
    this.transport = null;
    this.pending = [];
  }

  on(event, handler) {
    this.handlers[event]?.add(handler);
  }

  emit(event, ...args) {
    for (const handler of this.handlers[event] ?? []) handler(...args);
  }

  events() {
    return {
      onopen: () => { this.readyState = 1; },
      onmessage: (data) => this.emit('message', data),
      onclose: () => {
        this.readyState = 3;
        this.emit('close');
      },
      onerror: (error) => this.emit('error', error),
    };
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('Relay channel is not open.');
    if (!this.channel) {
      this.pending.push(data);
      return;
    }
    void this.channel.send(data).catch((error) => this.emit('error', error));
  }

  attach(channel) {
    this.channel = channel;
    const pending = this.pending;
    this.pending = [];
    for (const data of pending) this.send(data);
  }

  close(code = 1000, reason = '') {
    this.readyState = 3;
    if (this.channel) this.channel.close(code, reason);
    else this.transport?.close(code, reason);
  }
}

/** Maintains an outbound host connection and one secure data channel per phone. */
export class RelayHost {
  constructor({ gateway, identity, endpoint = DEFAULT_RELAY_ENDPOINT }) {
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
    const control = new WebSocket(relayUrl(this.endpoint, this.identity, 'server'));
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
      for (const record of this.records.values()) record.socket.close();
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
    const socket = new WebSocket(relayUrl(this.endpoint, this.identity, 'server', connectionId));
    const record = { socket, client: null };
    this.records.set(connectionId, record);
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.records.get(connectionId) === record) this.records.delete(connectionId);
    });
    socket.on('open', () => {
      const transport = transportFor(socket);
      const client = new RelayClientSocket();
      client.transport = transport;
      record.client = client;
      const channel = openDaemonSecureChannel(transport, {
        daemonKeyPair: this.identity.keyPair,
        minimumMode: 'protected',
        events: client.events(),
      });
      this.gateway.handleConnection(client);
      channel.then((opened) => { client.attach(opened); }).catch(() => client.close(1011, 'Handshake failed'));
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
