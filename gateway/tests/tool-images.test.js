import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolImages } from '../src/tool-images.js';
import { startTestGateway } from './helpers.js';
import { randomUUID } from 'node:crypto';

const image = data => ({ kind: 'tool_call_ended', content: [
  { type: 'text', text: 'done' }, { type: 'image', mediaType: 'image/png', data },
] });

test('image handles are limited to one session, bounded, and removed on disposal', () => {
  const images = new ToolImages(4);
  const source = image('YWJj');
  const entry = images.defer('a', source);
  const { imageId } = entry.content[1];
  assert.equal(entry.content[0].text, 'done');
  assert.equal(entry.content[1].data, undefined);
  assert.equal(source.content[1].data, 'YWJj');
  assert.throws(() => images.read('b', imageId, 0, 3));
  assert.throws(() => images.read('a', imageId, -1, 3));
  assert.equal(images.read('a', imageId, 1, 2).base64, 'YmM=');
  const next = images.defer('a', source).content[1];
  assert.throws(() => images.read('a', imageId, 0, 3));
  images.release('a');
  assert.throws(() => images.read('a', next.imageId, 0, 3));
});

test('a tool output larger than the 4 MiB direct queue is delivered only on demand', async t => {
  const data = Buffer.alloc(5 * 1024 * 1024, 33).toString('base64');
  const server = await startTestGateway(t, async ({ tool, say }) => {
    await tool('view_image', '{}', () => [{ type: 'image', mimeType: 'image/png', data }]);
    say('ready');
  });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'gateway/config', protocol: 2, lazyImages: 1 });
  assert.equal((await client.next('gateway/config/result')).lazyImages, 1);
  client.send({ type: 'session/create', agent: 'codex', cwd: process.cwd() });
  const { sessionId } = await client.next('session/created');
  client.send({ type: 'session/prompt', sessionId, text: 'test' });
  const { event } = await client.next('session/event', m => m.event.kind === 'tool_call_ended');
  assert.ok(JSON.stringify(event).length < 2048);
  const { imageId, size } = event.content.find(p => p.type === 'image_ref');
  assert.equal(size, 5 * 1024 * 1024);
  await client.next('session/event', m => m.event.kind === 'turn_ended');
  const parts = [];
  for (let offset = 0; offset < size;) {
    client.send({ type: 'workspace/download', sessionId, requestId: randomUUID(), imageId, offset });
    const block = await client.next('workspace/download/result');
    assert.equal(block.offset, offset);
    const bytes = Buffer.from(block.base64, 'base64');
    assert.ok(bytes.length > 0 && bytes.length <= 192 * 1024);
    offset += bytes.length;
    parts.push(bytes);
  }
  assert.ok(Buffer.concat(parts).toString('base64') === data);
});
