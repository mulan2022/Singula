import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { WorkspaceError } from './workspace.js';

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 64 * 1024;
const MAX_STATUS_FILES = 200;
const MAX_NESTED_REPOS = 16;
const GIT_TIMEOUT_MS = 10_000;

async function runGit(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 4 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      encoding: 'utf8',
    });
    return stdout;
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
    if (/not a git repository/iu.test(stderr)) {
      throw new WorkspaceError('git_not_repo', 'This directory is not a Git repository.');
    }
    if (error?.code === 'ENOENT') {
      throw new WorkspaceError('git_unavailable', 'Git is not installed on the host.');
    }
    throw new WorkspaceError('git_failed', 'Git command failed in this workspace.');
  }
}

function sanitizeRelativePath(input) {
  if (input === undefined || input === '') return '';
  if (typeof input !== 'string') {
    throw new WorkspaceError('invalid_request', 'path must be a string.');
  }
  const normalized = input.replace(/\\/gu, '/').trim().replace(/^\.\//u, '');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized) || normalized.startsWith('-')) {
    throw new WorkspaceError('invalid_path', 'Invalid workspace file path.');
  }
  if (normalized.split('/').some((part) => !part || part === '..')) {
    throw new WorkspaceError('invalid_path', 'Invalid workspace file path.');
  }
  return normalized;
}

function unquoteGitPath(raw) {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function normalizeStatusCode(indexStatus, worktreeStatus) {
  if (indexStatus === '?' && worktreeStatus === '?') return '?';
  if (indexStatus === 'U' || worktreeStatus === 'U') return 'U';
  const code = worktreeStatus !== ' ' ? worktreeStatus : indexStatus;
  if (code === 'A' || code === 'D' || code === 'R' || code === 'M') return code;
  return 'M';
}

async function findNestedGitRepos(workspaceRoot) {
  let entries;
  try {
    entries = await readdir(workspaceRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name));
  const repos = [];
  for (const entry of candidates) {
    if (repos.length >= MAX_NESTED_REPOS) break;
    const dir = path.join(workspaceRoot, entry.name);
    const gitMarker = await stat(path.join(dir, '.git')).catch(() => null);
    if (gitMarker) {
      repos.push({ name: entry.name, dir });
    }
  }
  return repos;
}

async function getSingleRepoStatus(repoRoot) {
  const output = await runGit(repoRoot, ['status', '--porcelain=v1', '-b', '-uall']);
  const lines = output.split(/\r?\n/u).filter((line) => line.length > 0);
  let branch = '';
  const files = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const head = line.slice(3).trim();
      branch = head.replace(/^No commits yet on /u, '').split('...')[0].trim();
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let filePath = line.slice(3);
    const arrow = filePath.indexOf(' -> ');
    if (arrow !== -1) {
      filePath = filePath.slice(arrow + 4);
    }
    files.push({
      path: unquoteGitPath(filePath),
      status: normalizeStatusCode(x, y),
      staged: x !== ' ' && x !== '?',
    });
  }

  return { branch, files };
}

export async function getGitStatus(workspaceRoot) {
  try {
    const { branch, files } = await getSingleRepoStatus(workspaceRoot);
    return {
      branch,
      files: files.slice(0, MAX_STATUS_FILES),
      truncated: files.length > MAX_STATUS_FILES,
    };
  } catch (error) {
    if (!(error instanceof WorkspaceError) || error.code !== 'git_not_repo') {
      throw error;
    }
    const nested = await findNestedGitRepos(workspaceRoot);
    if (nested.length === 0) throw error;

    const branchParts = [];
    const allFiles = [];
    for (const repo of nested) {
      const result = await getSingleRepoStatus(repo.dir).catch(() => null);
      if (!result) continue;
      branchParts.push(result.branch ? `${repo.name} (${result.branch})` : repo.name);
      for (const file of result.files) {
        allFiles.push({
          ...file,
          path: `${repo.name}/${file.path}`,
        });
      }
    }
    return {
      branch: branchParts.join(' · '),
      files: allFiles.slice(0, MAX_STATUS_FILES),
      truncated: allFiles.length > MAX_STATUS_FILES,
    };
  }
}

async function getSingleRepoDiff(repoRoot, target) {
  const pathArgs = target ? ['--', target] : [];
  let diff = '';
  try {
    diff = await runGit(repoRoot, ['diff', '--no-color', 'HEAD', ...pathArgs]);
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'git_not_repo') {
      throw error;
    }
    // Initial repo without HEAD commit: fall back to unstaged/staged diff.
    diff = await runGit(repoRoot, ['diff', '--no-color', ...pathArgs]);
  }

  if (!diff.trim() && target) {
    const statusLine = await runGit(repoRoot, ['status', '--porcelain=v1', '--', target]);
    if (statusLine.startsWith('?? ')) {
      const fullPath = path.resolve(repoRoot, target);
      const rootWithSep = repoRoot.endsWith(path.sep) ? repoRoot : repoRoot + path.sep;
      if (fullPath.startsWith(rootWithSep)) {
        const info = await stat(fullPath).catch(() => null);
        if (info?.isFile() && info.size <= MAX_UNTRACKED_PREVIEW_BYTES) {
          const content = await readFile(fullPath, 'utf8').catch(() => '');
          const lines = content.split(/\r?\n/u);
          diff = [
            `diff --git a/${target} b/${target}`,
            'new file mode 100644',
            '--- /dev/null',
            `+++ b/${target}`,
            `@@ -0,0 +1,${lines.length} @@`,
            ...lines.map((line) => `+${line}`),
          ].join('\n');
        }
      }
    }
  }
  return diff;
}

export async function getGitDiff(workspaceRoot, relativePath = '') {
  const target = sanitizeRelativePath(relativePath);
  let diff = '';
  try {
    diff = await getSingleRepoDiff(workspaceRoot, target);
  } catch (error) {
    if (!(error instanceof WorkspaceError) || error.code !== 'git_not_repo') {
      throw error;
    }
    const nested = await findNestedGitRepos(workspaceRoot);
    if (nested.length === 0) throw error;

    if (target) {
      const slash = target.indexOf('/');
      const repoName = slash > 0 ? target.slice(0, slash) : target;
      const subPath = slash > 0 ? target.slice(slash + 1) : '';
      const matched = nested.find((repo) => repo.name === repoName);
      if (!matched) {
        throw new WorkspaceError('invalid_path', 'The requested file is not in a detected Git repository.');
      }
      diff = await getSingleRepoDiff(matched.dir, subPath);
    } else {
      const chunks = [];
      for (const repo of nested) {
        const chunk = await getSingleRepoDiff(repo.dir, '').catch(() => '');
        if (chunk.trim()) chunks.push(chunk);
      }
      diff = chunks.join('\n');
    }
  }

  const truncated = Buffer.byteLength(diff, 'utf8') > MAX_DIFF_BYTES;
  const bounded = truncated ? diff.slice(0, MAX_DIFF_BYTES) : diff;
  return {
    path: target,
    diff: bounded,
    truncated,
  };
}
