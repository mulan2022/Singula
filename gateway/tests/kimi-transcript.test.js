import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { KimiTranscript } from '../src/kimi-transcript.js';

async function fixture(t, records, trailingLine = '', maxBytes = 16 * 1024 * 1024) {
  const rootDir = await mkdtemp(path.join(process.cwd(), '.local', 'kimi-transcript-test-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const sessionDir = path.join(rootDir, 'wd_workspace_test', 'session_test', 'agents', 'main');
  await mkdir(sessionDir, { recursive: true });
  await writeFile(path.join(sessionDir, 'wire.jsonl'), `${records.map((record) => JSON.stringify(record)).join('\n')}\n${trailingLine}`);
  return new KimiTranscript({ rootDir, maxBytes });
}

test('reads only user prompts and assistant text from the native event log', async (t) => {
  const transcripts = await fixture(t, [
    { type: 'metadata', protocol_version: '1.5' },
    { type: 'turn.prompt', origin: { kind: 'user' }, input: [{ type: 'text', text: 'Hello' }, { type: 'image', data: 'private-image' }] },
    { type: 'context.append_message', message: { role: 'user', content: '<hook_result>private hook</hook_result>' } },
    { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'think', think: 'private thought' } } },
    { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text: 'Hi' } } },
    { type: 'turn.prompt', origin: { kind: 'automatic' }, input: [{ type: 'text', text: 'private automatic prompt' }] },
    { type: 'llm.request', request: { token: 'private-token' } },
  ], '{"type":"turn.prompt"');

  assert.deepEqual(await transcripts.readThread('session_test'), [
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hi' },
  ]);
  const session = { sessionId: 'session_test', title: null };
  assert.deepEqual(await transcripts.visibleSessions([session], 1), [session]);
});

test('filters confirmed empty Kimi probes before applying the history limit', async (t) => {
  const transcripts = await fixture(t, [
    { type: 'metadata', protocol_version: '1.5' },
    { type: 'tools.set_active_tools' },
    { type: 'changeNotifier.snapshot' },
  ]);
  const empty = { sessionId: 'session_test', title: 'New session', cwd: '/gateway' };
  const old = { sessionId: 'old-session', title: 'Previously visible chat' };
  assert.deepEqual(await transcripts.visibleSessions([empty, old], 1), [old]);
});

test('honours context clearing and returns undefined for an unknown session', async (t) => {
  const transcripts = await fixture(t, [
    { type: 'turn.prompt', origin: { kind: 'user' }, input: 'Before clear' },
    { type: 'context.clear' },
    { type: 'turn.prompt', origin: { kind: 'user' }, input: 'After clear' },
  ]);

  assert.deepEqual(await transcripts.readThread('session_test'), [{ role: 'user', text: 'After clear' }]);
  assert.equal(await transcripts.readThread('session_missing'), undefined);
});

test('bounds large fallback reads to the newest complete records', async (t) => {
  const records = Array.from({ length: 20 }, (_, index) => ({
    type: 'turn.prompt',
    origin: { kind: 'user' },
    input: `message-${index}-${'x'.repeat(80)}`,
  }));
  const transcripts = await fixture(t, records, '', 300);
  const entries = await transcripts.readThread('session_test');

  assert.ok(entries.length < records.length);
  assert.match(entries.at(-1).text, /^message-19-/u);
});
