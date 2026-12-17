import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ModelApi } from '../src/model-api.js';
import { startTestGateway, TEST_TOKEN } from './helpers.js';

const key = 'sk-local-' + 'a'.repeat(48);
const command = () => ({ type: 'model/request', requestId: randomUUID(), operation: 'models', key });

test('image generations are scoped, pinned and bounded and never replayed', async () => {
  const received = [];
  const replies = [];
  const output = JSON.stringify({ data: [{ b64_json: 'A'.repeat(900000) }] });
  const api = new ModelApi(reply => replies.push(reply), async (url, init) => {
    received.push([url, JSON.parse(init.body)]);
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'Bearer ' + key);
    return new Response(output);
  });
  for (const bad of ['', '[]', '{}', '{"model":"../../bad","prompt":"x"}', '{"model":"codex/test","prompt":""}']) {
    await api.handle({ ...command(), operation: 'image', body: bad });
    assert.equal(replies.at(-1).code, 'invalid');
  }
  assert.equal(received.length, 0);
  const payload = { model: 'codex/gpt-image-2', prompt: '测试' };
  const msg = { ...command(), operation: 'image', body: JSON.stringify({
    ...payload, n: 100, url: 'https://example.invalid', stream: true,
  }) };
  replies.length = 0;
  await api.handle(msg);
  await api.handle(msg);
  assert.deepEqual(received, [['http://127.0.0.1:8317/v1/images/generations',
    { ...payload, n: 1, response_format: 'b64_json' }]]);
  assert.equal(replies.at(-1).kind, 'end');
  assert.ok(replies.every(r => r.requestId === msg.requestId && (!r.text || r.text.length <= 49152)));
  assert.equal(replies.map(r => r.text).join(''), output);
  const nano = { model: 'antigravity/gemini-nano-banana-3', prompt: 'boat' };
  await api.handle({ ...command(), operation: 'image', body: JSON.stringify(nano) });
  assert.deepEqual(received[1], ['http://127.0.0.1:8317/v1/chat/completions', {
    model: nano.model, stream: false, messages: [{ role: 'user', content: 'Generate an image. boat' }],
  }]);
  api.close();
});

test('model API requires pairing, scopes replies and cannot select another destination', async (t) => {
  const gw = await startTestGateway(t);
  const invalid = await gw.connect();
  invalid.send(command());
  assert.equal((await invalid.next('error')).code, 'unauthorized');
  const client = await gw.connect();
  const observer = await gw.connect();
  for (const socket of [client, observer]) {
    socket.send({ type: 'hello', token: TEST_TOKEN });
    await socket.next('welcome');
  }
  const msg = { ...command(), operation: 'https://example.invalid', key: 'wrong' };
  client.send(msg);
  const reply = await client.next('model/reply');
  assert.equal(reply.code, 'invalid');
  assert.equal(reply.requestId, msg.requestId);
  await assert.rejects(observer.next('model/reply', () => true, 120), /Timed out/);
});

test('model bridge preserves request bytes, split UTF-8, SSE, and errors without forwarding secrets', async () => {
  const replies = [];
  const body = JSON.stringify({ model: 'demo', messages: [{ role: 'user', content: '你好' }], stream: true });
  const text = 'data: 你好\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(text);
  const api = new ModelApi(reply => replies.push(reply), async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer ' + key);
    assert.equal(url, 'http://127.0.0.1:8317/v1/chat/completions');
    assert.equal(init.body, body);
    return new Response(new ReadableStream({
      start(c) { c.enqueue(bytes.slice(0, 7)); c.enqueue(bytes.slice(7)); c.close(); },
    }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  });
  await api.handle({ ...command(), operation: 'chat', body, url: 'https://example.invalid' });
  assert.equal(replies[0].sse, true);
  assert.equal(replies.map(r => r.text).join(''), text);
  assert.equal(replies.at(-1).kind, 'end');
  assert.ok(!JSON.stringify(replies).includes(key));
  const bad = new ModelApi(r => replies.push(r), async () => new Response('denied', { status: 401 }));
  await bad.handle(command());
  assert.equal(replies.at(-3).status, 401);
});

test('cancel and socket close abort only live requests', async () => {
  const signals = [];
  const replies = [];
  const api = new ModelApi(r => replies.push(r), (_, { signal }) => new Promise((_, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const a = command();
  const running = [api.handle(a), api.handle(command())];
  await api.handle({ type: 'model/cancel', requestId: a.requestId });
  assert.deepEqual(signals.map(s => s.aborted), [true, false]);
  api.close();
  await Promise.all(running);
  assert.ok(signals.every(s => s.aborted));
  assert.deepEqual(replies, []);
});
