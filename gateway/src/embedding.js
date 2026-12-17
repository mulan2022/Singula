import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const configPath = new URL('../.local/embedding.json', import.meta.url);
const script = fileURLToPath(new URL('./embedding.py', import.meta.url));
const pipeline = 'embeddinggemma-2/768/mean-search-v1';

function valid(kind, items) {
  if (!Array.isArray(items)) return false;
  if (kind === 'ready') return !items.length;
  if (kind === 'image') return items.length === 1 && typeof items[0] === 'string' &&
    items[0].length <= 1000000 && /^\/9j\/[a-z0-9+/]+=*$/i.test(items[0]);
  return (kind === 'query' || kind === 'text') && items.length > 0 &&
    items.length <= (kind === 'query' ? 1 : 4) &&
    items.every(x => typeof x === 'string' && x.trim() && x.length <= 900);
}

// One lazily started, serial worker per Gateway. Never forward to a remote API.
export class Embeddings {
  #worker;
  #current;
  #pending = [];
  #timer;
  #config;

  constructor(config) { this.#config = config; }

  request(owner, { requestId, kind, items }, send) {
    const reply = vectors => send({ type: 'embedding/result', requestId, pipeline, vectors });
    if (!valid(kind, items) || this.#pending.length >= 6) { reply(null); return; }
    const task = { owner, requestId, kind, items, reply };
    if (kind === 'query') this.#pending.unshift(task);
    else this.#pending.push(task);
    this.#pump();
  }

  cancel(owner, id) {
    this.#pending = this.#pending.filter(job => job.owner !== owner || (id && job.requestId !== id));
    if (this.#current?.owner === owner && (!id || this.#current.requestId === id)) {
      this.#current.reply = () => {};
    }
  }

  close() {
    clearTimeout(this.#timer);
    const child = this.#worker;
    this.#worker = undefined;
    child?.kill();
    const jobs = [this.#current, ...this.#pending];
    this.#current = undefined;
    this.#pending = [];
    for (const job of jobs) job?.reply(null);
  }

  #start() {
    const { python, model, torchDir } = this.#config ?? JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!python || !model) throw Error('Not configured');
    const child = spawn(python, ['-PBu', '-X', 'utf8', script, model, ...(torchDir ? [torchDir] : [])], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONUTF8: '1' },
    });
    this.#worker = child;
    const failed = () => { if (child === this.#worker) this.close(); };
    child.on('exit', failed);
    child.on('error', failed);
    child.stdin.on('error', failed);
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.#worker !== child || !this.#current) return;
      let vectors;
      try { vectors = JSON.parse(line); } catch { failed(); return; }
      const job = this.#current;
      this.#current = undefined;
      job.reply(vectors);
      this.#pump();
    });
  }

  #pump() {
    if (this.#current) return;
    clearTimeout(this.#timer);
    const job = this.#pending.shift();
    this.#timer = setTimeout(() => this.close(), job ? 150_000 : 900_000);
    this.#timer.unref();
    if (!job) return;
    this.#current = job;
    try {
      if (!this.#worker) this.#start();
      this.#worker.stdin.write(JSON.stringify({ kind: job.kind, items: job.items }) + '\n');
    } catch { this.close(); }
  }
}
