import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { ModelApi } from '../src/model-api.js';
import { ModelStreams } from '../src/model-streams.js';

function setup(t, options) {
  const streams = new ModelStreams(options);
  t.after(() => streams.close());
  const issued = [];
  const call = { type: 'model/request', operation: 'chat', requestId: randomUUID(),
    key: 'sk-local-' + '1'.repeat(48), body: '{}', resumeToken: randomUUID() };
  const control = (type, after = 0) => ({ type: 'model/' + type, requestId: call.requestId,
    resumeToken: call.resumeToken, after });
  function connect() {
    const log = [];
    const api = new ModelApi(reply => log.push(reply), (_, {signal}) => {
      return new Response(new ReadableStream({ start(c) {
        issued.push({ signal, write: text => c.enqueue(new TextEncoder().encode(text)), finish: () => c.close() });
        signal.addEventListener('abort', () => c.error(signal.reason));
      } }));
    }, streams);
    return { log, api };
  }
  return { connect, issued, call, control };
}

test('resume before headers, transfer ownership, drop stale ACKs, stop and release without resubmission', async t => {
  const { connect, issued, call, control } = setup(t);
  const first = connect(), second = connect(), other = connect();
  const done = first.api.handle(call);
  first.api.close();
  await other.api.handle({ ...control('resume'), resumeToken: randomUUID() });
  assert.deepEqual(other.log.map(m => m.code), ['expired']);
  await other.api.handle({ ...control('cancel'), resumeToken: randomUUID() });
  assert.equal(issued[0].signal.aborted, false);
  issued[0].write('hello');
  await wait(10);
  await second.api.handle(control('resume'));
  assert.deepEqual(second.log.map(m => m.kind), ['resumed','head','data']);
  assert.ok(!JSON.stringify(second.log).includes(call.resumeToken));
  assert.equal(first.log.length, 0);
  await other.api.handle(control('resume', 1));
  await second.api.handle(control('ack', 2));
  second.api.close();
  issued[0].write('world');
  await wait(10);
  assert.deepEqual(other.log.slice(-2).map(m => m.text), ['hello','world']);
  await other.api.handle(control('cancel'));
  assert.ok(issued[0].signal.aborted);
  await done;
  assert.equal(issued.length, 1);
});

test('response finished offline, resend only unconfirmed frames with a bounded window', async t => {
  const { connect, issued, call, control } = setup(t);
  const a = connect(), b = connect();
  const done = a.api.handle(call);
  for (let i = 0; i < 40; i++) issued[0].write('数据' + i);
  await wait(10);
  assert.equal(a.log.length, 16);
  a.api.close();
  issued[0].finish();
  await done;
  await b.api.handle(control('resume', 14));
  assert.equal(b.log[1].seq, 15);
  await b.api.handle(control('ack', 30));
  assert.deepEqual(b.log.slice(1).map(m => m.seq), Array.from({length:28}, (_,i) => i + 15));
  assert.equal(b.log.at(-1).kind, 'end');
  await b.api.handle(control('ack', 42));
  await b.api.handle(control('resume', 42));
  assert.equal(b.log.at(-1).code, 'expired');
  assert.equal(issued.length, 1);
});

test('offline expiry and capacity abort orphan requests', async t => {
  for (const options of [{retention:15}, {capacity:300}]) {
    const { connect, issued, call, control } = setup(t, options);
    const a = connect(), b = connect();
    const done = a.api.handle(call);
    if (options.retention) a.api.close();
    else issued[0].write('oversized');
    await wait(45);
    assert.ok(issued[0].signal.aborted);
    await done;
    if (options.capacity) assert.equal(a.log.at(-1).code, 'buffer_full');
    await b.api.handle(control('resume'));
    assert.equal(b.log.at(-1).code, 'expired');
  }
});
