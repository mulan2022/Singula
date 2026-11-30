import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { decodeDshSessionBuffer, DshHistory } from '../src/dsh-history.js';

function multiFrameZstd(lines) {
  return Buffer.concat(lines.map((line) => zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`, 'utf8'))));
}

test('DshHistory decodes multi-frame zstd sessions, picks latest title, and filters system/subagent noise', async (t) => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'singula-dsh-history-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));

  const mainDir = path.join(rootDir, '--D-demo-app--', 'session-11111111-2222-3333-4444-555555555555');
  await mkdir(mainDir, { recursive: true });
  await writeFile(path.join(mainDir, 'session.v4.jsonl.zstd'), multiFrameZstd([
    {
      type: 'session',
      version: 4,
      id: 'session-11111111-2222-3333-4444-555555555555',
      cwd: 'D:\\demo\\app',
      delegationDepth: 0,
    },
    {
      type: 'user/message',
      data: {
        content: [{ type: 'text', text: '<RECENT_CHAT_RECALL>injected memory</RECENT_CHAT_RECALL>' }],
      },
    },
    {
      type: 'user/message',
      data: {
        content: [{ type: 'text', text: 'Build a clean relay setup script' }],
        source: { kind: 'user', rpcId: 'rpc-1' },
      },
    },
    {
      type: 'session/title',
      data: { title: 'Build a clean relay...' },
    },
    {
      type: 'session/title',
      data: { title: 'Relay 一键配置脚本' },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'Let me check the files first.' },
            { type: 'tool-call', id: 'call-1', name: 'read_file' },
          ],
        },
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'All set.' },
            { type: 'text', text: 'Done! Run npm run setup.' },
          ],
        },
      },
    },
  ]));

  // Subagent session should be excluded from top-level thread list.
  const subDir = path.join(rootDir, '--D-demo-app--', 'subagent-aaaa');
  await mkdir(subDir, { recursive: true });
  await writeFile(path.join(subDir, 'session.v3.jsonl.zstd'), multiFrameZstd([
    {
      type: 'session',
      version: 3,
      id: 'subagent-aaaa',
      cwd: 'D:\\demo\\app',
      parentSession: 'session-11111111-2222-3333-4444-555555555555',
    },
    {
      type: 'user/message',
      data: {
        content: [{ type: 'text', text: '[mem-dream:extract]' }],
        source: { kind: 'user' },
      },
    },
  ]));

  const history = new DshHistory({ rootDir });
  const threads = await history.listThreads();
  assert.equal(threads.length, 1);
  assert.equal(threads[0].id, 'session-11111111-2222-3333-4444-555555555555');
  assert.equal(threads[0].name, 'Relay 一键配置脚本');
  assert.equal(threads[0].preview, 'Build a clean relay setup script');
  assert.equal(threads[0].cwd, 'D:\\demo\\app');

  const entries = await history.readThread('session-11111111-2222-3333-4444-555555555555');
  assert.deepEqual(entries, [
    { role: 'user', text: 'Build a clean relay setup script' },
    { role: 'assistant', text: 'Done! Run npm run setup.' },
  ]);

  // Truncated trailing zstd frame should not fail decoding earlier frames.
  const truncated = Buffer.concat([
    multiFrameZstd([{ type: 'session', id: 'partial', cwd: '/tmp' }]),
    Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x01]),
  ]);
  assert.match(decodeDshSessionBuffer(truncated), /"partial"/u);
});
