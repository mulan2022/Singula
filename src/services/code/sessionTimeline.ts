import type { ToolDetail } from './toolActivity.js'

export type ToolState = 'running' | 'done' | 'failed' | 'interrupted'
export type ChatEntry = {
  id: string
  entryId?: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  callId?: string
  toolState?: ToolState
  detail?: ToolDetail
  afterText?: number
}

type RemoteEntry = { id?: string; role: 'user' | 'assistant'; text: string }
export type ToolSnapshot = {
  id: string
  parent: string
  callId: string
  tool: string
  state: ToolState
  afterText?: number
}

export function parseTools(value: unknown): ToolSnapshot[] {
  if (!Array.isArray(value)) { return [] }
  return value.flatMap((item): ToolSnapshot[] => {
    if (!item || typeof item !== 'object') { return [] }
    const { id, parent, callId, tool, state, afterText } = item as Record<string, unknown>
    if (typeof id !== 'string' || typeof parent !== 'string' || typeof callId !== 'string' ||
      typeof tool !== 'string' || (state !== 'running' && state !== 'done' && state !== 'failed' && state !== 'interrupted')) {
      return []
    }
    return [{ id, parent, callId, tool, state,
      afterText: typeof afterText === 'number' && afterText >= 0 ? afterText : undefined }]
  })
}

// Old gateways, native history and pre-upgrade snapshots may not have IDs.
// Match a contiguous tail, never an isolated earlier "continue" followed by a different answer.
function legacyTail(local: ChatEntry[], remote: RemoteEntry[]) {
  let best = { length: 0, start: 0 }
  // A suffix ending at the newest local row can only overlap at most remote.length rows.
  const tail = local.slice(-remote.length)
  const lengths = new Array<number>(remote.length + 1).fill(0)
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i]
    const final = i === tail.length - 1
    for (let j = remote.length - 1; j >= 0; j--) {
      const b = remote[j]
      const equal = a.entryId && b.id ? a.entryId === b.id :
        a.text === b.text || (final && a.role === 'assistant' && b.text.startsWith(a.text))
      const length = a.role === b.role && equal ? lengths[j] + 1 : 0
      lengths[j + 1] = length
      if (final && length && length >= best.length) { best = { length, start: j + 1 - length } }
    }
  }
  return best
}

export function mergeTimeline(
  current: ChatEntry[], remote: RemoteEntry[], tools: ToolSnapshot[],
  newId: (role: string) => string, label: (tool: ToolSnapshot) => string,
): ChatEntry[] {
  if (!remote.length) { return current }
  const rows = current.filter(e => e.role !== 'tool')
  const positions = new Map<string, number>()
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i].entryId
    if (id) { positions.set(id, i) }
  }
  const identified = remote.every(e => e.id)
  const locations = remote.map(e => e.id ? positions.get(e.id) : undefined)
  if (!identified || rows.some(e => !e.entryId)) {
    const match = legacyTail(rows, remote)
    for (let i = 0; i < match.length; i++) {
      locations[i + match.start] ??= rows.length - match.length + i
    }
  }
  // Group local cards with their original message even if a missing row must be inserted.
  const groups = new Map<string, ChatEntry[]>()
  let parent = ''
  for (const e of current) {
    if (e.role !== 'tool') { parent = e.id; continue }
    const cards = groups.get(parent) ?? []
    cards.push(e)
    groups.set(parent, cards)
  }
  const merged: ChatEntry[] = []
  let cursor = 0
  for (let index = 0; index < remote.length; index++) {
    const entry = remote[index]
    const at = locations[index]
    if (at !== undefined) {
      if (at < cursor) { continue }
      merged.push(...rows.slice(cursor, at))
      const previous = rows[at]
      merged.push({ ...previous, entryId: entry.id ?? previous.entryId, text: entry.text })
      cursor = at + 1
    } else {
      if (index === 0 && !locations.some(i => i !== undefined)) {
        merged.push(...rows)
        cursor = rows.length
      }
      merged.push({ id: entry.id ?? newId(entry.role), entryId: entry.id, role: entry.role, text: entry.text })
    }
  }
  merged.push(...rows.slice(cursor))
  const byParent = new Map<string, ToolSnapshot[]>()
  for (const tool of tools) {
    const group = byParent.get(tool.parent) ?? []
    group.push(tool)
    byParent.set(tool.parent, group)
  }
  const result = [...(groups.get('') ?? [])]
  for (const row of merged) {
    result.push(row)
    const local = groups.get(row.id) ?? []
    const snapshots = row.entryId ? byParent.get(row.entryId) : undefined
    if (!snapshots) { result.push(...local); continue }
    const cards = [...local]
    let insert = 0
    for (const tool of snapshots) {
      const index = cards.findIndex(c => c.entryId ? c.entryId === tool.id : c.callId === tool.callId)
      const prior = cards[index]
      const card: ChatEntry = { ...prior, id: prior?.id ?? tool.id, entryId: tool.id, role: 'tool',
        callId: tool.callId, toolState: tool.state, afterText: tool.afterText, text: label(tool) }
      if (index >= 0) { cards[index] = card; insert = index + 1 }
      else { cards.splice(insert++, 0, card) }
    }
    result.push(...cards)
  }
  return result
}

// React can batch tool and turn-ended updates. Derive the anchor from the
// preceding rows instead of a mutable streaming ref cleared at turn end.
export function toolPosition(entries: ChatEntry[]) {
  const before = entries.findLast(entry => entry.role !== 'tool')
  return before?.role === 'assistant' ? before.text.length : undefined
}
