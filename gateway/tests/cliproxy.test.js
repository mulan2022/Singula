import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { ensureCLIProxy } from '../src/cliproxy.js';

async function fixture(t) {
  await mkdir('.local', { recursive: true });
  const cwd = await mkdtemp(path.resolve('.local', 'proxy-launch-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, '.local'));
  const home = path.join(cwd, '本地 API');
  const python = path.join(cwd, 'Python Home', 'python.exe');
  const log = [];
  const run = execute => ensureCLIProxy({ cwd, execute, log: value => log.push(value) });
  const set = options => writeFile(path.join(cwd, '.local', 'cliproxy.json'),
    JSON.stringify({ home, python, ...options }));
  return { run, log, set, home, python };
}

test('CLIProxy launch is opt-in, passes paths as arguments and can omit the panel', async t => {
  const { run, set, home, python, log } = await fixture(t);
  const calls = [];
  const execute = async (...args) => {
    calls.push(args);
    return { stdout: '{"ready":true,"started":true,"panel":true}' };
  };
  await run(execute);
  assert.equal(calls.length, 0);
  await set({});
  await run(execute);
  const [program, args, options] = calls[0];
  assert.equal(program, python);
  assert.deepEqual(args.slice(-2), [home, '--panel']);
  assert.equal(options.windowsHide, true);
  assert.ok(!options.shell);
  assert.match(log[0], /已启动/u);
  await set({ showPanel: false });
  await run(execute);
  assert.equal(calls[1][1].at(-1), home);
});

test('bad setup, port conflicts and process errors leave Gateway usable without leaking diagnostics', async t => {
  const { run, set, log } = await fixture(t);
  await set({ home: './bad' });
  let calls = 0;
  await run(() => { calls++; });
  assert.equal(calls, 0);
  await set({});
  await run(async () => ({ stdout: '{"error":"port"}' }));
  assert.match(log.at(-1), /8317/);
  await run(async () => { throw new Error('do not expose helper output'); });
  assert.match(log.at(-1), /Gateway 继续运行/u);
  assert.doesNotMatch(log.join(' '), /do not expose/);
});
