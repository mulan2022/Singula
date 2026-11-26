import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AntigravityHistory,
  antigravityHistoryArgs,
  resolveAntigravityCommand,
} from '../src/antigravity-history.js';

test('resolveAntigravityCommand honors OAR_ANTIGRAVITY_BIN and official install paths', () => {
  assert.equal(
    resolveAntigravityCommand({ env: { OAR_ANTIGRAVITY_BIN: '/custom/agy' }, platform: 'linux', exists: () => false }),
    '/custom/agy',
  );
  assert.equal(
    resolveAntigravityCommand({
      env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' },
      platform: 'win32',
      exists: (candidate) => candidate === 'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe',
    }),
    'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe',
  );
  assert.equal(
    resolveAntigravityCommand({ env: {}, platform: 'linux', homeDir: '/home/demo', exists: () => false }),
    'agy',
  );
  assert.deepEqual(antigravityHistoryArgs({}), ['acp', '--process-per-session']);
  assert.deepEqual(antigravityHistoryArgs({ GEMINI_HOME: '/tmp/gem' }), ['acp', '--process-per-session', '--gemini-dir', '/tmp/gem']);
});

test('AntigravityHistory lists sessions and replays text updates via ACP', async () => {
  const calls = [];
  const runner = async (method, params, options) => {
    calls.push({ method, params });
    if (method === 'session/list') {
      return {
        sessions: [
          { sessionId: 'agy-1', title: 'Optimize Code UI', cwd: '/workspace/singula', updatedAt: '2026-11-26T08:00:00Z' },
        ],
      };
    }
    if (method === 'session/load') {
      options.onNotification({
        method: 'session/update',
        params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hi Antigravity' } } },
      });
      options.onNotification({
        method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call', content: { type: 'text', text: 'ignored' } } },
      });
      options.onNotification({
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready to help!' } } },
      });
      return {};
    }
    throw new Error(`Unexpected method ${method}`);
  };

  const history = new AntigravityHistory({ runner, cwd: '/fallback' });
  const sessions = await history.listThreads();
  assert.deepEqual(sessions, [
    {
      id: 'agy-1',
      preview: 'Optimize Code UI',
      name: 'Optimize Code UI',
      cwd: '/workspace/singula',
      updatedAt: Math.floor(Date.parse('2026-11-26T08:00:00Z') / 1_000),
    },
  ]);

  const entries = await history.readThread('agy-1');
  assert.deepEqual(entries, [
    { role: 'user', text: 'Hi Antigravity' },
    { role: 'assistant', text: 'Ready to help!' },
  ]);
  assert.deepEqual(calls[1], {
    method: 'session/load',
    params: { sessionId: 'agy-1', cwd: '/workspace/singula', mcpServers: [] },
  });
});
