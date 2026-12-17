import { describeTool, workspaceRelativePath } from './tool-summary.js';

const MAX_INPUT = 192 * 1024;
const MAX_TEXT = 24 * 1024;
const text = value => typeof value === 'string' ? value : '';
const list = value => Array.isArray(value) ? value : [];
const tail = value => value.length > MAX_TEXT ? '…\n' + value.slice(-MAX_TEXT) : value;

// ACP diff blocks may be snapshots of the entire file, including unmodified
// lines. Strip the common prefix/suffix before sending a single replacement.
function replacement(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string' || oldText.length + newText.length > 2_000_000) return '';
  const split = s => s ? s.replace(/\r?\n$/u, '').split(/\r?\n/u) : [];
  const a = split(oldText), b = split(newText);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (endA + endB - start * 2 > 2000) return '';
  return [...a.slice(start, endA).map(line => '-' + line), ...b.slice(start, endB).map(line => '+' + line)].join('\n');
}

const image = part => part?.type === 'image' && typeof part.data === 'string' &&
  /^image\/(?:jpe?g|png|gif|webp|avif|bmp|svg\+xml|x-icon)$/iu.test(part.mediaType);

// One instance per native session. No raw frame, reasoning, request body or
// credential-bearing envelope is forwarded as an activity.
export function toolActivities(agent, cwd) {
  const calls = new Map(), native = new Map(), requests = new Map(), terminals = new Map();
  const acp = agent === 'kimi' || agent === 'antigravity';
  const facts = id => {
    if (!native.has(id)) native.set(id, {});
    return native.get(id);
  };

  function observe(record, emit) {
    const { body } = record;
    if (acp && record.kind === 'request' && record.direction === 'toApp' &&
        ['terminal/output', 'terminal/wait_for_exit'].includes(body.type) && body.native?.terminalId) {
      requests.set(record.id, body.native.terminalId);
    }
    if (acp && record.kind === 'response' && requests.has(record.requestId)) {
      const id = requests.get(record.requestId);
      requests.delete(record.requestId);
      if (body.kind !== 'answered') return;
      const data = body.native;
      const info = terminals.get(id) || {};
      if (typeof data?.output === 'string') info.output = tail(data.output);
      const code = data?.exitStatus?.exitCode ?? data?.exitCode;
      if (Number.isInteger(code)) info.exitCode = code;
      terminals.set(id, info);
    }
    if (record.kind !== 'frame' || body.elided) return;
    const raw = body.native;
    if (agent === 'codex' && body.type === 'item/completed') {
      const item = raw?.item;
      if (!item?.id) return;
      if (item.type === 'fileChange' && item.status === 'completed' && Array.isArray(item.changes)) {
        const json = JSON.stringify(item.changes);
        if (json.length <= MAX_INPUT) facts(item.id).input = json;
      }
      // The installed OAR does not project Codex's native image items.
      if (!['imageView', 'imageGeneration'].includes(item.type) ||
          list(body.events).some(e => e.kind === 'tool_call_ended')) return;
      const path = workspaceRelativePath(text(item.path || item.savedPath), cwd);
      const data = item.type === 'imageGeneration' ? text(item.result) : '';
      const content = data && data.length <= 10 * 1024 * 1024 && /^[a-zA-Z0-9+/]+={0,2}$/u.test(data)
        ? [{ type: 'image', mediaType: data.startsWith('/9j/') ? 'image/jpeg' : 'image/png', data }] : [];
      if (!path && !content.length) return;
      const callId = 'codex-image-' + item.id;
      emit({ kind: 'tool_call_started', callId, tool: item.type, input: JSON.stringify({ path }) });
      emit({ kind: 'tool_call_ended', callId, result: item.status === 'failed' ? 'failed' : 'ok', content });
    }
    if (!acp || !['tool_call', 'tool_call_update'].includes(body.type)) return;
    const update = raw?.update || raw;
    if (!update?.toolCallId) return;
    const info = facts(update.toolCallId);
    if (['read','edit','execute'].includes(update.kind)) info.category = update.kind;
    for (const part of list(update.content)) {
      if (part?.type === 'terminal') info.terminal = part.terminalId;
      if (part?.type !== 'diff') continue;
      const path = workspaceRelativePath(text(part.path), cwd);
      if (!path) continue;
      info.patches ??= new Map();
      const diff = replacement(part.oldText, part.newText);
      info.patches.set(path, { path, kind: 'modified', diff: diff.length <= MAX_INPUT ? diff : '' });
    }
    const output = update.rawOutput;
    if (typeof output === 'string') info.output = tail(output);
    else if (output && typeof output === 'object') {
      const result = text(output.stdout) + text(output.stderr) || text(output.output) || text(output.text);
      if (result) info.output = tail(result);
    }
  }

  function adapt(event) {
    if (event.kind === 'turn_ended') {
      calls.clear(); native.clear(); requests.clear(); terminals.clear();
    }
    const id = event.callId;
    if (!id) return event;
    if (event.kind === 'tool_call_started') {
      calls.set(id, { name: text(event.toolName || event.tool), input: text(event.input).slice(0, MAX_INPUT), output: '' });
      return event;
    }
    const call = calls.get(id);
    if (!call) return event;
    if (event.kind === 'tool_call_input') call.input = text(event.input).slice(0, MAX_INPUT);
    if (event.kind === 'tool_call_input_delta') call.input = (call.input + text(event.delta)).slice(0, MAX_INPUT);
    if (event.kind === 'tool_call_progress') call.output = tail((event.output ?? call.output) + text(event.outputDelta));
    if (event.kind !== 'tool_call_ended') return event;
    const info = native.get(id) || {};
    native.delete(id); calls.delete(id);
    const parts = list(event.content);
    const terminalId = info.terminal || parts.find(b => b?.type === 'other' && b.value?.type === 'terminal')?.value.terminalId;
    const terminal = terminals.get(terminalId);
    const exitCode = event.exitCode ?? terminal?.exitCode;
    const output = tail(parts.filter(b => b?.type === 'text').map(b => text(b.text)).join('\n') ||
      terminal?.output || info.output || call.output);
    const images = parts.filter(image);
    const ok = event.result !== 'failed' && !(typeof exitCode === 'number' && exitCode !== 0);
    const activity = describeTool({ ...call, category: info.category, input: info.input ?? call.input,
      output, ok, changes: list(event.fileChanges).filter(c => typeof c?.path === 'string'), images: [] }, cwd, agent);
    if (info.patches) {
      const patches = new Map(activity.patches.map(p => [p.path, p]));
      for (const [path, patch] of info.patches) if (!patches.get(path)?.diff) patches.set(path, patch);
      activity.patches = [...patches.values()];
    }
    if (!ok) activity.patches = [];
    if (images.length) activity.pictures = [];
    if (images.length || activity.pictures.length) activity.kind = 'image';
    else if (activity.patches.length) activity.kind = 'edit';
    let budget = MAX_INPUT;
    for (const patch of activity.patches) {
      if (patch.diff.length > budget) patch.diff = '';
      budget -= patch.diff.length;
    }
    return { ...event, activity, ...(exitCode !== undefined ? { exitCode } : {}),
      content: [...(output ? [{ type: 'text', text: output }] : []), ...images] };
  }
  return { observe, adapt };
}
