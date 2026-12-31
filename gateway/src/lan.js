import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { acceptProtected } from './relay.js';

const port = 47877;
const maxFrame = 512 * 1024;
const privateIP = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const ipNumber = ip => ip.split('.').reduce((n, part) => (n << 8) | Number(part), 0);
const mac = (token, text) => createHmac('sha256', token).update(text).digest('hex');

function localAddress(remote) {
  if (!privateIP(remote)) return;
  const interfaces = Object.values(os.networkInterfaces()).flat();
  return interfaces.find(i => i && !i.internal && i.family === 'IPv4' && privateIP(i.address) &&
    ((ipNumber(i.address) ^ ipNumber(remote)) & ipNumber(i.netmask)) === 0)?.address;
}

// Four-byte signed length: positive UTF-8, negative binary, zero keepalive.
// The bytes are protected by the same secure channel as the public relay.
export function serveLanSocket(socket, gateway, identity) {
  socket.setNoDelay(true);
  socket.setTimeout(8_000, () => socket.destroy());
  const transport = {
    send(data) {
      const bytes = Buffer.from(data);
      if (socket.destroyed || bytes.length > maxFrame || socket.writableLength > 8 * 1024 * 1024) {
        socket.destroy();
        return;
      }
      const header = Buffer.alloc(4);
      header.writeInt32BE(typeof data === 'string' ? bytes.length : -bytes.length);
      socket.write(Buffer.concat([header, bytes]));
    },
    close() { socket.destroy(); },
  };
  const client = acceptProtected(gateway, identity, transport, 'off', {
    get readyState() { return socket.destroyed ? 3 : 1; },
    get bufferedAmount() { return socket.writableLength; },
  });
  let lastRead = Date.now();
  const pulse = setInterval(() => {
    if (Date.now() - lastRead > 65_000) socket.destroy();
    else socket.write(Buffer.alloc(4));
  }, 20_000);
  pulse.unref();
  client.on('close', () => socket.destroy());
  socket.once('close', () => {
    clearInterval(pulse);
    transport.onclose?.(1006, '');
    client.transportLost();
  });
  socket.on('error', () => socket.destroy());
  let frame = Buffer.alloc(4);
  let at = 0;
  let length = 0;
  socket.on('data', bytes => {
    lastRead = Date.now();
    for (let offset = 0; offset < bytes.length && !socket.destroyed;) {
      const count = bytes.copy(frame, at, offset, offset + frame.length - at);
      at += count;
      offset += count;
      if (at < frame.length) continue;
      at = 0;
      if (!length) {
        length = frame.readInt32BE();
        if (Math.abs(length) > maxFrame) return socket.destroy();
        if (length) frame = Buffer.alloc(Math.abs(length));
      } else {
        const data = length < 0 ? Uint8Array.from(frame).buffer : frame.toString('utf8');
        transport.onmessage?.({ data, isBinary: length < 0 });
        if (client.readyState === 1) socket.setTimeout(0);
        length = 0;
        frame = Buffer.alloc(4);
      }
    }
  });
}

// Reply only to a paired phone on the same private IPv4 subnet. No static
// server ID, token or model credential is advertised. Only a valid discovery
// opens a temporary listener, restricted to the requesting address.
export function startLan({ gateway, identity, token, discoveryPort = port, addressFor = localAddress }) {
  const udp = dgram.createSocket('udp4');
  const listeners = new Set();
  const sessions = new Set();
  const seen = new Set();
  let closed = false;
  udp.on('error', () => {
    console.warn('Singula LAN discovery unavailable. Keeping existing transports.');
    try { udp.close(); } catch { /* Bind already failed. */ }
  });
  udp.on('message', (bytes, sender) => {
    if (closed || bytes.length !== 102 || listeners.size >= 8 || sessions.size >= 16) return;
    const match = /^SGL1 ([a-f0-9]{32}) ([a-f0-9]{64})$/.exec(bytes.toString('utf8'));
    if (!match || seen.has(match[1])) return;
    const nonce = match[1];
    const expected = mac(token, 'SGL1 ' + nonce);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(match[2]))) return;
    const address = addressFor(sender.address);
    if (!address) return;
    if (seen.size >= 1024) seen.delete(seen.values().next().value);
    seen.add(nonce);
    const server = net.createServer(socket => {
      if (closed || socket.remoteAddress !== sender.address || !listeners.has(server)) {
        socket.destroy();
        return;
      }
      stop();
      sessions.add(socket);
      socket.once('close', () => sessions.delete(socket));
      serveLanSocket(socket, gateway, identity);
    });
    listeners.add(server);
    const timer = setTimeout(stop, 3000);
    function stop() {
      clearTimeout(timer);
      if (listeners.delete(server)) server.close();
    }
    server.on('error', stop);
    server.listen(0, address, () => {
      if (closed || !listeners.has(server)) { server.close(); return; }
      const reply = `SGL1-OK ${nonce} ${address} ${server.address().port}`;
      udp.send(reply + ' ' + mac(token, reply), sender.port, sender.address, () => {});
    });
  });
  udp.bind(discoveryPort);
  return {
    udp,
    close() {
      closed = true;
      try { udp.close(); } catch { /* Not bound. */ }
      for (const socket of sessions) socket.destroy();
      for (const server of listeners) server.close();
      listeners.clear();
    },
  };
}
