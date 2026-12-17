import { constants } from 'node:fs';
import { mkdir, open, realpath, readFile, readdir, stat, writeFile, link, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';

export const WORKSPACE_LIST_LIMIT = 500;
export const WORKSPACE_TEXT_LIMIT = 1024 * 1024;
export const WORKSPACE_IMAGE_LIMIT = 8 * 1024 * 1024;
export const WORKSPACE_BINARY_LIMIT = 16 * 1024 * 1024;
export const WORKSPACE_UPLOAD_LIMIT = WORKSPACE_BINARY_LIMIT;
const WORKSPACE_DOWNLOAD_CHUNK = 512 * 1024;
const WORKSPACE_DOWNLOAD_LIMIT = 512 * 1024 * 1024;
const APK_MIME = 'application/vnd.android.package-archive';

const TEXT_MIME = new Map(Object.entries({
  '.bat': 'text/plain',
  '.c': 'text/x-c',
  '.cc': 'text/x-c++',
  '.cfg': 'text/plain',
  '.conf': 'text/plain',
  '.cpp': 'text/x-c++',
  '.cs': 'text/x-csharp',
  '.css': 'text/css',
  '.csv': 'text/csv',
  '.go': 'text/x-go',
  '.h': 'text/x-c',
  '.hpp': 'text/x-c++',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ini': 'text/plain',
  '.java': 'text/x-java-source',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.jsx': 'text/javascript',
  '.kt': 'text/x-kotlin',
  '.kts': 'text/x-kotlin',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.mjs': 'text/javascript',
  '.php': 'text/x-php',
  '.properties': 'text/plain',
  '.ps1': 'text/plain',
  '.py': 'text/x-python',
  '.rb': 'text/x-ruby',
  '.rs': 'text/x-rust',
  '.sh': 'text/x-shellscript',
  '.sql': 'text/x-sql',
  '.swift': 'text/x-swift',
  '.toml': 'text/plain',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
}));

const IMAGE_MIME = new Map(Object.entries({
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}));

const BINARY_MIME = new Map(Object.entries({
  '.apk': APK_MIME,
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pdf': 'application/pdf',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
}));

const TEXT_FILENAMES = new Set([
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  'authors',
  'changelog',
  'contributing',
  'license',
  'notice',
  'readme',
]);

export class WorkspaceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new WorkspaceError(code, message);
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (
    relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  );
}

function normalizeInput(requestedPath) {
  if (requestedPath === undefined) return '';
  if (typeof requestedPath !== 'string' || requestedPath.includes('\0')) {
    fail('invalid_request', 'path must be a string without null bytes.');
  }
  if (path.isAbsolute(requestedPath) || path.win32.isAbsolute(requestedPath) || path.posix.isAbsolute(requestedPath)) {
    fail('workspace_path_rejected', 'Absolute workspace paths are not allowed.');
  }
  const parts = requestedPath.split(/[\\/]+/u);
  if (parts.includes('..')) {
    fail('workspace_path_rejected', 'Parent directory traversal is not allowed.');
  }
  return parts.filter((part) => part !== '' && part !== '.').join('/');
}

async function resolveWorkspace(cwd, requestedPath) {
  const relativePath = normalizeInput(requestedPath);
  let root;
  try {
    root = await realpath(cwd);
  } catch {
    fail('workspace_root_unavailable', 'The session workspace is unavailable.');
  }

  const candidate = path.resolve(root, ...relativePath.split('/').filter(Boolean));
  let target;
  try {
    target = await realpath(candidate);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      fail('workspace_not_found', 'The requested workspace path was not found.');
    }
    fail('workspace_path_rejected', 'The requested workspace path could not be resolved.');
  }
  if (!isWithin(root, target)) {
    fail('workspace_path_rejected', 'The requested path leaves the session workspace.');
  }
  return { root, target, relativePath };
}

function mimeFor(name) {
  const extension = path.extname(name).toLowerCase();
  return TEXT_MIME.get(extension) ?? IMAGE_MIME.get(extension) ?? BINARY_MIME.get(extension)
    ?? 'application/octet-stream';
}

function isTextFile(name, mime) {
  return TEXT_FILENAMES.has(name.toLowerCase())
    || mime.startsWith('text/')
    || mime === 'application/json'
    || mime === 'application/xml'
    || mime === 'application/yaml';
}

function fileRevision(stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(':');
}

function compareNames(left, right) {
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
}

export async function listWorkspace(cwd, requestedPath, { includeDotfiles = false } = {}) {
  const { root, target, relativePath } = await resolveWorkspace(cwd, requestedPath);
  let targetStat;
  try {
    targetStat = await stat(target);
  } catch {
    fail('workspace_list_failed', 'The requested workspace directory could not be read.');
  }
  if (!targetStat.isDirectory()) {
    fail('workspace_not_directory', 'The requested workspace path is not a directory.');
  }

  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch {
    fail('workspace_list_failed', 'The requested workspace directory could not be read.');
  }

  const visible = includeDotfiles ? dirents : dirents.filter((entry) => !entry.name.startsWith('.'));
  const entries = await Promise.all(visible.map(async (entry) => {
    let resolved;
    let stats;
    try {
      resolved = await realpath(path.join(target, entry.name));
      if (!isWithin(root, resolved)) return undefined;
      stats = await stat(resolved);
    } catch {
      return undefined;
    }
    if (!stats.isDirectory() && !stats.isFile()) return undefined;
    return {
      name: entry.name,
      relativePath: relativePath === '' ? entry.name : `${relativePath}/${entry.name}`,
      type: stats.isDirectory() ? 'directory' : 'file',
      size: stats.size,
      mtime: stats.mtime.toISOString(),
    };
  }));

  const sorted = entries.filter((entry) => entry !== undefined).sort((left, right) => {
    if (left.type !== right.type) return left.type === 'directory' ? -1 : 1;
    return compareNames(left, right);
  });
  return {
    relativePath,
    entries: sorted.slice(0, WORKSPACE_LIST_LIMIT),
    truncated: sorted.length > WORKSPACE_LIST_LIMIT,
  };
}

export async function readWorkspace(cwd, requestedPath, streamLarge = false, previewImage = false) {
  const { target, relativePath } = await resolveWorkspace(cwd, requestedPath);
  let stats;
  try {
    stats = await stat(target);
  } catch {
    fail('workspace_read_failed', 'The requested workspace file could not be read.');
  }
  if (!stats.isFile()) {
    fail('workspace_not_file', 'The requested workspace path is not a file.');
  }

  const name = path.basename(relativePath);
  const mime = mimeFor(name);
  if (previewImage) {
    if (!mime.startsWith('image/')) fail('workspace_not_image', 'An image is required.');
    return { relativePath, name, mime, size: stats.size, downloadRevision: fileRevision(stats) };
  }
  if (mime === APK_MIME) {
    return { relativePath, name, mime, size: stats.size, downloadRevision: fileRevision(stats) };
  }
  const text = isTextFile(name, mime);
  const image = mime.startsWith('image/');
  const limit = text ? WORKSPACE_TEXT_LIMIT : image ? WORKSPACE_IMAGE_LIMIT : WORKSPACE_BINARY_LIMIT;
  if (streamLarge && stats.size > limit && stats.size <= WORKSPACE_DOWNLOAD_LIMIT) {
    return { relativePath, name, mime, size: stats.size, downloadRevision: fileRevision(stats) };
  }
  if (stats.size > limit) {
    const kind = text ? 'Text' : image ? 'Image' : 'Binary';
    fail('workspace_file_too_large', `${kind} files must be ${limit / (1024 * 1024)} MiB or smaller.`);
  }

  let contents;
  try {
    contents = await readFile(target);
  } catch {
    fail('workspace_read_failed', 'The requested workspace file could not be read.');
  }
  const result = { relativePath, name, mime, size: stats.size };
  if (text) return { ...result, text: contents.toString('utf8') };
  return { ...result, base64: contents.toString('base64') };
}

export async function readWorkspaceDownload(cwd, requestedPath, offset, revision, maxBytes = WORKSPACE_DOWNLOAD_CHUNK) {
  if (!Number.isSafeInteger(offset) || offset < 0 || typeof revision !== 'string' || revision.length > 200) {
    fail('invalid_request', 'Invalid file download range.');
  }
  const { target } = await resolveWorkspace(cwd, requestedPath);

  let file;
  try {
    file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stats = await file.stat();
    if (!stats.isFile()) fail('workspace_not_file', 'The requested workspace path is not a file.');
    if (fileRevision(stats) !== revision) fail('workspace_file_changed', 'The file changed. Open it again to download the new version.');
    if (stats.size > WORKSPACE_DOWNLOAD_LIMIT) fail('workspace_file_too_large', 'Downloads support files up to 512 MiB.');
    if (offset > stats.size) fail('invalid_request', 'The download offset exceeds the file size.');
    const buffer = Buffer.allocUnsafe(Math.min(WORKSPACE_DOWNLOAD_CHUNK, maxBytes, stats.size - offset));
    const { bytesRead } = buffer.length ? await file.read(buffer, 0, buffer.length, offset) : { bytesRead: 0 };
    if ((buffer.length && !bytesRead) || fileRevision(await file.stat()) !== revision) {
      fail('workspace_file_changed', 'The file changed. Open it again to download the new version.');
    }
    return { offset, base64: buffer.subarray(0, bytesRead).toString('base64') };
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    fail('workspace_read_failed', 'The requested workspace file could not be read.');
  } finally {
    await file?.close();
  }
}

export async function writeWorkspace(cwd, requestedPath, base64) {
  const relativePath = normalizeInput(requestedPath);
  if (!relativePath) fail('invalid_request', 'An upload filename is required.');
  if (typeof base64 !== 'string') fail('invalid_request', 'base64 must contain a valid uploaded file.');
  if (base64.length > Math.ceil(WORKSPACE_UPLOAD_LIMIT / 3) * 4 + 4) {
    fail('workspace_file_too_large', 'Uploaded files must be 16 MiB or smaller.');
  }
  const contents = Buffer.from(base64, 'base64');
  if (contents.toString('base64') !== base64) {
    fail('invalid_request', 'base64 must contain a valid uploaded file.');
  }
  if (contents.length > WORKSPACE_UPLOAD_LIMIT) {
    fail('workspace_file_too_large', 'Uploaded files must be 16 MiB or smaller.');
  }
  const target = await uploadTarget(cwd, relativePath);
  try {
    await writeFile(target, contents, { flag: 'wx' });
  } catch (error) {
    if (error?.code === 'EEXIST') fail('workspace_exists', 'A file already exists at the upload path.');
    fail('workspace_write_failed', 'The uploaded file could not be written.');
  }
  return { relativePath, name: path.basename(relativePath), mime: mimeFor(relativePath), size: contents.length };
}

async function uploadTarget(cwd, relativePath) {
  if (!relativePath || relativePath.split('/').some(part => part.includes(':'))) {
    fail('workspace_path_rejected', 'Invalid upload path.');
  }
  let root;
  try {
    root = await realpath(cwd);
  } catch {
    fail('workspace_root_unavailable', 'The session workspace is unavailable.');
  }
  const target = path.resolve(root, ...relativePath.split('/'));
  const parent = path.dirname(target);
  let existingAncestor = parent;
  let resolvedAncestor;
  while (resolvedAncestor === undefined) {
    try {
      resolvedAncestor = await realpath(existingAncestor);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        fail('workspace_write_failed', 'The upload directory could not be resolved.');
      }
      if (existingAncestor === root || !isWithin(root, existingAncestor)) {
        fail('workspace_write_failed', 'The upload directory could not be resolved.');
      }
      existingAncestor = path.dirname(existingAncestor);
    }
  }
  if (!isWithin(root, resolvedAncestor)) {
    fail('workspace_path_rejected', 'The upload path leaves the session workspace.');
  }
  try {
    await mkdir(parent, { recursive: true });
  } catch {
    fail('workspace_write_failed', 'The upload directory could not be created.');
  }

  let resolvedParent;
  try {
    resolvedParent = await realpath(parent);
  } catch {
    fail('workspace_write_failed', 'The upload directory could not be resolved.');
  }
  if (!isWithin(root, resolvedParent)) {
    fail('workspace_path_rejected', 'The upload path leaves the session workspace.');
  }

  try {
    const resolvedTarget = await realpath(target);
    if (!isWithin(root, resolvedTarget)) {
      fail('workspace_path_rejected', 'The upload path leaves the session workspace.');
    }
    fail('workspace_exists', 'The upload path already exists.');
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    if (error?.code !== 'ENOENT') {
      fail('workspace_write_failed', 'The upload destination could not be checked.');
    }
  }

  return path.join(resolvedParent, path.basename(target));
}

// One bounded, resumable transfer per session. No partial content at the final
// filename. A lost acknowledgement may be retried, even after publication.
export class WorkspaceUpload {
  #current;
  #timer;
  #queue = Promise.resolve();

  #serialize(work) {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  close() { return this.#serialize(() => this.#discard()); }

  async #discard() {
    clearTimeout(this.#timer);
    const item = this.#current;
    this.#current = undefined;
    if (item?.handle) await item.handle.close().catch(() => {});
    if (item?.temp) await unlink(item.temp).catch(() => {});
  }

  write(cwd, message) {
    return this.#serialize(async () => {
      const { transferId, size, offset, base64 } = message;
      const relativePath = normalizeInput(message.path);
      const block = 192 * 1024;
      if (!relativePath || !Number.isSafeInteger(size) || size < 1 || size > 128 * 1024 * 1024 ||
          !Number.isSafeInteger(offset) || offset < 0 || offset >= size || offset % block ||
          typeof base64 !== 'string' || base64.length > block * 4 / 3) {
        fail('invalid_request', 'Invalid upload range.');
      }
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length !== Math.min(block, size - offset) || bytes.toString('base64') !== base64) {
        fail('invalid_request', 'Invalid upload block.');
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      let item = this.#current;
      if (!item || item.id !== transferId) {
        if (offset) fail('upload_gap', 'Restart the interrupted upload.');
        if (item && !item.complete) fail('upload_busy', 'Another upload is in progress.');
        const target = await uploadTarget(cwd, relativePath);
        const temp = path.join(path.dirname(target), '.singula-' + randomUUID() + '.part');
        const handle = await open(temp, 'wx', 0o600);
        item = { id: transferId, relativePath, size, target, temp, handle, hashes: new Map(), next: 0 };
        this.#current = item;
      }
      if (item.relativePath !== relativePath || item.size !== size || offset > item.next ||
          (offset < item.next && item.hashes.get(offset) !== digest)) {
        fail('upload_gap', 'Upload block does not match the current file.');
      }
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => { void this.cancel(transferId); }, 180_000);
      this.#timer.unref();
      if (offset === item.next) {
        try {
          await item.handle.writeFile(bytes);
          if (offset + bytes.length === size) {
            await item.handle.sync();
            if ((await item.handle.stat()).size !== size) throw new Error('Size mismatch');
            await item.handle.close();
            item.handle = null;
            if (await uploadTarget(cwd, relativePath) !== item.target) fail('workspace_path_rejected', 'Destination changed.');
            // A hard link atomically publishes without replacing a concurrent writer.
            await link(item.temp, item.target);
            item.complete = true;
            await unlink(item.temp).catch(() => {});
            item.temp = null;
          }
          item.hashes.set(offset, digest);
          item.next += bytes.length;
        } catch (error) {
          await this.#discard();
          if (error?.code === 'EEXIST') fail('workspace_exists', 'The upload path already exists.');
          throw error;
        }
      }
      return { offset, next: offset + bytes.length, digest, relativePath };
    });
  }

  cancel(id) {
    return this.#serialize(() => this.#current?.id === id && !this.#current.complete ? this.#discard() : undefined);
  }
}
