import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { ModelApi } from '../src/model-api.js';
import { ModelBlocks } from '../src/model-blocks.js';
import { planModelBody } from '../src/model-delta.js';

const key = 'sk-local-' + 'a'.repeat(48);
const encode = text => planModelBody(text, new TextEncoder().encode(text));
const make = (messages, extra = {}) => JSON.stringify({
  model: 'demo', tools: [{ type: 'function', function: { name: 'inspect' } }],
  messages, stream: true, ...extra,
});
const history = Array.from({ length: 200 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user', content: String(i) + '🍊 内容 "quoted" \\换行\n'.repeat(35),
}));
const append = { role: 'user', content: '下一条消息' };

function fixture() {
  const calls = [];
  const events = [];
  const api = new ModelApi(r => events.push(r), async (_, init) => {
    calls.push(init.body);
    return Response.json({ ok: true });
  });
  const known = new Set();
  const transmit = async (body, expectedKey = key) => {
    const plan = await encode(body);
    const requestId = randomUUID();
    const base = { type: 'model/request', operation: 'chat', requestId, key: expectedKey };
    const sent = [];
    const before = calls.length;
    let ids = [...plan.ids].filter(id => !known.has(id));
    for (;;) {
      const packet = { ...base, delta: plan.batch(ids) };
      const wire = JSON.stringify(packet);
      assert.ok(wire.length < 4 * 1024 * 1024);
      sent.push(Buffer.byteLength(wire));
      assert.ok(sent.length < 48);
      await api.handle(JSON.parse(wire));
      const last = events.at(-1);
      if (last.kind === 'missing') {
        assert.equal(calls.length, before);
        ids = last.ids;
        continue;
      }
      assert.equal(last.kind, 'end');
      await api.handle(packet);
      assert.equal(calls.length, before + 1);
      assert.ok(Buffer.from(calls.at(-1)).equals(Buffer.from(body)), 'serialized body must be identical');
      for (const id of plan.ids) known.add(id);
      return { full: Buffer.byteLength(JSON.stringify({ ...base, body })), sent: sent.reduce((a, b) => a + b), batches: sent.length };
    }
  };
  return { api, transmit, calls, events };
}

test('100 turns, edits, reordered history and tool changes preserve exact JSON', async t => {
  const { api, transmit } = fixture();
  t.after(() => api.close());
  const first = await transmit(make(history));
  const next = await transmit(make([...history, append]));
  t.diagnostic(JSON.stringify({ first, next }));
  assert.ok(next.sent < next.full / 10);
  assert.equal(next.batches, 1);
  await transmit(make([append, ...history.slice(32).reverse()], { tools: [], temperature: 0.4 }));
  await transmit(make(history.with(27, append), { stream: false }));
  const alternate = await transmit(make(history), 'sk-local-' + 'b'.repeat(48));
  assert.equal(alternate.batches, 2, 'cache entries must not cross API keys');
});

test('large inline media is batched on first use and reused across positions', async t => {
  const { api, transmit } = fixture();
  t.after(() => api.close());
  const image = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + randomBytes(4 * 1024 * 1024).toString('base64') } };
  const photo = { role: 'user', content: [{ type: 'text', text: '截图' }, image] };
  const first = await transmit(make([photo]));
  const next = await transmit(make([append, photo, append]));
  t.diagnostic(JSON.stringify({ first, next }));
  assert.ok(first.batches >= 4);
  assert.equal(next.batches, 1);
  assert.ok(next.sent < next.full / 100);
  await transmit(make([photo, photo, append]));
});

test('missing references are repairable, not forwarded; corrupted or oversized bodies fail closed', async t => {
  const { api, calls, events } = fixture();
  t.after(() => api.close());
  const body = make([{ role: 'user', content: '😺'.repeat(80_000) + '"\\' }]);
  const plan = await encode(body);
  const base = { type: 'model/request', operation: 'chat', key, requestId: randomUUID() };
  const refs = plan.batch([]);
  await api.handle({ ...base, delta: refs });
  assert.equal(events.at(-1).kind, 'missing');
  const delta = plan.batch(events.at(-1).ids);
  await api.handle({ ...base, delta: { ...delta, checksum: '0'.repeat(64) } });
  assert.equal(events.at(-1).code, 'invalid');
  await api.handle({ ...base, delta: { ...delta, chunks: ['x'] } });
  assert.equal(events.at(-1).code, 'invalid');
  await api.handle({ ...base, delta, body });
  assert.equal(events.at(-1).code, 'invalid');
  assert.equal(calls.length, 0);
  await api.handle({ ...base, delta });
  assert.equal(calls.length, 1);
  assert.ok(calls[0] === body);
  const cache = new ModelBlocks();
  assert.ok(cache.assemble(key, delta).body === body);
  const id = delta.hashes.find((_, i) => delta.chunks[i]?.length > 90000);
  assert.ok(id);
  assert.equal(cache.assemble(key, { ...refs, hashes: Array(300).fill(id) }), null);
  cache.clear();
  assert.ok(cache.assemble(key, refs).missing.length);
  cache.clear();
});

test('small requests bypass chunking, cancelled plans stop before sending', async () => {
  assert.equal(await encode(make([append])), null);
  const body = make(history);
  await assert.rejects(planModelBody(body, Buffer.from(body), AbortSignal.abort()), { name: 'AbortError' });
});
