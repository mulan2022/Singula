import { fork } from 'node:child_process';
import { DirectLink } from './direct-link.js';

let workers = 0;

function createWorker({ wan, lanOnly, signal, open, route, packet, fail }) {
  if (workers >= 8) throw new Error('Direct channel limit reached');
  const child = fork(new URL('./direct-worker.js', import.meta.url), [lanOnly ? 'fixed' : wan ? 'wan' : 'lan'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
    windowsHide: true, execArgv: [],
    // The RTC process needs no provider credentials, pairing secrets or
    // Node preload hooks inherited from the coding environment.
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(SystemRoot|WINDIR|TEMP|TMP|TMPDIR|PATH|LANG|LC_ALL)$/i.test(name))),
  });
  workers++;
  let closed = false;
  let ready = false;
  const waiting = [];
  const failed = () => { if (!closed) fail(); };
  const post = (kind, value) => {
    if (closed) return;
    if (!ready) {
      if (waiting.length >= 130) return failed();
      waiting.push({ kind, value });
      return;
    }
    try { child.send({ kind, value }, error => { if (error) failed(); }); } catch { failed(); }
  };
  child.on('message', ({ kind, value }) => {
    if (closed) return;
    if (kind === 'ready') {
      ready = true;
      for (const msg of waiting.splice(0)) post(msg.kind, msg.value);
    }
    if (kind === 'signal') signal(value);
    if (kind === 'open') open(value);
    if (kind === 'route') route(value);
    if (kind === 'packet') packet(value);
  });
  child.on('error', failed);
  child.once('close', () => { workers--; failed(); });
  return {
    signal: value => post('signal', value),
    send: value => post('send', value),
    close() { closed = true; child.kill(); },
  };
}

export function createHostLink(relay, deliver, mode) {
  return new DirectLink({ relay, deliver, mode, initiator: false, changed() {}, create: createWorker });
}
