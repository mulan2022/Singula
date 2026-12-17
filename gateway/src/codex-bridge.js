import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import { projectKey } from './continuity.js';

let installed;
async function desktopTransport() {
  if (process.platform !== 'win32') throw Error('Windows Codex package unavailable.');
  if (!installed || !existsSync(installed)) {
    const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command',
        "Get-AppxPackage -Name OpenAI.Codex | Where-Object PublisherId -eq '2p2nqsd0c76g0' | Select-Object -First 1 -ExpandProperty InstallLocation"],
      { timeout: 5000, windowsHide: true });
    const root = stdout.trim();
    if (!path.isAbsolute(root) || !/^OpenAI\.Codex_[\w.]+__2p2nqsd0c76g0$/iu.test(path.basename(root))) throw Error('No desktop package.');
    installed = path.join(root, 'app', 'resources', 'codex.exe');
  }
  // Stdio is private to this child. It resolves its own sign-in without exporting anything.
  const child = spawn(installed, ['app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const pipe = new EventEmitter();
  pipe.readyState = WebSocket.CONNECTING;
  pipe.send = line => child.stdin.write(line + '\n');
  pipe.close = () => {
    child.stdin.end();
    setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1500).unref();
  };
  pipe.terminate = () => child.kill();
  child.once('spawn', () => { pipe.readyState = WebSocket.OPEN; pipe.emit('open'); });
  child.once('error', error => pipe.emit('error', error));
  child.once('close', () => { pipe.readyState = WebSocket.CLOSED; pipe.emit('close'); });
  child.stdin.on('error', () => pipe.terminate());
  let buffer = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 32 * 1024 * 1024) { pipe.terminate(); return; }
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      pipe.emit('message', buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  });
  return pipe;
}

// Endpoint chosen by the computer owner, never provided by the paired client.
async function connect(endpoint) {
  if (endpoint && !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/?$/u.test(endpoint)) throw Error('Local Codex endpoint required.');
  const ws = endpoint ? new WebSocket(endpoint, { handshakeTimeout: 2500, maxPayload: 32 * 1024 * 1024 }) : await desktopTransport();
  const pending = new Map();
  const bus = new EventEmitter();
  ws.on('error', () => {});
  ws.on('close', () => {
    for (const done of pending.values()) done(null);
    bus.emit('closed');
  });
  ws.on('message', data => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.method && msg.id !== undefined) {
      // Never auto-grant tool requests or provide credentials to a server.
      ws.send(JSON.stringify({ id: msg.id, error: { code: -32601, message: 'Unsupported client request.' } }));
    } else if (msg.method) bus.emit('notification', msg.method, msg.params);
    else pending.get(msg.id)?.(msg);
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(Error('Codex disconnected.'));
    const id = randomUUID();
    const timer = setTimeout(() => pending.get(id)?.(null), method === 'initialize' || method === 'account/read' ? 4000 : 20000);
    pending.set(id, msg => {
      clearTimeout(timer);
      pending.delete(id);
      if (!msg || msg.error) reject(Error('Codex request failed: ' + method));
      else resolve(msg.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  try {
    if (ws.readyState !== WebSocket.OPEN) await once(ws, 'open');
    await call('initialize', { clientInfo: { name: 'singula_gateway', version: '0.1.6' } });
    ws.send(JSON.stringify({ method: 'initialized' }));
    const account = await call('account/read', { refreshToken: false });
    if (!account?.account && account?.requiresOpenaiAuth !== false) throw Error('Codex sign-in required.');
    return { bus, call, close: () => ws.close() };
  } catch (error) { ws.terminate(); throw error; }
}

export async function serverAvailable(endpoint = process.env.SINGULA_CODEX_WS) {
  try { (await connect(endpoint)).close(); return true; }
  catch { return false; }
}

export async function serverSession(id, cwd, endpoint = process.env.SINGULA_CODEX_WS) {
  const rpc = await connect(endpoint);
  const assertThread = thread => {
    if (thread?.id !== id || !thread.cwd || projectKey(thread.cwd) !== projectKey(cwd) ||
      thread.status?.type === 'active' || thread.turns?.at(-1)?.status === 'inProgress') {
      throw Error('Codex thread unavailable or busy.');
    }
  };
  let model;
  const check = async () => assertThread((await rpc.call('thread/read', { threadId: id, includeTurns: false })).thread);
  try {
    await check();
    const result = await rpc.call('thread/resume', { threadId: id });
    assertThread(result.thread);
    model = result.model;
  } catch (error) { rpc.close(); throw error; }

  let current, starting = false, closed = false;
  const buffered = [];
  const streamed = new Set();
  const emit = event => rpc.bus.emit('event', event);
  const finish = kind => {
    current = undefined;
    streamed.clear();
    emit({ kind: 'turn_ended', outcome: { kind } });
  };
  const deliver = (method, params) => {
    if (params?.threadId !== id) return;
    if (starting) { if (buffered.length < 2000) buffered.push([method, params]); return; }
    if (!current || (params.turnId ?? params.turn?.id) !== current) return;
    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      streamed.add(params.itemId);
      emit({ kind: 'text_delta', text: params.delta, messageId: params.itemId });
    } else if (method === 'item/completed' && params.item?.id) {
      const item = params.item;
      if (item.type === 'agentMessage' && !streamed.has(item.id) && item.text) {
        emit({ kind: 'text_delta', text: item.text, messageId: item.id });
      } else if (['commandExecution', 'fileChange'].includes(item.type)) {
        const input = JSON.stringify(item.type === 'fileChange' ? item.changes : { command: item.command });
        emit({ kind: 'tool_call_started', callId: item.id, tool: item.type, input: input?.slice(0, 64000) });
        emit({ kind: 'tool_call_ended', callId: item.id, result: item.status === 'completed' ? 'ok' : 'failed',
          content: item.aggregatedOutput ? [{ type: 'text', text: item.aggregatedOutput.slice(-8000) }] : [] });
      } else if (['imageView', 'imageGeneration'].includes(item.type)) {
        rpc.bus.emit('raw', { kind: 'frame', body: { type: method, native: params } });
      }
    } else if (method === 'turn/completed') {
      finish(params.turn.status === 'completed' ? 'completed' : params.turn.status === 'interrupted' ? 'aborted' : 'failed');
    }
  };
  rpc.bus.on('notification', deliver);
  rpc.bus.on('closed', () => { closed = true; if (current) finish('failed'); });
  return { effectiveModel: model, session: {
    id,
    events(handler) { rpc.bus.on('event', handler); return () => rpc.bus.off('event', handler); },
    rawEvents(handler) { rpc.bus.on('raw', handler); return () => rpc.bus.off('raw', handler); },
    async prompt(text, { inputId = randomUUID() } = {}) {
      if (current || starting || closed) throw Error('Codex unavailable.');
      await check();
      starting = true;
      try {
        const { turn } = await rpc.call('turn/start', { threadId: id, input: [{ type: 'text', text, text_elements: [] }] });
        if (!turn?.id || closed) throw Error('Codex did not confirm this turn.');
        current = turn.id;
        starting = false;
        for (const args of buffered) deliver(...args);
        return { kind: 'accepted', request: { body: { inputId } } };
      } finally { starting = false; buffered.length = 0; }
    },
    async abort() {
      if (!current) return { kind: 'rejected', code: 'no_active_turn' };
      await rpc.call('turn/interrupt', { threadId: id, turnId: current });
      return { kind: 'accepted' };
    },
    async dispose() { rpc.close(); },
  } };
}

