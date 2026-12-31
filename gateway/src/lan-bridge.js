// Temporary upgrade path for a running, pre-LAN Gateway. Leave its sessions
// and relay alone. Exit with that process so the next launch owns discovery.
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startLan } from './lan.js';
import { loadRelayIdentity } from './relay.js';

const limit = 24 * 1024 * 1024;
const loopback = port => new WebSocket('ws://127.0.0.1:' + port + '/gateway', {
  handshakeTimeout: 3000, maxPayload: limit, perMessageDeflate: false,
});

export function forwardPhone(phone, port, event = () => {}) {
  // Forward the original hello and every subsequent message exactly once.
  // Only the existing Gateway decides whether the pairing is valid.
  let upstream;
  let ended = false;
  let first = true;
  let waiting = [];
  let bytes = 0;
  const close = () => {
    if (ended) return;
    ended = true;
    waiting = [];
    upstream?.terminate();
    phone.close();
    event('closed');
  };
  phone.on('close', close);
  phone.on('error', close);
  phone.on('message', data => {
    if (ended) return;
    if (typeof data !== 'string' || (bytes += Buffer.byteLength(data)) > limit) return close();
    waiting.push(data);
    if (!upstream) {
      upstream = loopback(port);
      upstream.on('close', close);
      upstream.on('error', close);
      upstream.on('message', (frame, binary) => {
        if (ended || binary) return close();
        const value = frame.toString('utf8');
        if (first) {
          first = false;
          if (value.startsWith('{"type":"welcome",')) event('paired');
        }
        phone.send(value);
      });
      upstream.on('open', flush);
    }
    flush();
  });
  function flush() {
    if (ended || upstream.readyState !== WebSocket.OPEN) return;
    if (bytes + upstream.bufferedAmount > limit) return close();
    for (const data of waiting) upstream.send(data);
    waiting = [];
    bytes = 0;
  }
}

export async function attachLan({ port, identity, token, discoveryPort, addressFor, event }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) throw Error('Invalid local Gateway configuration');
  const monitor = loopback(port);
  await once(monitor, 'open');
  const gateway = { handleConnection: phone => forwardPhone(phone, port, event) };
  const lan = startLan({ gateway, identity, token, discoveryPort, addressFor });
  let stopped = false;
  const close = () => {
    if (stopped) return;
    stopped = true;
    monitor.terminate();
    lan.close();
  };
  monitor.on('close', close);
  monitor.on('error', close);
  lan.udp.on('close', close);
  try { await once(lan.udp, 'listening'); } catch (error) { close(); throw error; }
  return { close, udp: lan.udp };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(await readFile('.local/config.json', 'utf8'));
  if (config.host !== '127.0.0.1') throw Error('Expected a loopback Gateway');
  await readFile('.local/relay.json', 'utf8');
  const event = name => console.log(new Date().toISOString(), 'LAN', name);
  const bridge = await attachLan({ ...config, identity: await loadRelayIdentity(), event });
  event('ready');
  process.once('SIGINT', bridge.close);
  process.once('SIGTERM', bridge.close);
}
