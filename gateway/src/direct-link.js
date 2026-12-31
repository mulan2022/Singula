import { selectedRoute, lanCandidate } from './ice-route.js';

// Shared by the phone and Gateway. SDP, ICE and switch markers travel only
// inside the authenticated protected channel. WebRTC pins the fingerprints
// exchanged there and uses an ordered, reliable DTLS data channel.
const PREFIX = '{"type":"direct/v1",';
const MAX_BYTES = 28 * 1024 * 1024;

export class DirectLink {
  constructor({ relay, deliver, create, changed, mode, initiator }) {
    this.relay = relay;
    this.deliver = deliver;
    this.create = create;
    this.changed = changed;
    this.mode = mode;
    this.initiator = initiator;
    this.failures = 0;
    this.received = new Map();
  }

  start(wan = false) {
    if (this.closed || this.attempt || !this.initiator) return;
    clearTimeout(this.retry);
    const id = crypto.randomUUID();
    this.control(id, 'start', wan);
    this.begin(id, wan);
  }

  control(id, kind, value) {
    if (this.detached) return;
    this.relay(JSON.stringify({ type: 'direct/v1', id, kind, value }));
  }

  // Both switch markers must have passed before we can outlive signaling.
  // A new relay would be a different authenticated session. Never replay there.
  detach(onLost) {
    if (this.closed || this.attempt?.phase !== 'active') return false;
    this.detached ??= onLost;
    return true;
  }

  begin(id, wan) {
    const a = { id, wan, queue: new Map(), sent: 0, size: 0, phase: 'connecting' };
    this.attempt = a;
    this.received.set(id, 0);
    // The peer can still be replaying the last route when we fall back.
    if (this.received.size > 2) this.received.delete(this.received.keys().next().value);
    this.changed(wan ? 'trying-wan' : 'trying-lan');
    const valid = () => this.attempt === a && !this.closed;
    const fail = () => { if (valid()) this.fallback(); };
    a.deadline = setTimeout(fail, wan ? 12_000 : 5_000);
    try {
      a.peer = this.create({
        wan, lanOnly: this.mode === 'fixed',
        fail,
        signal: value => { if (valid()) this.control(id, 'signal', value); },
        route: route => {
          if (!valid()) return;
          if (this.mode === 'fixed' && route !== 'lan') return fail();
          a.route = route;
          if (a.phase === 'active') this.changed(route);
        },
        open: (route = 'direct') => {
          if (!valid() || a.phase !== 'connecting') return;
          if (this.mode === 'fixed' && route !== 'lan') return fail();
          a.route = route;
          // Everything sent before this marker is already in the same
          // ordered relay queue. Hold new sends until it reaches the peer.
          a.phase = 'switching';
          this.control(id, 'mark');
          if (a.pendingMark) this.control(id, 'go');
        },
        packet: data => {
          if (!valid()) return;
          if (data.startsWith('!')) {
            const ack = Number(data.slice(1));
            if (!Number.isSafeInteger(ack) || ack <= 0 || ack > a.sent) return fail();
            if (!a.queue.has(ack)) return;
            for (const [n, message] of a.queue) {
              if (n > ack) break;
              a.size -= message.length;
              a.queue.delete(n);
            }
            this.watch(a);
            return;
          }
          if (!this.accept(id, data)) return fail();
          if (valid()) a.peer.send('!' + this.received.get(id));
        },
      });
    } catch { fail(); }
  }

  watch(a) {
    clearTimeout(a.watchdog);
    if (a.queue.size) a.watchdog = setTimeout(() => {
      if (this.attempt === a) this.fallback();
    }, 8_000);
  }

  accept(id, packet) {
    const split = packet.indexOf(':');
    const n = Number(packet.slice(0, split));
    const last = this.received.get(id);
    if (last === undefined || split < 1 || !Number.isSafeInteger(n) || n < 1 || n > last + 1) return false;
    if (n === last + 1) {
      this.received.set(id, n);
      this.deliver(packet.slice(split + 1));
    }
    return true;
  }

  // Called only for fully reassembled messages from the protected Relay.
  receive(data) {
    if (typeof data !== 'string' || !data.startsWith(PREFIX)) return false;
    if (this.closed || this.detached) return true;
    let message;
    try { message = JSON.parse(data); } catch { return true; }
    const { id, kind, value } = message;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return true;
    const a = this.attempt;
    if (kind === 'replay' && this.mode !== 'fixed' && typeof value === 'string') {
      this.accept(id, value);
    } else if (kind === 'start' && !this.initiator && !a && !this.received.has(id)) {
      if (value === true && this.mode !== 'auto') this.control(id, 'stop');
      else this.begin(id, value === true);
    } else if (a && id === a.id) {
      if (kind === 'signal') a.peer.signal(value);
      if (kind === 'mark') {
        // In fixed mode both peers must verify the endpoint before either sends.
        if (this.mode === 'fixed' && a.phase === 'connecting') a.pendingMark = true;
        else this.control(id, 'go');
      }
      if (kind === 'go' && a.phase === 'switching') {
        clearTimeout(a.deadline);
        a.phase = 'active';
        // A route must stay up before it earns a fresh retry budget.
        a.stable = setTimeout(() => { if (this.attempt === a) this.failures = 0; }, 60_000);
        for (const [n, payload] of a.queue) a.peer.send(n + ':' + payload);
        this.watch(a);
        this.changed(a.route);
      }
      if (kind === 'stop') this.fallback();
    }
    return true;
  }

  send(payload) {
    const a = this.attempt;
    if (!a || a.phase === 'connecting') return false;
    if (a.queue.size >= 1024 || a.size + payload.length > 4 * 1024 * 1024) {
      this.fallback();
      return false;
    }
    const n = ++a.sent;
    a.queue.set(n, payload);
    a.size += payload.length;
    if (a.phase === 'active') {
      if (a.queue.size === 1) this.watch(a);
      a.peer.send(n + ':' + payload);
    }
    return true;
  }

  // Drain the current attempt over its authenticated relay. Keep the receive
  // sequence until the peer has replayed any outstanding replies.
  useRelay() {
    if (this.mode === 'fixed' || !this.initiator) return;
    this.fallback();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.failures = 0;
  }

  fallback() {
    const a = this.attempt;
    if (!a) return;
    this.disposeAttempt();
    if (this.detached) {
      const lost = this.detached;
      this.close();
      lost();
      return;
    }
    // Only retransmit on this same authenticated connection, keeping the
    // original sequence. An ACK lost after execution must never repeat it.
    if (this.mode !== 'fixed') {
      for (const [n, payload] of a.queue) this.control(a.id, 'replay', n + ':' + payload);
    }
    this.control(a.id, 'stop');
    this.changed(this.mode === 'fixed' ? 'waiting-lan' : 'relay');
    if (!this.initiator || this.closed) return;
    const tryWan = !a.wan && a.phase === 'connecting' && this.mode === 'auto';
    const delay = this.mode === 'fixed' ? Math.min(12_000, 1500 * 2 ** Math.min(3, this.failures++))
      : tryWan ? 50 : Math.min(300_000, 30_000 * 2 ** Math.min(4, this.failures++));
    this.retry = setTimeout(() => this.start(tryWan), delay);
  }

  disposeAttempt() {
    const a = this.attempt;
    this.attempt = null;
    if (!a) return;
    clearTimeout(a.deadline);
    clearTimeout(a.watchdog);
    clearTimeout(a.stable);
    a.peer?.close();
  }

  close() {
    this.closed = true;
    this.detached = undefined;
    clearTimeout(this.retry);
    this.disposeAttempt();
    this.received.clear();
  }
}

// Only the wire format changes. Files cross SCTP as original bytes without
// Base64 expansion. The existing checksums, offsets and retry IDs are retained.
function encodePacket(message, encoder) {
  if (!/^\d+:\{"type":"workspace\/(?:upload|download\/result)",/.test(message)) return encoder.encode(message);
  const field = message.lastIndexOf(',"base64":"');
  if (field < 0 || !message.endsWith('"}')) return encoder.encode(message);
  const start = field + ',"base64":"'.length;
  const data = message.slice(start, -2);
  const header = encoder.encode(message.slice(0, start));
  if (header.length > 65535 || !data) return encoder.encode(message);
  const bytes = globalThis.Buffer ? globalThis.Buffer.from(data, 'base64') :
    Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : null;
  if (!bytes) return encoder.encode(message);
  const result = new Uint8Array(3 + header.length + bytes.length);
  result[0] = 255;
  new DataView(result.buffer).setUint16(1, header.length);
  result.set(header, 3);
  result.set(bytes, 3 + header.length);
  return result;
}

function decodePacket(data, decoder) {
  if (data[0] !== 255) return decoder.decode(data);
  const start = 3 + new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(1);
  if (start > data.length || data.length - start > 512 * 1024) throw new Error('Invalid file packet');
  const header = decoder.decode(data.subarray(3, start));
  const bytes = data.subarray(start);
  if (globalThis.Buffer) return header + globalThis.Buffer.from(bytes).toString('base64') + '"}';
  if (bytes.toBase64) return header + bytes.toBase64() + '"}';
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return header + btoa(raw) + '"}';
}

// Keep SCTP records small across Android WebView versions. A single ordered
// channel makes the last-fragment flag sufficient for lossless UTF-8 framing.
export function createRtcPeer(PeerConnection, initiator, callbacks) {
  const { wan, lanOnly, signal, open, fail, packet } = callbacks;
  const pc = new PeerConnection({
    iceServers: wan ? [{ urls: 'stun:stun.cloudflare.com:3478' }] : [],
  });
  let channel;
  let closed = false;
  let stalled;
  let routeTimer;
  let opened = false;
  let inspecting = false;
  async function inspect() {
    if (closed || inspecting) return;
    inspecting = true;
    const route = await selectedRoute(pc, initiator);
    inspecting = false;
    if (closed) return;
    clearTimeout(routeTimer);
    if (lanOnly && route === 'direct' && !opened) {
      routeTimer = setTimeout(inspect, 250);
      return;
    }
    if (!opened) {
      opened = true;
      open(route);
    } else callbacks.route?.(route);
    if (!closed) routeTimer = setTimeout(inspect, route === 'direct' ? 3000 : 10000);
  }
  function connected() {
    if (closed || opened || inspecting) return;
    pc.sctp?.transport?.iceTransport?.addEventListener?.('selectedcandidatepairchange', inspect);
    void inspect();
  }
  let chain = Promise.resolve();
  let writes = Promise.resolve();
  let candidates = 0;
  const inbound = [];
  const outbound = [];
  let described = false;
  const enqueue = fn => {
    chain = chain.then(() => { if (!closed) return fn(); }).catch(fail);
  };
  pc.onicecandidate = ({ candidate }) => {
    if (closed || !candidate || !candidate.candidate) return;
    if (lanOnly && !lanCandidate(candidate.candidate)) return;
    const item = { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex };
    if (described) signal(item);
    else outbound.push(item);
  };
  const describe = async description => {
    await pc.setLocalDescription(description);
    if (closed) return;
    signal({ type: description.type, sdp: description.sdp });
    described = true;
    for (const item of outbound.splice(0)) signal(item);
  };
  pc.oniceconnectionstatechange = () => {
    clearTimeout(stalled);
    if (closed) return;
    if (['failed', 'closed'].includes(pc.iceConnectionState)) fail();
    if (pc.iceConnectionState === 'disconnected') stalled = setTimeout(fail, 6000);
  };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function attach(dc) {
    // The native answerer reports non-null sentinel values for unset SCTP
    // limits. The browser creates this channel with reliable defaults.
    if (closed || channel || dc.label !== 'singula-v1' || !dc.ordered ||
        (initiator && (dc.maxRetransmits != null || dc.maxPacketLifeTime != null))) {
      dc.close();
      fail();
      return;
    }
    channel = dc;
    dc.binaryType = 'arraybuffer';
    const parts = [];
    let bytes = 0;
    dc.onopen = connected;
    dc.onclose = dc.onerror = () => { if (!closed) fail(); };
    dc.onmessage = event => {
      if (closed) return;
      try {
        const frame = new Uint8Array(event.data);
        bytes += frame.byteLength - 1;
        if (frame.length < 2 || frame.length > 32768 || frame[0] > 1 || bytes > MAX_BYTES ||
            (frame[0] === 0 && frame.length !== 32768)) return fail();
        parts.push(frame.subarray(1));
        if (frame[0] === 1) {
          const data = parts.length === 1 ? parts[0] : new Uint8Array(bytes);
          if (parts.length > 1) {
            let pos = 0;
            for (const part of parts) { data.set(part, pos); pos += part.length; }
          }
          parts.length = 0;
          bytes = 0;
          packet(decodePacket(data, decoder));
        }
      } catch { fail(); }
    };
    if (dc.readyState === 'open') connected();
  }
  if (initiator) {
    attach(pc.createDataChannel('singula-v1', { ordered: true }));
    enqueue(async () => describe(await pc.createOffer()));
  } else {
    pc.ondatachannel = ({ channel: dc }) => attach(dc);
  }
  return {
    signal(value) {
      enqueue(async () => {
        if (typeof value?.candidate === 'string' && value.candidate.length <= 2048 && ++candidates <= 128) {
          if (lanOnly && !lanCandidate(value.candidate)) return;
          if (pc.remoteDescription) await pc.addIceCandidate(value);
          else inbound.push(value);
        } else if (value?.type === (initiator ? 'answer' : 'offer') && !pc.remoteDescription &&
            typeof value.sdp === 'string' && value.sdp.length <= 65536 &&
            /^m=application /m.test(value.sdp) && (value.sdp.match(/^m=/gm) || []).length === 1) {
          await pc.setRemoteDescription({ type: value.type, sdp: value.sdp });
          if (!initiator) await describe(await pc.createAnswer());
          for (const item of inbound.splice(0)) await pc.addIceCandidate(item);
        } else fail();
      });
    },
    send(message) {
      writes = writes.then(async () => {
        if (closed) return;
        const data = encodePacket(message, encoder);
        for (let offset = 0; offset < data.length; offset += 32767) {
          while (!closed && channel.bufferedAmount > 512 * 1024) {
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          if (closed) return;
          const part = data.subarray(offset, offset + 32767);
          const frame = new Uint8Array(part.length + 1);
          frame[0] = Number(offset + part.length === data.length);
          frame.set(part, 1);
          channel.send(frame.buffer);
        }
      }).catch(fail);
    },
    close() {
      closed = true;
      clearTimeout(routeTimer);
      clearTimeout(stalled);
      channel?.close();
      pc.close();
    },
  };
}
