import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { attachLan, forwardPhone } from '../src/lan-bridge.js';

async function local(t) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/gateway' });
  await once(server, 'listening');
  t.after(() => { for (const client of server.clients) client.terminate(); server.close(); });
  return server;
}

test('upgrade bridge keeps each message intact and closes with the phone', { timeout: 5000 }, async t => {
  const server = await local(t);
  const sent = [];
  server.on('connection', client => client.on('message', data => {
    sent.push(data.toString());
    client.send(sent.length === 1 ? '{"type":"welcome","version":1}' : 'ok');
  }));
  const phone = new EventEmitter();
  phone.send = value => phone.emit('response', value);
  phone.close = () => phone.emit('close');
  const states = [];
  forwardPhone(phone, server.address().port, s => states.push(s));
  const replies = [];
  const done = new Promise(resolve => phone.on('response', s => {
    replies.push(s);
    if (replies.length === 2) resolve();
  }));
  phone.emit('message', 'hello');
  phone.emit('message', '第二条');
  await done;
  assert.deepEqual(sent, ['hello', '第二条']);
  assert.deepEqual(replies, ['{"type":"welcome","version":1}', 'ok']);
  const closed = once([...server.clients][0], 'close');
  phone.close();
  await closed;
  assert.deepEqual(states, ['paired', 'closed']);
});

test('upgrade bridge releases discovery when the original Gateway goes away', { timeout: 5000 }, async t => {
  const server = await local(t);
  const bridge = await attachLan({ port: server.address().port, token: 'test', discoveryPort: 0 });
  t.after(bridge.close);
  const closed = once(bridge.udp, 'close');
  for (const client of server.clients) client.terminate();
  await closed;
});
