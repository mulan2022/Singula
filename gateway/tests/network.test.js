import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import test from 'node:test';
import { networkOptions, proxyUnavailable, monitorProxy } from '../src/network.js';
import { startTestGateway } from './helpers.js';

test('only the DSH child bypasses the official API and preserves previous exclusions', async t => {
  const env = Object.freeze({ https_proxy: 'http://127.0.0.1:1088', no_proxy: 'localhost,127.0.0.1,internal' });
  const dsh = networkOptions('dsh', env).env;
  assert.equal(dsh.no_proxy, 'localhost,127.0.0.1,internal,api.deepseek.com');
  assert.equal(dsh.NO_PROXY, dsh.no_proxy);
  assert.deepEqual(networkOptions('dsh', dsh).env, dsh);
  assert.equal(networkOptions('dsh', { NO_PROXY: '*' }).env.NO_PROXY, '*');
  assert.deepEqual(networkOptions('codex', env), {});
  const seen = {};
  const record = agent => async (_, options) => { seen[agent] = options.env; throw new Error('stub'); };
  const host = await startTestGateway(t, undefined, { session: record('codex'), dshSession: record('dsh') });
  const client = await host.connect();
  await client.hello();
  const before = process.env.NO_PROXY;
  for (const agent of ['dsh', 'codex']) {
    client.send({ type: 'session/create', agent, cwd: process.cwd() });
    await client.next('error');
  }
  assert.deepEqual(seen, { codex: undefined, dsh: networkOptions('dsh').env });
  assert.equal(process.env.NO_PROXY, before);
});

test('proxy check handles no proxy, a listening port, shutdown and recovery on paired clients', async t => {
  assert.equal(await proxyUnavailable({}), false);
  const server = net.createServer(socket => socket.end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const env = { HTTPS_PROXY: 'http://fake:credentials@127.0.0.1:' + port };
  assert.equal(await proxyUnavailable(env), false);
  await new Promise(resolve => server.close(resolve));
  assert.equal(await proxyUnavailable(env), true);
  const host = await startTestGateway(t);
  const client = await host.connect();
  await client.hello();
  client.send({ type: 'gateway/config', protocol: 2 });
  await client.next('gateway/config/result');
  const stop = monitorProxy(host.gateway, () => proxyUnavailable(env), 40);
  t.after(stop);
  assert.deepEqual(await client.next('gateway/proxy'), { type: 'gateway/proxy', unavailable: true });
  const second = await host.connect();
  await second.hello();
  second.send({ type: 'gateway/config', protocol: 2 });
  assert.equal((await second.next('gateway/proxy')).unavailable, true);
  server.listen(port, '127.0.0.1');
  t.after(() => server.close());
  assert.equal((await client.next('gateway/proxy')).unavailable, false);
});
