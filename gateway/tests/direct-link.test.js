import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedRoute, lanCandidate } from '../src/ice-route.js';
import { DirectLink } from '../src/direct-link.js';
import { createHostLink } from '../src/direct-host.js';

// An explicit scheduler lets the control and data paths race in either order.
function pair(t, mode = 'lan') {
  const left = { incoming: [], relay: [], direct: [], states: [] };
  const right = { incoming: [], relay: [], direct: [], states: [] };
  for (const side of [left, right]) {
    side.link = new DirectLink({
      mode, initiator: side === left,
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
    left.callbacks.open('lan');
    right.callbacks.open('lan');
    flush();
    assert.equal(left.states.at(-1), 'lan');
    assert.equal(right.states.at(-1), 'lan');
  };
  return { left, right, flush, connect };
}

test('active direct connection survives signaling loss without replaying onto a new session', t => {
  const { left, right, connect } = pair(t);
  let lost = 0;
  assert.equal(left.link.detach(() => lost++), false);
  connect();
  for (const side of [left, right]) assert(side.link.detach(() => lost++));
  right.link.send('stream tail');
  left.callbacks.packet(right.direct.shift());
  right.callbacks.packet(left.direct.shift());
  assert.deepEqual(left.incoming, ['stream tail']);
  left.link.send('unconfirmed turn');
  left.callbacks.fail();
  assert.equal(lost, 1);
  assert.equal(left.relay.length, 0);
  assert.equal(left.link.send('stale'), false);
});

test('direct handoff drains the relay first and ignores stale channels', t => {
  const { left, right, flush } = pair(t);
  left.link.start();
  assert.equal(left.link.send('normal relay'), false);
  flush();
  left.callbacks.open('lan');
  assert(left.link.send('wait for the switch'));
  assert.equal(left.direct.length, 0);
  right.callbacks.open('lan');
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

test('a burst of small events does not force relay and unstable links back off', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { left, right, flush, connect } = pair(t);
  connect();
  for (let i = 0; i < 400; i++) assert.equal(left.link.send(String(i)), true);
  for (const packet of left.direct.splice(0)) right.callbacks.packet(packet);
  left.callbacks.packet(right.direct.at(-1));
  assert.equal(right.incoming.length, 400);
  assert.equal(left.states.at(-1), 'lan');
  left.callbacks.fail();
  flush();
  t.mock.timers.tick(30001);
  flush();
  left.callbacks.open('lan');
  right.callbacks.open('lan');
  flush();
  assert.equal(left.states.at(-1), 'lan');
  left.callbacks.fail();
  flush();
  t.mock.timers.tick(30001);
  assert.equal(left.states.at(-1), 'relay');
  t.mock.timers.tick(30001);
  assert.equal(left.states.at(-1), 'trying-lan');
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

test('fixed LAN never replays outstanding traffic through relay or starts WAN', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { left, right, connect, flush } = pair(t, 'fixed');
  connect();
  left.link.send('private prompt');
  right.link.send('private output');
  left.callbacks.fail();
  assert.deepEqual(left.relay.map(frame => JSON.parse(frame).kind), ['stop']);
  right.link.receive(left.relay.shift());
  assert.deepEqual(right.relay.map(frame => JSON.parse(frame).kind), ['stop']);
  flush();
  assert.equal(left.states.at(-1), 'waiting-lan');
  assert.equal(right.states.at(-1), 'waiting-lan');
  t.mock.timers.tick(1501);
  flush();
  assert.equal(left.states.at(-1), 'trying-lan');
  assert.equal(left.callbacks.wan, false);
  left.callbacks.fail();
  flush();
  t.mock.timers.tick(3100);
  flush();
  assert.equal(left.callbacks.wan, false);
  assert.deepEqual(right.incoming, []);
  assert.deepEqual(left.incoming, []);
});

test('LAN-only host rejects requests for external ICE', t => {
  const messages = [];
  const link = createHostLink(text => messages.push(JSON.parse(text)), () => {}, 'lan');
  t.after(() => link.close());
  const id = crypto.randomUUID();
  link.receive(JSON.stringify({ type: 'direct/v1', id, kind: 'start', value: true }));
  assert.deepEqual(messages, [{ type: 'direct/v1', id, kind: 'stop' }]);
});

test('manual relay selection drains both directions once and permits returning to auto', t => {
  const { left, right, flush, connect } = pair(t);
  connect();
  left.link.send('submitted');
  right.callbacks.packet(left.direct.shift());
  right.direct.shift();
  right.link.send('reply');
  left.link.useRelay();
  flush();
  assert.deepEqual(right.incoming, ['submitted']);
  assert.deepEqual(left.incoming, ['reply']);
  assert.equal(left.link.send('use the existing relay'), false);
  assert.equal(left.link.retry, undefined);
  connect();
});

test('only the actual selected pair decides the route, including masked WebView addresses', async () => {
  const stats = new Map([
    ['transport', { type: 'transport', selectedCandidatePairId: 'live' }],
    ['stale', { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'old', remoteCandidateId: 'old' }],
    ['old', { candidateType: 'host', ip: '10.0.0.1' }],
    ['live', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'a', remoteCandidateId: 'b' }],
  ]);
  const pc = { getStats: async () => stats };
  stats.set('a', { candidateType: 'prflx' });
  for (const [ip, expected] of [['240e:1::1', 'ipv6'], ['192.168.1.20', 'lan'], ['172.16.0.1', 'lan'],
    ['100.99.0.1', 'p2p'], ['fd7a:115c:a1e0::1', 'p2p'], ['172.32.1.1', 'p2p'], ['foo.local', 'direct']]) {
    stats.set('b', { ip, candidateType: 'host' });
    assert.equal(await selectedRoute(pc), expected, ip);
  }
  stats.set('a', { ip: '10.0.0.2', candidateType: 'host' });
  stats.set('b', { candidateType: 'prflx' });
  assert.equal(await selectedRoute(pc, false), 'lan');
  stats.set('b', { candidateType: 'srflx', address: '8.8.8.8' });
  assert.equal(await selectedRoute(pc), 'p2p');
  stats.set('b', { candidateType: 'relay', address: '240e:1::2' });
  assert.equal(await selectedRoute(pc), 'turn');
  assert.equal(await selectedRoute({}), 'direct');
  assert.equal(lanCandidate('candidate:x 1 udp 123 240e::1 456 typ host'), false);
  assert.equal(lanCandidate('candidate:x 1 udp 123 192.168.1.1 456 typ host'), true);
});

test('auto reports IPv6 on first try and follows a change, ignoring stale callbacks', t => {
  const { left, right, flush } = pair(t, 'auto');
  left.link.start();
  flush();
  left.callbacks.open('ipv6');
  right.callbacks.open('ipv6');
  flush();
  assert.equal(left.states.at(-1), 'ipv6');
  left.callbacks.route('direct');
  assert.equal(left.states.at(-1), 'direct');
  left.callbacks.fail();
  left.callbacks.route('lan');
  assert.equal(left.states.at(-1), 'relay');
});

test('fixed mode waits for both checks and rejects public, unknown and changed routes', t => {
  for (const kind of ['ipv6', 'direct', 'p2p', 'turn']) {
    const { left, right, flush } = pair(t, 'fixed');
    left.link.start();
    flush();
    left.callbacks.open('lan');
    flush();
    assert.notEqual(left.states.at(-1), 'lan');
    right.callbacks.open(kind);
    flush();
    assert.equal(left.states.at(-1), 'waiting-lan');
  }
  const { left, connect } = pair(t, 'fixed');
  connect();
  left.callbacks.route('ipv6');
  assert.equal(left.states.at(-1), 'waiting-lan');
  assert.equal(left.link.send('must not send'), false);
});
