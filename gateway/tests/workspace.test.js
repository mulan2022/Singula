import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { startTestGateway } from './helpers.js';

const MIB = 1024 * 1024;

async function temporaryDirectory(t, prefix) {
  await mkdir(path.join(process.cwd(), '.local'), { recursive: true });
  const directory = await mkdtemp(path.join(process.cwd(), '.local', prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function openWorkspace(t) {
  const cwd = await temporaryDirectory(t, 'workspace-test-');
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();
  client.send({ type: 'session/create', agent: 'codex', cwd });
  const created = await client.next('session/created');
  return { client, cwd, sessionId: created.sessionId };
}

async function expectError(client, type, sessionId, requestedPath, code) {
  client.send({ type, sessionId, path: requestedPath, ...(type === 'workspace/write' ? { base64: '' } : {}) });
  const error = await client.next('error');
  assert.equal(error.code, code);
  assert.equal(JSON.stringify(error).includes(requestedPath), false);
}

test('chunked upload is bounded, retryable and atomically published without clobbering', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const name = 'chunks.bin';
  const transferId = randomUUID();
  const part = 192 * 1024;
  const size = part + 1;
  const upload = async (offset, bytes, options = {}, error = false) => {
    const requestId = randomUUID();
    client.send({ type: 'workspace/upload', sessionId, transferId, requestId, size, path: name, offset,
      base64: bytes.toString('base64'), ...options });
    return client.next(error ? 'workspace/upload/error' : 'workspace/upload/result', m => m.requestId === requestId);
  };
  const head = Buffer.alloc(part, 11);
  const tail = Buffer.from([13]);
  assert.equal((await upload(0, head, { path: '../nope' }, true)).code, 'workspace_path_rejected');
  assert.equal((await upload(0, head, { size: 129 * MIB }, true)).code, 'invalid_request');
  assert.equal((await upload(part, tail, {}, true)).code, 'upload_gap');
  assert.equal((await upload(0, head)).next, part);
  await assert.rejects(stat(path.join(cwd, name)), { code: 'ENOENT' });
  assert.equal((await upload(0, Buffer.alloc(part), {}, true)).code, 'upload_gap');
  assert.equal((await upload(0, head)).next, part);
  assert.equal((await upload(part, tail)).next, size);
  assert.equal((await upload(part, tail)).next, size);
  assert.equal((await upload(0, head, { transferId: randomUUID() }, true)).code, 'workspace_exists');
  assert.deepEqual(await readFile(path.join(cwd, name)), Buffer.concat([head, tail]));
});

test('protocol negotiation enables range reads of large non-APK files without changing legacy preview limits', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const name = 'backup.zip';
  const contents = Buffer.alloc(30 * MIB + 3, 0x5b);
  await writeFile(path.join(cwd, name), contents);
  await expectError(client, 'workspace/read', sessionId, name, 'workspace_file_too_large');
  client.send({ type: 'gateway/config', protocol: 2 });
  assert.equal((await client.next('gateway/config/result')).protocol, 2);
  client.send({ type: 'workspace/read', sessionId, path: name });
  const metadata = await client.next('workspace/read/result');
  assert.equal(metadata.size, contents.length);
  assert.equal(metadata.base64, undefined);
  const offset = 30 * MIB;
  client.send({ type: 'workspace/download', sessionId, requestId: randomUUID(), path: name,
    revision: metadata.downloadRevision, offset });
  const tail = await client.next('workspace/download/result');
  assert.deepEqual(Buffer.from(tail.base64, 'base64'), contents.subarray(offset));
});

test('APK download returns metadata and transfers original bytes beyond the preview limit', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const name = '测试 安装包.APK';
  const original = Buffer.alloc(17 * MIB + 137);
  for (let index = 0; index < original.length; index++) original[index] = (index ^ (index >>> 10)) & 255;
  await writeFile(path.join(cwd, name), original);
  client.send({ type: 'workspace/read', sessionId, path: name });
  const metadata = await client.next('workspace/read/result');
  assert.equal(metadata.mime, 'application/vnd.android.package-archive');
  assert.equal(metadata.size, original.length);
  assert.equal(metadata.base64, undefined);
  assert.equal(metadata.text, undefined);
  assert.equal(typeof metadata.downloadRevision, 'string');

  const digest = createHash('sha256');
  const request = { type: 'workspace/download', sessionId, path: name, revision: metadata.downloadRevision };
  for (let offset = 0; offset < metadata.size;) {
    const requestId = String(offset);
    client.send({ ...request, offset, requestId });
    const chunk = await client.next('workspace/download/result');
    assert.equal(chunk.requestId, requestId);
    assert.equal(chunk.offset, offset);
    const bytes = Buffer.from(chunk.base64, 'base64');
    assert.equal(bytes.length, Math.min(512 * 1024, metadata.size - offset));
    digest.update(bytes);
    offset += bytes.length;
  }
  assert.equal(digest.digest('hex'), createHash('sha256').update(original).digest('hex'));
  client.send({ ...request, offset: 17, requestId: 'resume', maxBytes: 32768 });
  const resumed = await client.next('workspace/download/result');
  assert.equal(resumed.offset, 17);
  assert.deepEqual(Buffer.from(resumed.base64, 'base64'), original.subarray(17, 17 + 32768));
  client.send({ ...request, offset: 0, requestId: 'invalid-size', maxBytes: -1 });
  assert.equal((await client.next('workspace/download/error')).code, 'invalid_request');

  client.send({ ...request, requestId: 'range', offset: metadata.size + 1 });
  assert.equal((await client.next('workspace/download/error')).code, 'invalid_request');
  client.send({ ...request, requestId: 'escape', path: '../outside.apk', offset: 0 });
  assert.equal((await client.next('workspace/download/error')).code, 'workspace_path_rejected');
  await writeFile(path.join(cwd, name), 'new version');
  client.send({ ...request, requestId: 'stale', offset: 0 });
  const error = await client.next('workspace/download/error');
  assert.equal(error.code, 'workspace_file_changed');
  assert.equal(error.requestId, 'stale');
});

test('workspace/list sorts directories first, skips dotfiles, and describes entries', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  await mkdir(path.join(cwd, 'z-directory'));
  await mkdir(path.join(cwd, 'a-directory'));
  await mkdir(path.join(cwd, '.hidden-directory'));
  await writeFile(path.join(cwd, 'b.txt'), 'bb');
  await writeFile(path.join(cwd, 'a.txt'), 'a');
  await writeFile(path.join(cwd, '.hidden'), 'hidden');
  await writeFile(path.join(cwd, 'a-directory', 'nested.txt'), 'nested');

  client.send({ type: 'workspace/list', sessionId, path: '.', root: 'C:\\client-must-not-choose-this' });
  const result = await client.next('workspace/list/result');
  assert.equal(result.sessionId, sessionId);
  assert.equal(result.relativePath, '');
  assert.equal(result.truncated, false);
  assert.deepEqual(result.entries.map((entry) => entry.name), [
    'a-directory', 'z-directory', 'a.txt', 'b.txt',
  ]);
  assert.deepEqual(result.entries.map((entry) => entry.type), [
    'directory', 'directory', 'file', 'file',
  ]);
  for (const entry of result.entries) {
    assert.equal(typeof entry.size, 'number');
    assert.equal(Number.isNaN(Date.parse(entry.mtime)), false);
    assert.equal(path.isAbsolute(entry.relativePath), false);
  }
  assert.equal(result.entries[2].relativePath, 'a.txt');
  assert.equal(result.entries[2].size, 1);

  client.send({ type: 'workspace/list', sessionId, path: 'a-directory' });
  const nested = await client.next('workspace/list/result');
  assert.equal(nested.relativePath, 'a-directory');
  assert.deepEqual(nested.entries.map((entry) => entry.relativePath), ['a-directory/nested.txt']);

  client.send({ type: 'workspace/list', sessionId, includeDotfiles: true });
  const withDotfiles = await client.next('workspace/list/result');
  assert.equal(withDotfiles.entries.some((entry) => entry.name === '.hidden'), true);
  assert.equal(withDotfiles.entries.some((entry) => entry.name === '.hidden-directory'), true);
});

test('workspace/list caps results at 500 entries and reports truncation', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const many = path.join(cwd, 'many');
  await mkdir(many);
  await Promise.all(Array.from({ length: 505 }, (_, index) => (
    writeFile(path.join(many, `${String(index).padStart(3, '0')}.txt`), '')
  )));

  client.send({ type: 'workspace/list', sessionId, path: 'many' });
  const result = await client.next('workspace/list/result');
  assert.equal(result.entries.length, 500);
  assert.equal(result.truncated, true);
  assert.equal(result.entries[0].name, '000.txt');
  assert.equal(result.entries[499].name, '499.txt');
});

test('workspace paths reject traversal and absolute paths', async (t) => {
  const { client, sessionId } = await openWorkspace(t);
  for (const requestedPath of ['../outside.txt', 'folder/../../outside.txt', '..\\outside.txt']) {
    await expectError(client, 'workspace/read', sessionId, requestedPath, 'workspace_path_rejected');
  }
  for (const requestedPath of [path.resolve('outside.txt'), '/etc/passwd', 'C:\\Windows\\win.ini', '\\\\server\\share\\file.txt']) {
    await expectError(client, 'workspace/list', sessionId, requestedPath, 'workspace_path_rejected');
    await expectError(client, 'workspace/write', sessionId, requestedPath, 'workspace_path_rejected');
  }
  await expectError(client, 'workspace/write', sessionId, '../outside.txt', 'workspace_path_rejected');
  await expectError(client, 'workspace/read', sessionId, 'missing.txt', 'workspace_not_found');
});

test('workspace paths reject symlinks that escape the session cwd', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const outside = await temporaryDirectory(t, 'workspace-outside-');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  try {
    await symlink(outside, path.join(cwd, 'escape'), 'dir');
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      t.skip('Creating directory symlinks requires additional Windows privileges.');
      return;
    }
    throw error;
  }

  await expectError(client, 'workspace/list', sessionId, 'escape', 'workspace_path_rejected');
  await expectError(client, 'workspace/read', sessionId, 'escape/secret.txt', 'workspace_path_rejected');
  await expectError(client, 'workspace/write', sessionId, 'escape/new.txt', 'workspace_path_rejected');
  await expectError(client, 'workspace/write', sessionId, 'escape/new-directory/new.txt', 'workspace_path_rejected');
  await assert.rejects(stat(path.join(outside, 'new-directory')), { code: 'ENOENT' });
  client.send({ type: 'workspace/list', sessionId });
  const result = await client.next('workspace/list/result');
  assert.equal(result.entries.some((entry) => entry.name === 'escape'), false);
});

test('workspace/read returns UTF-8 text and base64 images and binary downloads', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const binary = Buffer.from([0x00, 0x01, 0x02, 0xff]);
  await writeFile(path.join(cwd, 'note.txt'), 'Hello, 世界');
  await writeFile(path.join(cwd, 'pixel.png'), image);
  await writeFile(path.join(cwd, 'data.bin'), binary);

  client.send({ type: 'workspace/read', sessionId, path: 'note.txt' });
  const text = await client.next('workspace/read/result');
  assert.deepEqual(text, {
    type: 'workspace/read/result',
    sessionId,
    relativePath: 'note.txt',
    name: 'note.txt',
    mime: 'text/plain',
    size: Buffer.byteLength('Hello, 世界'),
    text: 'Hello, 世界',
  });

  client.send({ type: 'workspace/read', sessionId, path: 'pixel.png' });
  const imageResult = await client.next('workspace/read/result');
  assert.equal(imageResult.relativePath, 'pixel.png');
  assert.equal(imageResult.name, 'pixel.png');
  assert.equal(imageResult.mime, 'image/png');
  assert.equal(imageResult.size, image.length);
  assert.equal(imageResult.base64, image.toString('base64'));
  assert.equal(imageResult.text, undefined);

  client.send({ type: 'workspace/read', sessionId, path: 'data.bin' });
  const binaryResult = await client.next('workspace/read/result');
  assert.equal(binaryResult.relativePath, 'data.bin');
  assert.equal(binaryResult.name, 'data.bin');
  assert.equal(binaryResult.mime, 'application/octet-stream');
  assert.equal(binaryResult.size, binary.length);
  assert.equal(binaryResult.base64, binary.toString('base64'));
});

test('workspace/write uploads text and binary files into nested project paths', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  const source = 'print("Hello, 世界")\n';
  client.send({
    type: 'workspace/write', sessionId, path: 'uploads/scripts/hello.py',
    base64: Buffer.from(source).toString('base64'),
  });
  const text = await client.next('workspace/write/result');
  assert.deepEqual(text, {
    type: 'workspace/write/result', sessionId, relativePath: 'uploads/scripts/hello.py',
    name: 'hello.py', mime: 'text/x-python', size: Buffer.byteLength(source),
  });
  assert.equal(await readFile(path.join(cwd, 'uploads', 'scripts', 'hello.py'), 'utf8'), source);

  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
  client.send({ type: 'workspace/write', sessionId, path: 'uploads/manual.pdf', base64: bytes.toString('base64') });
  const binary = await client.next('workspace/write/result');
  assert.equal(binary.mime, 'application/pdf');
  assert.deepEqual(await readFile(path.join(cwd, 'uploads', 'manual.pdf')), bytes);

  client.send({ type: 'workspace/write', sessionId, path: 'uploads/manual.pdf', base64: '' });
  assert.equal((await client.next('error')).code, 'workspace_exists');
  client.send({ type: 'workspace/write', sessionId, path: 'bad.txt', base64: 'not base64!' });
  assert.equal((await client.next('error')).code, 'invalid_request');
  client.send({ type: 'workspace/write', sessionId, path: 'large.bin', base64: Buffer.alloc(16 * MIB + 1).toString('base64') });
  assert.equal((await client.next('error')).code, 'workspace_file_too_large');
});

test('workspace/read enforces text, image, and binary size caps', async (t) => {
  const { client, cwd, sessionId } = await openWorkspace(t);
  await writeFile(path.join(cwd, 'large.txt'), Buffer.alloc(MIB + 1, 0x61));
  await writeFile(path.join(cwd, 'large.png'), Buffer.alloc(8 * MIB + 1));
  await writeFile(path.join(cwd, 'large.bin'), Buffer.alloc(16 * MIB + 1));

  for (const [name, limit] of [['large.txt', 1], ['large.png', 8], ['large.bin', 16]]) {
    client.send({ type: 'workspace/read', sessionId, path: name });
    const error = await client.next('error');
    assert.equal(error.code, 'workspace_file_too_large');
    assert.match(error.message, new RegExp(`must be ${limit} MiB or smaller`, 'u'));
  }
});

test('workspace requests require a live gateway session', async (t) => {
  const gateway = await startTestGateway(t);
  const client = await gateway.connect();
  await client.hello();
  const sessionId = randomUUID();
  for (const type of ['workspace/list', 'workspace/read', 'workspace/write']) {
    client.send({ type, sessionId, path: '' });
    const error = await client.next('error');
    assert.deepEqual(error, {
      type: 'error',
      code: 'invalid_session',
      message: 'Unknown or disposed session.',
    });
  }
});
