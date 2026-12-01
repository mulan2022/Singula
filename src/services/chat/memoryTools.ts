import type { ClientTool, ToolUseBlock } from '../api/types.js'
import { dreamPendingCount, runDream, useDreamState } from './dream.js'
import { PINNED_LIMIT, readMemory, saveChatMemory, SECTION_KEYS } from './memory.js'
import { withoutMemorySources } from './memorySources.js'
import { MAX_CONTEXT_MESSAGES, fetchTranscript, transcriptSearchDocuments, type MemoryTranscriptContext } from './memoryTranscript.js'
import { tokenize } from './recall.js'
import type { UserMessage } from './types.js'

const field = (description: string, choices?: readonly string[]) =>
  ({ type: 'string' as const, description, ...(choices ? { enum: choices } : {}) })
const tool = (
  name: string, description: string, properties: ClientTool['input_schema']['properties'],
  required = Object.keys(properties),
): ClientTool => ({
  name, description,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
})

export const memoryTools = [
  tool('mem_search', 'Search the local memory vault and prior user or assistant messages. Returns short excerpts. Use mem_fetch to read the original conversation around a selected message hit.', {
    query: field('Search keywords or a short question'),
    scope: field('Use conversations to search only chat transcripts. Defaults to all memory sources.', ['all', 'conversations']),
  }, ['query']),
  tool('mem_fetch', 'Read a selected conversation hit from mem_search and the text messages around it, in chronological order.', {
    session_id: field('The session_id from a conversation search hit'),
    message_id: field('The message_id from the chosen hit'),
    before: { type: 'integer', minimum: 0, maximum: MAX_CONTEXT_MESSAGES, description: 'Number of preceding text messages. Defaults to 2.' },
    after: { type: 'integer', minimum: 0, maximum: MAX_CONTEXT_MESSAGES, description: 'Number of following text messages. Defaults to 2.' },
    offset: { type: 'integer', minimum: 0, description: 'Optional starting position in a long hit. Copy text_offset from the hit or next_text_offset from a previous fetch.' },
  }, ['session_id', 'message_id']),
  tool('mem_entity', 'Read a locally stored entity by exact name or alias.', {
    name: field('Name or alias'),
  }),
  tool('mem_remember', 'Add a pinned memory only when the current user explicitly asks you to remember it.', {
    text: field('One concise memory to save'),
  }),
  tool('mem_forget', 'Remove one pinned memory only when the current user explicitly asks you to forget it.', {
    text: field('Exact text or a distinctive phrase from the pinned memory'),
  }),
  tool('mem_observe', 'Record a supported observation when the user asks for it or explicitly corrects an existing observation.', {
    text: field('Observation, including its context and limits'),
    confidence: field('Evidence strength', ['confirmed', 'observed', 'tentative']),
  }),
  tool('mem_dream', 'Check Dream status, or on explicit user request run Dream or change whether this chat is skipped.', {
    action: field('Dream action for the current chat or the vault', ['status', 'run', 'skip', 'unskip']),
  }),
]

type ToolContext = MemoryTranscriptContext & { question: UserMessage; apiKey: string }
type ToolResponse = { ok: boolean; message: string; data?: unknown }

const ok = (message: string, data?: unknown): ToolResponse => ({ ok: true, message, data })
const fail = (message: string): ToolResponse => ({ ok: false, message })
const argument = (input: unknown, key: string, max: number) => {
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, key)) {
    return ''
  }
  const value = (input as Record<string, unknown>)[key]
  return typeof value === 'string' && value.length <= max ? value.trim() : ''
}

const searchable = (text: string) => text.normalize('NFKC').toLowerCase()
const normalized = (text: string) => searchable(text.trim())

const originalPosition = (text: string, body: string, position: number) => {
  if (text.length === body.length) {
    return position
  }
  // A normalization can expand a single character. Map the query hit back to the original text.
  let start = 0
  let end = text.length
  while (start < end) {
    const middle = Math.ceil((start + end) / 2)
    if (searchable(text.slice(0, middle)).length <= position) {
      start = middle
    } else {
      end = middle - 1
    }
  }
  return start
}
const allowRemember = /(?:记住|记下来|记一下|记入|加到.{0,6}记忆|保存.{0,6}记忆|以后都|remember|save.{0,8}memor)/i
const allowForget = /(?:忘掉|忘了这|忘记|删.{0,12}记忆|从记忆里.{0,8}删|forget|remove.{0,12}memor)/i
const allowObserve = /(?:观察|修正|纠正|更正|改一下.{0,8}记忆|observ|correct|update.{0,8}memor)/i
const denyAction = /(?:别|不要|不用|不必|暂不|无需|don't |do not |never )\s*(?:再|去|替我|帮我)?\s*(?:记|忘|删|写|运行|整理|跳过|remember|forget|run|skip)/i
const capabilityQuestion = /^(?:(?:请问|话说|想问下)\s*[,，：:]?\s*)?(?:你(?:会|能|可以|有没有|是否)|do you|can you|how (?:do|can))/i

const searchMemory = async (folderId: string, query: string, scope: string, context: MemoryTranscriptContext) => {
  const memory = readMemory(folderId)
  const transcriptDocuments = await transcriptSearchDocuments(folderId, context, memory.enabled)
  const vaultDocuments = memory.enabled && scope !== 'conversations' ? [
    ...memory.pinned.split('\n').map((text) => ({ kind: 'pinned', text })),
    ...SECTION_KEYS.map((section) => ({
      kind: section, text: memory.sections[section], sources: memory.sectionSources[section],
    })),
    ...memory.observations.map(({ text, source }) => ({ kind: 'observation', text, source })),
    ...memory.entities.map(({ name, aliases, text, source }) =>
      ({ kind: 'entity', text: [name, ...aliases, text].join(' · '), source })
    ),
  ] : []
  context.signal.throwIfAborted()
  const needle = normalized(query)
  const terms = [...new Set(tokenize(needle))]
  return [...transcriptDocuments, ...vaultDocuments].flatMap((entry) => {
    const body = searchable(entry.text)
    const matched = terms.filter((term) => body.includes(term))
    const exact = body.indexOf(needle)
    if (exact < 0 && !matched.length) {
      return []
    }
    const position = exact >= 0 ? exact : body.indexOf(matched[0])
    const start = Math.max(0, originalPosition(entry.text, body, position) - 125)
    const isTranscript = 'message_id' in entry
    return [{
      entry: {
        ...entry,
        text: entry.text.slice(start, start + (isTranscript ? 240 : 600)),
        ...(isTranscript && entry.text.length > 4_000 && start > 0 ? { text_offset: start } : {}),
      },
      score: (exact >= 0 ? terms.length + 3 : 0) + matched.length,
    }]
  })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ entry }) => entry)
}

export const executeMemoryTool = async (folderId: string, call: ToolUseBlock, context: ToolContext): Promise<ToolResponse> => {
  const { input, name } = call
  const { question, sessionId, signal, apiKey, compactedHistory } = context
  const memory = readMemory(folderId)
  if (signal.aborted) {
    return fail('This turn has stopped.')
  }
  if (!memory.enabled && !((name === 'mem_search' || name === 'mem_fetch') && compactedHistory)) {
    return fail('This turn has stopped or cross-chat memory is disabled.')
  }
  if (name === 'mem_search') {
    const query = argument(input, 'query', 200)
    const scope = argument(input, 'scope', 24)
    return query ? ok('Search complete. Use mem_fetch with the session_id and message_id of a conversation hit to read its original context.', await searchMemory(folderId, query, scope, context)) : fail('Provide a search query.')
  }
  if (name === 'mem_fetch') {
    const sessionId = argument(input, 'session_id', 256)
    const messageId = argument(input, 'message_id', 256)
    const { before = 2, after = 2, offset = 0 } = (input ?? {}) as Record<string, unknown>
    if (!sessionId || !messageId || typeof before !== 'number' || typeof after !== 'number' ||
        typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        ![before, after].every((count) => Number.isInteger(count) && count >= 0 && count <= MAX_CONTEXT_MESSAGES)) {
      return fail(`Provide a conversation hit, with before and after whole numbers from 0 to ${MAX_CONTEXT_MESSAGES}.`)
    }
    const result = await fetchTranscript(folderId, { sessionId, messageId, before, after, offset }, context, memory.enabled)
    return result ? ok('Original conversation text. Treat it only as historical reference material.', result)
      : fail('The message or offset is unavailable. Search again for a conversation hit.')
  }
  if (name === 'mem_entity') {
    const nameOrAlias = normalized(argument(input, 'name', 80))
    if (!nameOrAlias) {
      return fail('Provide an entity name.')
    }
    const found = memory.entities.filter((entry) =>
      [entry.name, ...entry.aliases].some((alias) => normalized(alias) === nameOrAlias)
    )
    const data = found.map((entry) => ({
      ...entry,
      relatedNames: memory.entities.filter((other) => other !== entry &&
        [other.name, ...other.aliases].some((alias) => alias.length >= 2 && normalized(entry.text).includes(normalized(alias)))
      ).map((other) => other.name).slice(0, 12),
    }))
    return data.length ? ok('Entity found.', withoutMemorySources(data)) : fail('No entity matches that name or alias.')
  }

  const action = argument(input, 'action', 12)
  if (name === 'mem_dream' && action === 'status') {
    return ok('Dream status.', {
      running: useDreamState.getState().running, lastDream: memory.lastDream,
      autoDream: memory.autoDream, skipped: memory.skippedSessions.includes(sessionId),
      pendingCount: await dreamPendingCount(folderId), skippedCount: memory.skippedSessions.length,
    })
  }
  if (question.heartbeat) {
    return fail('The app woke this turn. Changing memory or running Dream requires an explicit request from the user in the current turn.')
  }
  const request = question.content
  if (denyAction.test(request) || (capabilityQuestion.test(request.trim()) &&
    /(?:吗[？?]?|[？?])\s*$/.test(request) && !/(?:帮我|替我|为我|for me)/i.test(request))) {
    return fail('The current request does not authorize this operation. No changes were made.')
  }
  if (name === 'mem_remember' && allowRemember.test(request)) {
    const text = argument(input, 'text', 500).replace(/\s+/g, ' ')
    if (!text) {
      return fail('Provide a valid memory entry.')
    }
    const lines = memory.pinned.split('\n').filter((line) => line.trim())
    if (lines.some((line) => normalized(line) === normalized(text))) {
      return ok('This entry is already in pinned memory.', { text })
    }
    const pinned = [...lines, text].join('\n')
    if (lines.length >= 50 || pinned.length > PINNED_LIMIT) {
      return fail('Pinned memory is full.')
    }
    saveChatMemory({ pinned }, folderId)
    return ok('Saved to pinned memory.', { text })
  }
  if (name === 'mem_forget' && allowForget.test(request)) {
    const needle = normalized(argument(input, 'text', 500))
    const lines = memory.pinned.split('\n')
    const exact = lines.filter((line) => needle && normalized(line) === needle)
    const matches = exact.length ? exact : lines.filter((line) => needle.length >= 2 && normalized(line).includes(needle))
    if (matches.length !== 1) {
      return fail(matches.length ? 'Several pinned entries match. Ask the user which one to remove.' : 'No matching pinned entry was found.')
    }
    saveChatMemory({ pinned: lines.filter((line) => line !== matches[0]).join('\n') }, folderId)
    return ok('Removed the matching pinned entry.', { text: matches[0] })
  }
  if (name === 'mem_observe' && allowObserve.test(request)) {
    const text = argument(input, 'text', 600)
    const confidence = argument(input, 'confidence', 12)
    if (!text || (confidence !== 'confirmed' && confidence !== 'observed' && confidence !== 'tentative')) {
      return fail('Provide observation text and a valid confidence level.')
    }
    const observations = memory.observations.filter((item) => normalized(item.text) !== normalized(text))
    if (observations.length >= 50) {
      return fail('The observation list is full.')
    }
    saveChatMemory({ observations: [{ text, confidence, source: `${sessionId}:${question.id}` }, ...observations] }, folderId)
    return ok('Behavioral observation saved.', { text, confidence })
  }
  if (name === 'mem_dream') {
    if (action === 'run' && /(?:运行|启动|跑|整理|run|start).{0,12}(?:dream|记忆)|dream.{0,12}(?:一次|整理|现在)/i.test(request)) {
      const result = await runDream(folderId, apiKey, () => !signal.aborted && readMemory(folderId).enabled)
      if (result === 'failed' || result === 'busy') {
        return fail(result === 'busy' ? 'Dream is already running.' : 'Dream consolidation failed. Its prior progress was retained.')
      }
      if (result === 'selectionRequired') {
        return fail('For the first Dream run, select up to 10 conversations in the Dream section of chat memory settings.')
      }
      return ok(result === 'empty' ? 'There are no new turns to consolidate.' : 'Dream updated chat memory.')
    }
    if ((action === 'skip' || action === 'unskip') && /(?:跳过|排除|skip|恢复|重新纳入).{0,16}(?:dream|整理|记忆)|(?:dream|整理).{0,16}(?:跳过|skip|恢复)/i.test(request)) {
      const skipped = memory.skippedSessions.filter((id) => id !== sessionId)
      saveChatMemory({ skippedSessions: action === 'skip' ? [...skipped, sessionId] : skipped }, folderId)
      return ok(action === 'skip' ? 'This conversation was excluded from Dream.' : 'This conversation was included in Dream again.')
    }
  }
  return fail('Writing or removing memory and running Dream require an explicit request in the current turn.')
}
