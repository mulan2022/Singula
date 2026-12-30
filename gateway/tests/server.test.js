import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { connect, TEST_TOKEN } from './helpers.js';

test('real index serves HTTP health and WebSocket hello without Codex', async (t) => {
  await mkdir(path.join(process.cwd(), '.local'), { recursive: true });
  const cwd = await mkdtemp(path.join(process.cwd(), '.local', 'server-test-'));
  const entry = path.join(process.cwd(), 'src', 'index.js');
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      HOME: cwd,
      USERPROFILE: cwd,
      SINGULA_GATEWAY_TOKEN: TEST_TOKEN,
      SINGULA_GATEWAY_HOST: '127.0.0.1',
      SINGULA_GATEWAY_PORT: '0',
      HTTPS_PROXY: 'http://fake:proxy-test-secret@127.0.0.1:0',
      SINGULA_RELAY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const clients = new Set();
  let output = '';
  let errors = '';

  t.after(async () => {
    for (const client of clients) client.socket.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(cwd, { recursive: true, force: true });
  });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out. ${errors}`)), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      const match = output.match(/listening on ws:\/\/127\.0\.0\.1:(\d+)\/gateway/u);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on('data', (chunk) => { errors += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited before startup (${code}).`));
    });
  });

  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const client = await connect(`ws://127.0.0.1:${port}/gateway`, clients);
  const welcome = await client.hello();
  assert.equal(welcome.version, '0.1.0');
  assert.deepEqual(welcome.agents, ['codex', 'kimi', 'claude', 'antigravity', 'dsh']);
  client.send({ type: 'gateway/config', protocol: 2 });
  assert.equal((await client.next('gateway/proxy')).unavailable, true);
  assert.match(errors, /代理端口/);
  assert.equal((output + errors).includes('proxy-test-secret'), false);
  assert.equal(output.includes(TEST_TOKEN), false);
  assert.equal(errors.includes(TEST_TOKEN), false);
});

test('setup prints a pairing code only after startup or when explicitly requested', async (t) => {
  await mkdir('.local', { recursive: true });
  const cwd = await mkdtemp(path.resolve('.local', 'setup-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise((resolve) => listener.close(resolve)));

  const launch = (...args) => promisify(execFile)(
    process.execPath, [path.resolve('src/setup.js'), '--no-copy', ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: cwd,
        USERPROFILE: cwd,
        PATH: path.dirname(process.execPath),
        SINGULA_GATEWAY_HOST: '127.0.0.1',
        SINGULA_GATEWAY_PORT: String(listener.address().port),
        SINGULA_RELAY_ENDPOINT: 'ws://127.0.0.1:1',
        SINGULA_RELAY_DISABLED: '0',
      },
      timeout: 32_000,
    },
  );

  await assert.rejects(launch(), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /SINGULA_GATEWAY_PORT/u);
    assert.equal(error.stdout.includes('sgr1.'), false);
    return true;
  });

  const pairOnly = await launch('--pair-only');
  assert.ok(/^sgr1\.[\w-]+$/mu.test(pairOnly.stdout));
  assert.doesNotMatch(pairOnly.stdout, /Gateway listening/u);
});
