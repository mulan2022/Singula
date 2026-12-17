import { randomUUID } from 'node:crypto';

// Inline tool results can have no file on disk. Keep bounded, session-owned
// bytes in RAM and send only an opaque handle to clients supporting lazy images.
export class ToolImages {
  #entries = new Map();
  #size = 0;
  constructor(budget = 48 * 1024 * 1024) { this.budget = budget; }

  defer(sessionId, event) {
    if (event.kind !== 'tool_call_ended' || !Array.isArray(event.content) ||
        !event.content.some(part => part?.type === 'image')) return event;
    const content = event.content.map(part => {
      if (part?.type !== 'image') return part;
      const imageId = randomUUID();
      const { mediaType, data } = part;
      if (typeof data !== 'string' || data.length > 24 * 1024 * 1024 ||
          !/^image\/(?:jpe?g|png|gif|webp|avif|bmp|svg\+xml|x-icon)$/iu.test(mediaType)) {
        return { type: 'image_ref', imageId, mediaType: 'image/png', size: 0 };
      }
      const bytes = Buffer.from(data, 'base64');
      this.#entries.set(imageId, { sessionId, bytes });
      this.#size += bytes.length;
      while (this.#size > this.budget || this.#entries.size > 128) this.#remove(this.#entries.keys().next().value);
      return { type: 'image_ref', imageId, mediaType, size: bytes.length };
    });
    return { ...event, content };
  }

  #remove(id) {
    this.#size -= this.#entries.get(id).bytes.length;
    this.#entries.delete(id);
  }

  release(sessionId) {
    for (const [id, entry] of this.#entries) if (entry.sessionId === sessionId) this.#remove(id);
  }

  read(sessionId, id, offset, limit) {
    const entry = this.#entries.get(id);
    if (!entry || entry.sessionId !== sessionId || !Number.isSafeInteger(offset) || offset < 0 || offset >= entry.bytes.length) {
      throw Error('Tool image unavailable.');
    }
    this.#entries.delete(id);
    this.#entries.set(id, entry);
    return { offset, base64: entry.bytes.subarray(offset, offset + Math.min(limit, 192 * 1024)).toString('base64') };
  }
}

