import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import test from 'node:test';
import { AiMemory } from '../src/ai-memory.js';
import { callTool, serve } from '../src/project-memory-mcp.js';
import { scriptedRuntime, startTestGateway } from './helpers.js';

const cwd = process.cwd();
const other = 'other-project';
const config = { executable: process.execPath, dataDir: cwd,
  folders: [{ project: 'local-project', workspace: 'test', cwd }] };

function fixture() {
  const calls = [];
  const memory = new AiMemory(config, async (_, request) => {
    calls.push(request);
    const leak = { path: 'decisions/private.md', snippet: 'forbidden' };
    return {
      hits: [
        { ...leak, workspace: 'different' }, { ...leak, project: 'wrong' },
        { path: 'sessions/123.md', snippet: 'past chat' },
        ...(request.project === other
          ? [{ path: 'decisions/config.md', snippet: 'external decision token=secret' }] : []),
      ],
      raw_hits: [leak], global_scope_hits: [leak],
    };
  });
  memory.file = path.resolve('test-settings.json');
  return { memory, calls };
}

test('MCP initialization and discovery are silent; targeted queries never widen on miss', async () => {
  const { memory, calls } = fixture();
  const input = new PassThrough();
  const output = new PassThrough();
  const reader = createInterface({ input: output });
  const server = serve(memory, cwd, input, output);
  let id = 0;
  async function rpc(method, params) {
    const line = once(reader, 'line');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const reply = JSON.parse((await line)[0]);
    assert.equal(reply.id, id);
    return reply.result;
  }
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.protocolVersion, '2025-06-18');
  input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const { tools } = await rpc('tools/list');
  assert.equal(tools.length, 2);
  assert.ok(tools.every(t => t.annotations.readOnlyHint));
  assert.doesNotMatch(JSON.stringify(tools), /local-project|other-project|external decision|past chat/);
  assert.equal(calls.length, 0);
  const query = (project, options) => rpc('tools/call', { name: 'search_other_project_memory',
    arguments: { query: 'gateway', project, ...options } });
  const first = await query(other);
  assert.match(first.content[0].text, /external decision/);
  assert.doesNotMatch(first.content[0].text, /past chat|forbidden|secret/);
  assert.ok(calls.every(c => c.workspace === 'test' && c.project === other && !c.global && !c.path_prefix));
  assert.match((await query(other, { include_sessions: true })).content[0].text, /past chat/);
  assert.equal(JSON.parse((await query('no-results')).content[0].text).status, 'empty');
  assert.ok(calls.every(c => c.workspace === 'test' && !c.global && !c.scopes));
  input.end();
  await server;
  reader.close();
});

test('unsafe scopes, unbound folders, write calls and extra flags cannot trigger a lookup', async () => {
  const { memory, calls } = fixture();
  const target = { project: other, query: 'gateway' };
  for (const change of [{ global: true }, { workspace: 'other' }, { project: '_global' },
    { project: 'local-project' }, { project: '../outside' }, { query: ' ' }, { include_sessions: 'yes' }]) {
    const response = await callTool(memory, cwd, { name: 'search_other_project_memory', arguments: { ...target, ...change } });
    assert.ok(response.isError);
  }
  assert.ok((await callTool(memory, cwd, { name: 'memory_write_page', arguments: target })).isError);
  assert.ok((await callTool(memory, path.dirname(cwd), { name: 'search_other_project_memory', arguments: target })).isError);
  assert.equal(memory.serverFor(path.dirname(cwd)), undefined);
  assert.equal(calls.length, 0);
});

test('new, switched and resumed OAR sessions keep the tool; explicit tool output never enters injected history', async t => {
  const { memory, calls } = fixture();
  const opened = [], prompts = [];
  function session(id) {
    const runtime = scriptedRuntime({ id, turn({ input, say }) { prompts.push(input); say('normal reply'); } });
    return async (installation, options) => {
      opened.push(options);
      return runtime.session(installation, { cwd: options.cwd });
    };
  }
  const server = await startTestGateway(t, undefined, {
    aiMemory: memory, mcpTransports: ['stdio'], session: session('codex'), claudeSession: session('claude'),
    kimiSession: session('kimi'), antigravitySession: session('antigravity'), dshSession: session('dsh'),
  });
  const client = await server.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd, continuity: 1 });
  const { sessionId, nativeSessionId } = await client.next('session/created');
  assert.equal(calls.length, 0);
  const ask = async (agent, text) => {
    client.send({ type: 'session/prompt', sessionId, agent, text });
    assert.ok((await client.next('session/prompt/result')).accepted);
    await client.next('session/event', e => e.event.kind === 'turn_ended');
  };
  await ask('codex', 'first local request');
  assert.equal(prompts[0], 'first local request');
  assert.ok(calls.every(c => c.project === 'local-project'));
  const result = await callTool(memory, cwd, { name: 'search_other_project_memory',
    arguments: { project: other, query: 'gateway' } });
  assert.match(result.content[0].text, /external decision/);
  let from = 'codex';
  for (const agent of ['claude', 'kimi', 'antigravity', 'dsh', 'codex']) {
    const before = calls.length;
    client.send({ type: 'session/switch', sessionId, agent, from });
    const sync = await client.next('session/sync/result');
    assert.doesNotMatch(JSON.stringify(sync), /external decision|other-project/);
    assert.equal(calls.length, before);
    await ask(agent, 'local followup');
    assert.ok(calls.slice(before).every(c => c.project === 'local-project'));
    from = agent;
  }
  assert.ok(prompts.every(p => !/external decision|past chat|other-project/.test(p)));
  assert.equal(opened.at(-1).resume, nativeSessionId);
  assert.equal(opened.length, 6);
  for (const options of opened) assert.deepEqual(options.mcpServers, [memory.serverFor(cwd)]);
  client.send({ type: 'session/create', agent: 'codex', cwd });
  await client.next('session/created');
  assert.equal(opened.at(-1).mcpServers, undefined);
});
