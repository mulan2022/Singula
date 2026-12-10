import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  AntigravityHistory,
  antigravityHistoryArgs,
  normalizeAntigravityCwd,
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

test('AntigravityHistory lists sessions and replays text updates via ACP', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'agy-acp-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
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

  const history = new AntigravityHistory({ runner, cwd: '/fallback', env: {}, homeDir });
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

test('normalizeAntigravityCwd decodes Windows file-URI paths cleanly', () => {
  assert.equal(normalizeAntigravityCwd('/d%3A/demo/%E6%89%8B%E6%9C%BA', 'win32'), 'd:\\demo\\手机');
  assert.equal(normalizeAntigravityCwd('/workspace/singula', 'linux'), '/workspace/singula');
});

test('AntigravityHistory shows the newest local workspace conversation without starting ACP', async (t) => {
  const geminiHome = await mkdtemp(path.join(os.tmpdir(), 'agy-index-'));
  t.after(() => rm(geminiHome, { recursive: true, force: true }));
  const dataDir = path.join(geminiHome, 'antigravity');
  await mkdir(dataDir);
  const database = new DatabaseSync(path.join(dataDir, 'conversation_summaries.db'));
  try {
    database.exec(`CREATE TABLE conversation_summaries (
      conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT,
      last_modified_time TEXT, step_count INTEGER, nesting_depth INTEGER
    )`);
    const insert = database.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)');
    const workspace = JSON.stringify(['file:///d%3A/demo/%E6%B8%B8%E6%88%8F']);
    insert.run('old', '', 'Older CLI conversation', workspace, '2026-11-30 04:00:00+00:00', 2, 0);
    insert.run('latest', '游戏', '', workspace, '2026-12-03 10:24:20.2172643+00:00', 434, 0);
    insert.run('child', 'Subtask', '', workspace, '2026-12-03 10:25:00+00:00', 6, 1);
    insert.run('probe', 'Empty probe', '', workspace, '2026-12-03 10:26:00+00:00', 0, 0);
  } finally {
    database.close();
  }

  const history = new AntigravityHistory({
    env: { GEMINI_HOME: geminiHome }, platform: 'win32',
    runner: async () => assert.fail('The local index should not start ACP'),
  });
  assert.deepEqual(await history.listThreads(1), [{
    id: 'latest', preview: '游戏', name: '游戏', cwd: 'd:\\demo\\游戏',
    updatedAt: Date.parse('2026-12-03T10:24:20Z') / 1_000,
  }]);
  assert.deepEqual((await history.listThreads()).map(({ id, preview }) => [id, preview]), [
    ['latest', '游戏'], ['old', 'Older CLI conversation'],
  ]);
});

test('AntigravityHistory reads native transcript.jsonl before falling back to ACP session/load', async () => {
  const tempHome = await mkdtemp(path.join(os.tmpdir(), 'agy-hist-'));
  try {
    const logsDir = path.join(tempHome, '.gemini', 'antigravity', 'brain', 'conv-123', '.system_generated', 'logs');
    await mkdir(logsDir, { recursive: true });
    await writeFile(path.join(logsDir, 'transcript.jsonl'), [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>\n帮我看看黑洞\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
      }),
      JSON.stringify({
        type: 'GENERIC',
        source: 'MODEL',
        content: 'tool output ignored',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: '好的，马上帮你看看！',
      }),
      '{"incomplete": true',
    ].join('\n'), 'utf8');

    let runnerCalled = false;
    const history = new AntigravityHistory({
      homeDir: tempHome,
      env: {},
      runner: async () => {
        runnerCalled = true;
        throw new Error('Should not call ACP when native transcript exists');
      },
    });
    const entries = await history.readThread('conv-123');
    assert.equal(runnerCalled, false);
    assert.deepEqual(entries, [
      { role: 'user', text: '帮我看看黑洞' },
      { role: 'assistant', text: '好的，马上帮你看看！' },
    ]);
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});
