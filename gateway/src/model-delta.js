// Phone-side wire encoder, shared with the protocol tests. Work on the final
// serialized string, never JSON.parse/stringify the provider's request again.
const encoder = new TextEncoder();
const BLOCK = 96 * 1024;
const BATCH = 1536 * 1024;

async function digest(bytes) {
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(result, b => b.toString(16).padStart(2, '0')).join('');
}

function split(body) {
  const parts = [];
  let start = 0;
  const cut = end => {
    while (start < end) {
      let boundary = Math.min(end, start + BLOCK);
      // Never split an emoji across UTF-8 encoder calls.
      if (boundary < end && /[\uD800-\uDBFF]/.test(body[boundary - 1])) boundary--;
      parts.push(body.slice(start, boundary));
      start = boundary;
    }
  };
  // Align groups with message boundaries so appending a turn only changes
  // the tail. Isolate inline media even if surrounding messages move.
  const markers = /"role":|"(?:content|text|arguments|reasoning_content)":"|data:image\/[\w.+-]{1,48};base64,/g;
  for (let m; (m = markers.exec(body));) {
    if (m[0] === '"role":') {
      if (m.index - start >= 4096) cut(m.index);
    } else {
      let end = body.indexOf('"', markers.lastIndex);
      while (end !== -1 && body[end - 1] === '\\') {
        let j = end - 1;
        while (body[j] === '\\') j--;
        if ((end - 1 - j) % 2 === 0) break;
        end = body.indexOf('"', end + 1);
      }
      if (end < 0) break;
      if (end - m.index >= 2048 || m[0].startsWith('data:image/')) {
        cut(m.index);
        cut(end);
      }
      markers.lastIndex = end;
    }
    if (parts.length > 6144) return null;
  }
  cut(body.length);
  return parts.length <= 8192 ? parts : null;
}

export async function planModelBody(body, bytes, signal) {
  if (bytes.length < 2048 || !globalThis.crypto?.subtle) return null;
  const parts = split(body);
  if (!parts) return null;
  const hashes = [];
  const blocks = new Map();
  for (let i = 0; i < parts.length; i += 32) {
    signal?.throwIfAborted();
    const group = parts.slice(i, i + 32);
    const ids = await Promise.all(group.map(text => digest(encoder.encode(text))));
    ids.forEach((id, j) => {
      hashes.push(id);
      blocks.set(id, group[j]);
    });
  }
  const checksum = await digest(bytes);
  // Only digest IDs, never previous prompts, are retained on the phone.
  const batch = ids => {
    const chunks = [];
    let size = 0;
    for (const id of ids) {
      const text = blocks.get(id);
      if (text === undefined) throw new Error('Invalid block reference');
      const length = JSON.stringify(text).length + 1;
      if (size + length > BATCH) break;
      size += length;
      chunks.push(text);
    }
    return { checksum, hashes, chunks };
  };
  return { ids: new Set(blocks.keys()), batch };
}
