import { ApiError, streamMessage } from '../api/client.js'
import { isRetryableApiError } from '../api/errors.js'
import { streamClientTools } from '../api/toolStep.js'
import { streamProviderMessage } from '../api/providerClient.js'
import type { DreamTarget } from './dreamModel.js'
import type { ClientTool, MessageParam, ToolResultBlock, ToolUseBlock } from '../api/types.js'
import type { MemoryEntity } from './memory.js'

const READ_CARD: ClientTool = {
  name: 'mem_entity',
  description: 'Read an existing card by exact name or alias. Follow next_offset until null. Multiple calls per turn are allowed.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name'],
    properties: {
      name: { type: 'string', description: 'Exact name or alias from entityCatalog' },
      offset: { type: 'integer', minimum: 0, description: 'Start at 0. Use next_offset for another page.' },
    },
  },
}
const PAGE_SIZE = 8000
const MAX_ROUNDS = 10
const MAX_CALLS = 48
const MAX_READ_CHARS = 96000
const key = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export type DreamProgress = {
  stage: 'extract' | 'merge'
  batch: number
  total: number
  round: number
  cards: number
}

// The only authority available to a Dream run is this folder's in-memory snapshot.
const cardReader = (entities: readonly MemoryEntity[], budget: { calls: number; chars: number }) => {
  const catalog = entities.map(({ name, aliases }) => ({ name, aliases }))
  const byLabel = new Map<string, MemoryEntity>()
  for (const item of entities) {
    for (const label of [item.name, ...item.aliases]) { byLabel.set(key(label), item) }
  }
  const positions = new Map<MemoryEntity, number>()
  const read = (call: ToolUseBlock): ToolResultBlock => {
    if (++budget.calls > MAX_CALLS) { throw new Error('Dream lookup limit reached') }
    const result = (data: unknown, error = false): ToolResultBlock => ({
      type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(data), is_error: error,
    })
    if (call.name !== READ_CARD.name || !record(call.input) || typeof call.input.name !== 'string') {
      return result('Use mem_entity with a name from entityCatalog.', true)
    }
    const item = byLabel.get(key(call.input.name))
    if (!item) { return result('Unknown card. Check entityCatalog.', true) }
    const offset = call.input.offset ?? 0
    const seen = positions.get(item) ?? 0
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > seen || offset >= item.text.length) {
      return result({ error: 'Invalid page. Read in order.', next_offset: seen }, true)
    }
    const text = item.text.slice(offset, offset + PAGE_SIZE)
    budget.chars += text.length
    if (budget.chars > MAX_READ_CHARS) { throw new Error('Dream card context limit reached') }
    const end = offset + text.length
    positions.set(item, Math.max(seen, end))
    return result({ name: item.name, aliases: item.aliases, text, offset, next_offset: end < item.text.length ? end : null })
  }

  const missingReads = (output: Record<string, unknown>, stage: DreamProgress['stage']) => {
    const changes = stage === 'extract' ? output.findings : output.entities
    const missing = new Set<string>()
    if (!Array.isArray(changes)) { return [] }
    for (const change of changes) {
      if (!record(change) || (stage === 'extract' && change.section !== 'entity')) { continue }
      const aliases = Array.isArray(change.aliases) ? change.aliases : []
      for (const label of [change.name, ...aliases]) {
        if (typeof label !== 'string') { continue }
        const item = byLabel.get(key(label.trim().slice(0, 80)))
        if (item && positions.get(item) !== item.text.length) { missing.add(item.name) }
      }
    }
    return [...missing]
  }
  return { catalog, read, missingReads, count: () => positions.size }
}

const finalObject = (text: string) => {
  const candidate = text.trim().match(/^```(?:json)?\s*([\s\S]*?)```$/i)?.[1] ?? text
  try {
    const parsed: unknown = JSON.parse(candidate)
    if (record(parsed)) { return parsed }
  } catch { /* Retry a malformed reply without including its contents in errors. */ }
  throw new Error('Dream response was not valid JSON')
}

export const runDreamAgent = async (
  target: DreamTarget, system: string, input: Record<string, unknown>, entities: readonly MemoryEntity[],
  canCommit: () => boolean, phase: Pick<DreamProgress, 'stage' | 'batch' | 'total'>,
  progress: (state: DreamProgress) => void,
) => {
  const { provider, model, base, apiKey, reasoning, anthropicAuth } = target
  let round = 0
  let retried = false
  let review: string[] | undefined
  const budget = { calls: 0, chars: 0 }
  while (round < MAX_ROUNDS) {
    // The provider owns its tool history, including reasoning and cache checkpoints.
    // A new attempt starts with a fresh reader so only cards seen in this context count.
    const reader = cardReader(entities, budget)
    const messages: MessageParam[] = [
      { role: 'user', content: JSON.stringify({ entityCatalog: reader.catalog, ...input, ...(review ? {
        review: 'Draft not applied. Read these cards fully via mem_entity before proposing changes.',
        requiredCards: review,
      } : {}) }) },
    ]
    const ids = new Set<string>()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: string | null = null
    let text = ''
    let size = 0
    let lastCheck = Date.now()
    const beforeRequest = () => {
      if (!canCommit()) { throw new Error('Dream paused') }
      if (++round > MAX_ROUNDS) { throw new Error('Dream exceeded its round limit') }
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(new DOMException('Dream timed out', 'TimeoutError')), 120_000)
      text = ''
      stop = null
      size = 0
      progress({ ...phase, round, cards: reader.count() })
    }
    const rounds = { max: MAX_ROUNDS - 1, beforeRequest }
    const execute = async (call: ToolUseBlock) => {
      if (!canCommit()) { throw new Error('Dream paused') }
      if (!call.id || ids.has(call.id)) { throw new Error('Invalid Dream tool call ID') }
      ids.add(call.id)
      return reader.read(call)
    }
    try {
      const events = provider === 'deepseek'
        ? streamClientTools(messages, (history, allowed) => streamMessage(apiKey, {
            model, system, max_tokens: 8192, messages: history, thinking: { type: 'disabled' }, tools: [READ_CARD],
            ...(!allowed ? { tool_choice: { type: 'none' as const } } : {}),
          }, controller.signal), execute, rounds)
        : streamProviderMessage({ provider, model }, apiKey, base, messages, controller.signal, {
            instructions: system, tools: [READ_CARD], execute, rounds, anthropicAuth, reasoning, thinking: false,
          })
      for await (const event of events) {
        if (event.type === 'message_delta') { stop = event.delta.stop_reason }
        if (event.type === 'content_block_start' && event.content_block.type === 'text') {
          text += event.content_block.text
        }
        if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') { text += event.delta.text }
          if (event.delta.type === 'input_json_delta') { size += event.delta.partial_json.length }
        }
        if (text.length + size > 64_000) { throw new Error('Dream response too long') }
        if (Date.now() - lastCheck > 1000) {
          if (!canCommit()) { throw new Error('Dream paused') }
          lastCheck = Date.now()
        }
      }
      if (!canCommit()) { throw new Error('Dream paused') }
      if (stop === 'tool_use' && round >= MAX_ROUNDS) { throw new Error('Dream exceeded its round limit') }
      if (stop !== 'end_turn') { throw new Error('Dream response interrupted (' + (stop ?? 'incomplete') + ')') }
      const output = finalObject(text)
      const missing = reader.missingReads(output, phase.stage)
      if (!missing.length) { return output }
      if (review) { throw new Error('Dream did not read existing cards') }
      review = missing
    } catch (error) {
      if (!canCommit()) { throw new Error('Dream paused') }
      const retryable = error instanceof ApiError
        ? error.kind === 'interrupted' || isRetryableApiError(error)
        : error instanceof Error && (error.name === 'TimeoutError' || /interrupted|valid JSON/i.test(error.message))
      if (retried || !retryable) { throw error }
      retried = true
      await new Promise(resolve => setTimeout(resolve, 2_000))
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  throw new Error('Dream exceeded its round limit')
}
