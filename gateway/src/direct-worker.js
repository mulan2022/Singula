// Isolate the optional native library. A missing binary or a native crash
// must not take down live coding sessions in the parent Gateway.
import { createRtcPeer } from './direct-link.js';

let peer;
const post = (kind, value) => {
  if (process.connected) process.send({ kind, value }, error => { if (error) process.exit(1); });
};
const fail = () => process.exit(1);
process.on('disconnect', () => process.exit(0));
process.on('message', ({ kind, value }) => {
  if (kind === 'signal') peer.signal(value);
  if (kind === 'send') peer.send(value);
});
try {
  const { default: rtc } = await import('@roamhq/wrtc');
  peer = createRtcPeer(rtc.RTCPeerConnection, false, {
    wan: process.argv[2] === 'wan',
    lanOnly: process.argv[2] === 'fixed',
    signal: value => post('signal', value),
    open: value => post('open', value),
    route: value => post('route', value),
    packet: data => post('packet', data),
    fail,
  });
  post('ready');
} catch { fail(); }
