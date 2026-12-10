import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';

async function temporaryDirectory(t, prefix) {
  await mkdir(path.join(process.cwd(), '.local'), { recursive: true });
  const directory = await mkdtemp(path.join(process.cwd(), '.local', prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('config generates a persistent token and applies environment overrides', async (t) => {
  const cwd = await temporaryDirectory(t, 'config-test-');
  const first = await loadConfig({ cwd, homeDir: cwd, env: {} });
  assert.equal(first.host, '127.0.0.1');
  assert.equal(first.port, 8787);
  assert.ok(first.token.length >= 32);

  const second = await loadConfig({ cwd, homeDir: cwd, env: {} });
  assert.equal(second.token, first.token);

  const overridden = await loadConfig({
    cwd,
    homeDir: cwd,
    env: {
      SINGULA_GATEWAY_TOKEN: 'environment-token',
      SINGULA_GATEWAY_HOST: '127.0.0.2',
      SINGULA_GATEWAY_PORT: '0',
    },
  });
  assert.equal(overridden.token, 'environment-token');
  assert.equal(overridden.host, '127.0.0.2');
  assert.equal(overridden.port, 0);

  const persisted = JSON.parse(await readFile(path.join(cwd, '.local', 'config.json'), 'utf8'));
  assert.equal(persisted.token, first.token);
  assert.equal(persisted.host, '127.0.0.1');
  assert.equal(persisted.port, 8787);
});

test('config rejects an invalid port instead of listening unexpectedly', async (t) => {
  const cwd = await temporaryDirectory(t, 'config-test-');
  await assert.rejects(
    loadConfig({ cwd, homeDir: cwd, env: { SINGULA_GATEWAY_PORT: 'not-a-port' } }),
    /SINGULA_GATEWAY_PORT/,
  );
});
