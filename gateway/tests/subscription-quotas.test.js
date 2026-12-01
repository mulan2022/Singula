import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { antigravityQuotaWindows, codexQuotaWindows, createSubscriptionQuotaReader, kimiQuotaWindows } from '../src/subscription-quotas.js';
import { startTestGateway } from './helpers.js';

const reset = '2026-12-10T16:30:00Z';
const timestamp = Date.parse(reset);

test('Codex uses the returned duration even when the weekly limit is primary', () => {
  const rateLimits = { limitId: 'codex', primary: { windowDurationMins: 10080, usedPercent: 27, resetsAt: timestamp / 1000 } };
  assert.deepEqual(codexQuotaWindows({ rateLimits, rateLimitsByLimitId: { codex: rateLimits } }), [
    { minutes: 10080, remainingPercent: 73, resetsAt: timestamp, group: undefined },
  ]);
  assert.deepEqual(codexQuotaWindows({ rateLimits: { primary: { usedPercent: 0 } } }), []);
});

test('Kimi preserves an explicitly reported zero usage and omits an absent weekly window', () => {
  const response = { code: 0, data: { quota: { usages: { limit5h: { usedRatio: 0, resetAt: reset } } } } };
  assert.deepEqual(kimiQuotaWindows(response), [
    { minutes: 300, remainingPercent: 100, resetsAt: timestamp, group: undefined },
  ]);
  assert.deepEqual(kimiQuotaWindows({ ...response, code: 401 }), []);
});

test('Antigravity keeps provider-reported model groups and drops unknown windows', () => {
  const report = { command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { window: '5h', remaining_fraction: 0.25, reset_time: reset },
      { window: 'weekly', remaining_fraction: 0.75, reset_time: reset },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { window: 'weekly', remaining_fraction: 0, reset_time: reset },
      { window: 'other', remaining_fraction: 0.5 },
    ] },
  ] } } };
  assert.deepEqual(antigravityQuotaWindows(report), [
    { minutes: 300, remainingPercent: 25, resetsAt: timestamp, group: 'Gemini Models' },
    { minutes: 10080, remainingPercent: 75, resetsAt: timestamp, group: 'Gemini Models' },
    { minutes: 10080, remainingPercent: 0, resetsAt: timestamp, group: 'Claude and GPT models' },
  ]);
});

test('Claude uses native account windows and exposes only the quota values', async () => {
  const installation = { kind: 'available' };
  let calls = 0;
  const read = createSubscriptionQuotaReader({ claude: {
    installation: async () => installation,
    accountUsage: async (detected) => {
      assert.equal(detected, installation);
      calls++;
      return { kind: 'available', email: 'private@example.com', windows: [
        { id: 'five_hour', durationMs: 18_000_000, usedRatio: 0, resetsAt: reset, scope: { kind: 'account' } },
        { id: 'seven_day', durationMs: 604_800_000, usedRatio: 0.7, resetsAt: reset },
        { id: 'seven_day_sonnet', durationMs: 604_800_000, usedRatio: 1, scope: { kind: 'model', name: 'Sonnet' } },
        { id: 'extra_usage', usedRatio: 0.4 },
      ] };
    },
  } });
  const first = read('claude');
  assert.equal(read('claude'), first);
  assert.deepEqual(await first, { status: 'available', windows: [
    { minutes: 300, remainingPercent: 100, resetsAt: timestamp, group: undefined },
    { minutes: 10080, remainingPercent: 30, resetsAt: timestamp, group: undefined },
    { minutes: 10080, remainingPercent: 0, resetsAt: undefined, group: 'Sonnet' },
  ] });
  assert.equal(calls, 1);
});

test('Claude distinguishes logins without quota access from older CLIs and retries on refresh', async () => {
  const snapshots = [
    { kind: 'unsupported', reason: 'quota_unavailable' },
    { kind: 'unsupported', reason: 'unsupported_installation' },
  ];
  const read = createSubscriptionQuotaReader({ claude: {
    installation: async () => ({ kind: 'available' }),
    accountUsage: async () => snapshots.shift(),
  } });
  assert.deepEqual(await read('claude'), { status: 'unavailable', windows: [], reason: 'subscription_required' });
  assert.deepEqual(await read('claude'), { status: 'unavailable', windows: [], reason: 'cli_update_required' });
});

test('paired clients can read each account snapshot without a live Code session', async (t) => {
  const reads = [];
  const gateway = await startTestGateway(t, undefined, { readQuotas: async (agent) => {
    reads.push(agent);
    if (agent === 'antigravity') throw new Error('private diagnostics');
    if (agent === 'claude') return { status: 'unavailable', windows: [], reason: 'subscription_required' };
    return { status: 'available', windows: [{ minutes: 300, remainingPercent: 12, resetsAt: timestamp }] };
  } });
  const client = await gateway.connect();
  await client.hello();
  const requestId = randomUUID();
  client.send({ type: 'subscription/quotas', requestId });
  const messages = await Promise.all(['codex', 'kimi', 'claude', 'antigravity'].map((agent) =>
    client.next('subscription/quotas/result', (message) => message.agent === agent)));
  assert(messages.every((result) => result.requestId === requestId));
  assert.equal(messages[0].windows[0].remainingPercent, 12);
  assert.deepEqual(messages[2], { type: 'subscription/quotas/result', requestId,
    agent: 'claude', status: 'unavailable', windows: [], reason: 'subscription_required' });
  assert.deepEqual(messages[3], { type: 'subscription/quotas/result', requestId,
    agent: 'antigravity', status: 'unavailable', windows: [] });

  reads.length = 0;
  const singleRequestId = randomUUID();
  client.send({ type: 'subscription/quotas', requestId: singleRequestId, agent: 'kimi' });
  const result = await client.next('subscription/quotas/result', (message) => message.requestId === singleRequestId);
  assert.equal(result.agent, 'kimi');
  assert.deepEqual(reads, ['kimi']);

  client.send({ type: 'subscription/quotas', requestId: randomUUID(), agent: 'dsh' });
  assert.equal((await client.next('error')).code, 'invalid_request');
  assert.deepEqual(reads, ['kimi']);
});
