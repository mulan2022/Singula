import { ModelBlocks, MAX_BODY } from './model-blocks.js';
const MAX_RESPONSE = 32 * 1024 * 1024;
const routes = new Map([['models', '/models'], ['chat', '/chat/completions'], ['image', '/images/generations']]);
const base = 'http://127.0.0.1:8317/v1';

// The paired phone may request one text-to-image generation, never a URL or file upload.
function imageBody(body) {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 128 * 1024) return;
  try {
    const { model, prompt } = JSON.parse(body);
    if (typeof model === 'string' && /^[a-z0-9._-]{1,48}\/[a-z0-9._-]{1,128}$/i.test(model) &&
        typeof prompt === 'string' && prompt.trim() && prompt.length <= 32000) {
      // Nano Banana 3 is catalogued for multimodal chat, not /images/generations.
      if (model === 'antigravity/gemini-nano-banana-3') {
        return { route: 'chat', body: JSON.stringify({ model, stream: false,
          messages: [{ role: 'user', content: 'Generate an image. ' + prompt }] }) };
      }
      return { route: 'image', body: JSON.stringify({ model, prompt, n: 1, response_format: 'b64_json' }) };
    }
  } catch { /* Reject malformed JSON without echoing the prompt. */ }
}

// One per authenticated socket. Never accept an upstream URL, raw headers or a
// redirect from a client. Model traffic must never enter session broadcasts.
export class ModelApi {
  #pending = new Map();
  #blocks = new ModelBlocks();
  #dispatched = new Set();
  #closed = false;

  constructor(send, request = fetch, streams) {
    this.send = send;
    this.request = request;
    this.streams = streams;
  }

  close() {
    this.#closed = true;
    this.streams?.detach(this.send);
    for (const { controller, retained } of this.#pending.values()) {
      if (!retained) controller.abort();
    }
    this.#pending.clear();
    this.#blocks.clear();
    this.#dispatched.clear();
  }

  async handle({ type, requestId, operation, key, body, delta, resumeToken, after }) {
    if (this.#closed) return;
    if (type === 'model/resume' || type === 'model/ack' || (type === 'model/cancel' && resumeToken)) {
      this.streams?.control({ type, requestId, resumeToken, after }, this.send);
      return;
    }
    if (type === 'model/cancel') {
      const active = this.#pending.get(requestId);
      if (active && !active.retained) active.controller.abort();
      return;
    }
    let send = (fields) => {
      if (!this.#closed) this.send({ type: 'model/reply', requestId, ...fields });
    };
    if (this.#pending.has(requestId) || this.#dispatched.has(requestId)) return;
    if (!routes.has(operation) || typeof key !== 'string' || !/^sk-local-[a-f0-9]{48}$/.test(key) ||
        (delta !== undefined && (operation !== 'chat' || body !== undefined)) ||
        (operation === 'models' && body !== undefined)) {
      send({ kind: 'error', code: 'invalid' });
      return;
    }
    if (this.#pending.size >= 6) {
      send({ kind: 'error', code: 'busy' });
      return;
    }
    if (delta !== undefined) {
      const assembled = this.#blocks.assemble(key, delta);
      if (assembled?.missing) {
        send({ kind: 'missing', ids: assembled.missing });
        return;
      }
      body = assembled?.body;
    }
    let route = operation;
    if (operation === 'image') {
      const image = imageBody(body);
      body = image?.body;
      route = image?.route;
    }
    if (operation !== 'models' && (typeof body !== 'string' || !body || Buffer.byteLength(body) > MAX_BODY)) {
      send({ kind: 'error', code: 'invalid' });
      return;
    }
    this.#dispatched.add(requestId);
    if (this.#dispatched.size > 2048) this.#dispatched.delete(this.#dispatched.values().next().value);
    const controller = new AbortController();
    const retained = !!this.streams && operation !== 'models' && resumeToken !== undefined;
    if (retained) {
      send = this.streams.open(requestId, resumeToken, controller, this.send);
      if (!send) return;
    }
    this.#pending.set(requestId, { controller, retained });
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(operation === 'models' ? 15_000 : 600_000)]);
    try {
      const response = await this.request(base + routes.get(route), {
        method: operation === 'models' ? 'GET' : 'POST', body, signal, redirect: 'error',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      });
      if (controller.signal.aborted) return;
      const sse = response.headers.get('content-type')?.startsWith('text/event-stream') === true;
      send({ kind: 'head', status: response.status, sse });
      let bytes = 0;
      let buffered = '';
      if (response.body) {
        for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
          if (controller.signal.aborted) return;
          bytes += Buffer.byteLength(text);
          if (bytes > MAX_RESPONSE) throw new Error('response limit');
          if (operation === 'image') {
            buffered += text;
            while (buffered.length >= 48 * 1024) {
              send({ kind: 'data', text: buffered.slice(0, 48 * 1024) });
              buffered = buffered.slice(48 * 1024);
            }
          } else send({ kind: 'data', text });
        }
      }
      if (!controller.signal.aborted) {
        if (buffered) send({ kind: 'data', text: buffered });
        send({ kind: 'end' });
      }
    } catch {
      if (!controller.signal.aborted) send({ kind: 'error', code: signal.aborted ? 'timeout' : 'unavailable' });
    } finally {
      this.#pending.delete(requestId);
    }
  }
}
