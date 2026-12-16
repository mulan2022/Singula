import assert from 'node:assert/strict';
import test from 'node:test';
import { DirectLink } from '../src/direct-link.js';
import { createHostLink } from '../src/direct-host.js';

// An explicit scheduler lets the control and data paths race in either order.
function pair(t) {
  const left = { incoming: [], relay: [], direct: [], states: [] };
  const right = { incoming: [], relay: [], direct: [], states: [] };
  for (const side of [left, right]) {
    side.link = new DirectLink({
      mode: 'lan', initiator: side === left,
      changed: state => side.states.push(state),
      deliver: message => side.incoming.push(message),
      relay: message => side.relay.push(message),
      create(callbacks) {
        side.callbacks = callbacks;
        return { signal() {}, send: message => side.direct.push(message), close() {} };
      },
    });
    t.after(() => side.link.close());
  }
  const flush = () => {
    while (left.relay.length || right.relay.length) {
      if (left.relay.length) assert(right.link.receive(left.relay.shift()));
      if (right.relay.length) assert(left.link.receive(right.relay.shift()));
    }
  };
  const connect = () => {
    left.link.start();
    flush();
    left.callbacks.open();
    right.callbacks.open();
    flush();
    assert.equal(left.states.at(-1), 'lan');
    assert.equal(right.states.at(-1), 'lan');
  };
  return { left, right, flush, connect };
}

test('direct handoff drains the relay first and ignores stale channels', t => {
  const { left, right, flush } = pair(t);
  left.link.start();
  assert.equal(left.link.send('normal relay'), false);
  flush();
  left.callbacks.open();
  assert(left.link.send('wait for the switch'));
  assert.equal(left.direct.length, 0);
  right.callbacks.open();
  flush();
  const stale = right.callbacks;
  right.callbacks.packet(left.direct.shift());
  left.callbacks.packet(right.direct.shift());
  left.callbacks.fail();
  flush();
  stale.packet('2:late');
  assert.deepEqual(right.incoming, ['wait for the switch']);
  assert.equal(left.link.send('normal relay again'), false);
});

test('lost acknowledgement and simultaneous fallback deliver one prompt and one complete response', t => {
  const { left, right, flush, connect } = pair(t);
  connect();
  const prompt = JSON.stringify({ type: 'session/prompt', text: 'only once' });
  left.link.send(prompt);
  right.callbacks.packet(left.direct.shift());
  right.direct.shift(); // lose the ACK for a prompt already processed
  right.link.send('first');
  right.link.send('last');
  left.callbacks.packet(right.direct.shift()); // lose the final data packet
  right.callbacks.fail();
  left.callbacks.fail();
  flush();
  assert.deepEqual(right.incoming, [prompt]);
  assert.deepEqual(left.incoming, ['first', 'last']);
  assert.equal(right.states.at(-1), 'relay');
  left.direct.length = right.direct.length = 0;
  connect();
  left.link.send('followup');
  right.callbacks.packet(left.direct.shift());
  assert.deepEqual(right.incoming, [prompt, 'followup']);
});

test('a silent direct connection falls back within the ACK deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { left, right, flush, connect } = pair(t);
  connect();
  left.link.send('missing packet');
  t.mock.timers.tick(8001);
  flush();
  assert.deepEqual(right.incoming, ['missing packet']);
  assert.equal(right.states.at(-1), 'relay');
  assert.equal(left.states.at(-1), 'relay');
});

test('an unavailable native adapter cannot disable relay delivery', t => {
  const states = [];
  const link = new DirectLink({ initiator: true, mode: 'lan', relay() {}, deliver() {},
    changed: state => states.push(state), create() { throw new Error('unavailable'); } });
  t.after(() => link.close());
  link.start();
  assert.equal(states.at(-1), 'relay');
  assert.equal(link.send('hello'), false);
});

test('LAN-only host rejects requests for external ICE', t => {
  const messages = [];
  const link = createHostLink(text => messages.push(JSON.parse(text)), () => {}, 'lan');
  t.after(() => link.close());
  const id = crypto.randomUUID();
  link.receive(JSON.stringify({ type: 'direct/v1', id, kind: 'start', value: true }));
  assert.deepEqual(messages, [{ type: 'direct/v1', id, kind: 'stop' }]);
});
