import { createHash } from 'node:crypto';

const hash = text => createHash('sha256').update(text).digest('hex');
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const MAX_BODY = 20 * 1024 * 1024;

// One cache per authenticated connection. Scope references to the local API
// key too. Eviction is safe: missing blocks are requested before any fetch.
export class ModelBlocks {
  #cache = new Map();
  #size = 0;
  #timer;

  clear() {
    clearTimeout(this.#timer);
    this.#cache.clear();
    this.#size = 0;
  }

  assemble(key, delta) {
    const { checksum, hashes, chunks } = delta ?? {};
    if (!isHash(checksum) || !Array.isArray(hashes) || !hashes.length ||
        hashes.length > 8192 || !hashes.every(isHash) ||
        !Array.isArray(chunks) || chunks.length > hashes.length) return null;
    const scope = hash(key);
    const wanted = new Set(hashes);
    const incoming = new Map();
    let received = 0;
    for (const text of chunks) {
      if (typeof text !== 'string' || !text || text.length > 96 * 1024) return null;
      const bytes = Buffer.byteLength(text);
      received += bytes;
      if (received > MAX_BODY) return null;
      const id = hash(text);
      if (!wanted.has(id) || incoming.has(id)) return null;
      incoming.set(id, { text, bytes });
    }
    const missing = [];
    // Refresh every referenced block, even on a partial upload.
    for (const id of wanted) {
      const ref = scope + id;
      const cached = this.#cache.get(ref);
      const block = cached ?? incoming.get(id);
      if (!block) { missing.push(id); continue; }
      if (cached) this.#cache.delete(ref);
      else this.#size += block.bytes;
      this.#cache.set(ref, block);
    }
    while (this.#size > MAX_BODY * 2 || this.#cache.size > 16384) {
      const first = this.#cache.keys().next().value;
      this.#size -= this.#cache.get(first).bytes;
      this.#cache.delete(first);
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.clear(), 15 * 60_000);
    this.#timer.unref();
    if (missing.length) return { missing };
    let size = 0;
    const pieces = [];
    for (const id of hashes) {
      const block = this.#cache.get(scope + id);
      if (!block || (size += block.bytes) > MAX_BODY) return null;
      pieces.push(block.text);
    }
    const body = pieces.join('');
    return hash(body) === checksum ? { body } : null;
  }
}
