import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { clean, projectKey } from './continuity.js';

const run = promisify(execFile);
const validName = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,159}$/u.test(value);
const page = /^(?:decisions|gotchas|procedures|_rules)\/[\p{L}\p{N}_./ -]{1,180}\.md$/u;
const sessionPage = /^sessions\/[\w-]{1,160}\.md$/u;
const targetName = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,159}$/u.test(value)
  && value === value.trim() && !value.includes('..');

// Use only bounded search terms, never the complete transcript, injected
// workspace note, code blocks or attachment bodies as CLI arguments.
function terms(text) {
  const question = clean(text.slice(0, 4096)).replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|https?:\/\/\S+|\[redacted\]/giu, ' ');
  const tokens = question.match(/[\p{Script=Han}]{2,12}|[\p{L}\p{N}_-]{3,48}/gu) ?? [];
  return [...new Set(tokens.filter(t => !/^(?:and|or|not|the|this|that|please|continue|继续|好的|帮我|可以|好呀|试试)$/iu.test(t)
    && !/[\w-]{25,}/u.test(t)))].slice(0, 10).join(' ').slice(0, 180);
}

async function invoke(config, args, signal) {
  const { stdout } = await run(config.executable, [
    '--data-dir', config.dataDir, '--config', path.join(config.dataDir, 'config.toml'),
    ...args,
  ], { cwd: config.dataDir, windowsHide: true, shell: false, signal, timeout: 1200, maxBuffer: 256 * 1024 });
  return JSON.parse(stdout);
}

const search = (config, request, signal) => invoke(config, ['call', 'memory_query', JSON.stringify(request)], signal);

export function loadAiMemory(file) {
  try {
    const memory = new AiMemory(JSON.parse(readFileSync(file, 'utf8')));
    memory.file = path.resolve(file);
    return memory;
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('Invalid local ai-memory settings. Retrieval disabled.');
    return undefined;
  }
}

export class AiMemory {
  constructor(config, query = search) {
    if (!path.isAbsolute(config.executable) || !path.isAbsolute(config.dataDir)) throw new Error('Absolute paths required');
    this.config = config;
    this.query = query;
    this.folders = new Map();
    const scopes = new Set();
    for (const { cwd, workspace, project } of config.folders) {
      const name = workspace + '/' + project;
      if (!path.isAbsolute(cwd) || !validName(workspace) || !validName(project) || scopes.has(name)) {
        throw new Error('Invalid or duplicate memory scope');
      }
      const key = projectKey(cwd);
      if (this.folders.has(key)) throw new Error('Multiple memory scopes for one directory');
      scopes.add(name);
      this.folders.set(key, { workspace, project });
    }
  }

  scope(cwd) {
    try { return this.folders.get(projectKey(realpathSync.native(cwd))); }
    catch { return undefined; }
  }

  // OAR forwards this on open and resume. Only the tool schemas are visible
  // at startup. No project names, page excerpts or credentials in the schema.
  serverFor(cwd) {
    if (!this.file || !this.scope(cwd)) return undefined;
    return { name: 'singula_memory', command: process.execPath,
      args: [fileURLToPath(new URL('./project-memory-mcp.js', import.meta.url)), this.file, cwd] };
  }

  async findProjects(cwd, keyword, signal) {
    const origin = this.scope(cwd);
    if (!origin || typeof keyword !== 'string' || !keyword.trim() || keyword.length > 100) throw new Error('Invalid filter');
    const rows = await invoke(this.config, ['list-projects', '--workspace', origin.workspace, '--json'], signal);
    const needle = keyword.trim().toLowerCase();
    const projects = [];
    for (const row of rows) {
      const name = row.project_name;
      if (row.workspace_name !== origin.workspace || !targetName(name) || name === origin.project || !row.page_count) continue;
      if (name.toLowerCase().includes(needle)) projects.push(name);
      if (projects.length === 12) break;
    }
    return { projects };
  }

  async searchOther(cwd, project, text, includeSessions, signal) {
    const origin = this.scope(cwd);
    if (!origin || !targetName(project) || origin.project.toLowerCase() === project.toLowerCase() ||
        typeof text !== 'string' || text.length > 240 || typeof includeSessions !== 'boolean') {
      throw new Error('Invalid project search');
    }
    const query = terms(text);
    if (!query) throw new Error('Missing search terms');
    const result = await this.#lookup({ workspace: origin.workspace, project }, query, signal, includeSessions);
    return { project, status: result.status, pages: result.pages.map(({ path, excerpt }) => ({ path, excerpt })) };
  }

  async retrieve(cwd, text, signal) {
    const scope = this.scope(cwd);
    if (!scope) return { status: 'unbound', pages: [] };
    const query = terms(text);
    if (!query) return { status: 'skipped', pages: [] };
    return this.#lookup(scope, query, signal, false);
  }

  async #lookup(scope, query, signal, includeSessions) {
    // Explicit project + workspace. Never rely on current-project routing.
    // The service can also return global_scope_hits, profiles and raw_hits.
    // Admit only project hits in maintained namespaces, with a tier filter.
    const filters = [{ tier: 'semantic' }, { tier: 'procedural' }];
    if (includeSessions) filters.push({ path_prefix: 'sessions/' });
    const replies = await Promise.allSettled(filters.map(filter =>
      this.query(this.config, { ...scope, query, ...filter, limit: 6, answer: false }, signal)));
    const found = new Map();
    let successful = 0;
    for (const [index, reply] of replies.entries()) {
      if (reply.status !== 'fulfilled' || !Array.isArray(reply.value?.hits)) continue;
      successful++;
      const allowed = filters[index].path_prefix ? sessionPage : page;
      for (const hit of reply.value.hits) {
        if (!hit || typeof hit.path !== 'string' || !allowed.test(hit.path) || hit.path.includes('..')
            || typeof hit.snippet !== 'string' || (hit.project != null && hit.project !== scope.project)
            || (hit.workspace != null && hit.workspace !== scope.workspace)
            || (hit.scope != null && hit.scope !== 'project') || found.has(hit.path)) continue;
        const excerpt = clean(hit.snippet.replace(/<\/?(?:b|mark|em)>/giu, '')).slice(0, 700);
        if (excerpt) found.set(hit.path, { path: hit.path, excerpt, rank: Number(hit.rank) || 0 });
      }
    }
    const pages = [...found.values()].sort((a, b) =>
      Number(sessionPage.test(a.path)) - Number(sessionPage.test(b.path)) || a.rank - b.rank).slice(0, 3);
    const missing = replies.every(r => r.status === 'rejected' &&
      /project '[^']+' not found in workspace/u.test(r.reason?.stderr ?? ''));
    return { status: pages.length ? 'matched' : missing ? 'missing' : successful === filters.length ? 'empty' : 'offline', pages };
  }
}
