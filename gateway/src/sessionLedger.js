import { randomUUID } from 'node:crypto';

// IDs belong to the conversation. Provider message/call IDs can be reused on a new turn.
export class SessionLedger {
  constructor(seed = []) {
    this.entries = seed.map(({ id, role, text }) => ({ id: id || randomUUID(), role, text }));
    this.tools = [];
    this.accepted = new Set(this.entries.filter(e => e.role === 'user').map(e => e.id));
  }

  accept(id) {
    this.accepted.add(id);
    if (this.accepted.size > 512) this.accepted.delete(this.accepted.values().next().value);
  }

  // Keep enough to reconstruct missing cards. Never duplicate large tool output or images in sync frames.
  observe(event, active) {
    if (event?.kind === 'text_delta') return active?.id;
    if (event?.kind === 'turn_ended') {
      for (const tool of this.tools) if (tool.state === 'running') tool.state = 'interrupted';
      return;
    }
    if (!event || typeof event.callId !== 'string') return;
    if (event.kind === 'tool_call_started' && typeof event.tool === 'string') {
      const tool = { id: randomUUID(), callId: event.callId, tool: event.tool.slice(0, 256),
        state: 'running', parent: this.entries.at(-1)?.id, afterText: active?.text.length };
      this.tools.push(tool);
      if (this.tools.length > 200) this.tools.shift();
      return tool.id;
    }
    const tool = this.tools.findLast(t => t.callId === event.callId && t.state === 'running');
    if (tool && event.kind === 'tool_call_ended') {
      tool.state = event.result === 'failed' || event.exitCode != null && event.exitCode !== 0 ? 'failed' : 'done';
    }
    return tool?.id;
  }

  snapshot(identified) {
    if (!identified) return { entries: this.entries.map(({ role, text }) => ({ role, text })) };
    const ids = new Set(this.entries.map(e => e.id));
    return { entries: this.entries, tools: this.tools.filter(t => ids.has(t.parent)) };
  }
}
