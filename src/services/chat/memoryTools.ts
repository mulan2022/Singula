import type { ClientTool, ToolUseBlock } from '../api/types.js'
import { dreamPendingCount, runDream, useDreamState } from './dream.js'
import {
  findSimilarObservationIndex, higherConfidence, mergeEntityText,
  observationWeight, readMemory, saveChatMemory, SECTION_KEYS, SECTION_LIMIT,
  type MemorySection, type Observation,
} from './memory.js'
import { withoutMemorySources } from './memorySources.js'
import { MAX_CONTEXT_MESSAGES, fetchTranscript, transcriptSearchDocuments, type MemoryTranscriptContext } from './memoryTranscript.js'
import { tokenize } from './recall.js'
import { semanticSearch } from './semanticRecall.js'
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
  tool('mem_remember', 'Add or update a pinned memory only when the current user explicitly asks to remember or edit pinned memory.', {
    text: field('One concise memory to save'),
    replace: field('Optional phrase from an existing pinned memory line to replace in place'),
  }, ['text']),
  tool('mem_section', 'Edit, append to, or clear one of the six profile memory sections (personal, work, thisMonth, earlierMonths, taste, tips) when the user explicitly asks to modify their memory.', {
    section: field('Target memory section key', SECTION_KEYS),
    mode: field('How to update the section', ['replace', 'append', 'clear']),
    content: field('New or appended section text (ignored when mode is clear)'),
  }, ['section', 'mode']),
  tool('mem_entity_upsert', 'Create or update a stored entity (name, aliases, and description) when the user explicitly asks to remember, enrich, rename, or fix an entity in memory. Automatically merges into an existing matching entity instead of duplicating.', {
    name: field('Canonical entity name'),
    text: field('Entity description: what it is and why it matters to the user'),
    aliases: { type: 'array', items: { type: 'string' }, description: 'Optional list of up to 8 alternate names or nicknames' },
    mode: field('Use append (default) to enrich an existing entity, or replace to overwrite its text', ['append', 'replace']),
  }, ['name', 'text']),
  tool('mem_observe', 'Record, enrich, or revise a behavioral observation when the user asks for it or explicitly corrects an observation. Automatically reinforces and increments weight when matching an existing observation.', {
    text: field('Observation, including its context and limits'),
    confidence: field('Evidence strength', ['confirmed', 'observed', 'tentative']),
    match: field('Optional distinctive phrase from an existing observation to revise or reinforce in place'),
  }, ['text', 'confidence']),
  tool('mem_forget', 'Remove a memory entry from pinned memory, a section, an observation, or an entity only when the current user explicitly asks to forget or delete it.', {
    text: field('Exact text, entity name/alias, or a distinctive phrase from the memory to remove'),
    target: field('Which memory layer to remove from. Defaults to all.', ['all', 'pinned', 'section', 'observation', 'entity']),
    section: field('Optional specific section key when target is section', SECTION_KEYS),
  }, ['text']),
  tool('mem_dream', 'Check Dream status, or on explicit user request run Dream or change whether this chat is skipped.', {
    action: field('Dream action for the current chat or the vault', ['status', 'run', 'skip', 'unskip']),
  }),
]

type ToolContext = MemoryTranscriptContext & { question: UserMessage }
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
const stringList = (input: unknown, key: string, maxItems: number, maxLen: number): string[] => {
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, key)) {
    return []
  }
  const value = (input as Record<string, unknown>)[key]
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim().slice(0, maxLen))
      .filter(Boolean)
      .slice(0, maxItems)
  }
  if (typeof value === 'string') {
    return value.split(/[,，、;；]/u).map((item) => item.trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems)
  }
  return []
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

const allowRemember = /(?:记住|记下来|记一下|记入|加到.{0,6}记忆|保存.{0,6}记忆|写进.{0,6}记忆|以后都|remember|save.{0,10}memor|add.{0,10}memor)/i
const allowForget = /(?:忘掉|忘了这|忘记|删.{0,14}(?:记忆|实体|观察|背景|偏好|约定)|清.{0,10}(?:记忆|实体|观察|背景)|从记忆里.{0,8}删|移除.{0,10}记忆|forget|remove.{0,14}memor|delete.{0,14}(?:memor|entit|observ)|clear.{0,10}memor)/i
const allowModify = /(?:修改|改一下|改成|改为|更新|补充|追加|合并|完善|修正|纠正|更正|调整|重写|编辑|记一下|记下来|记住|删掉|删除|忘掉|移除|清掉|清空|update|edit|modify|change|revise|correct|append|enrich|merge|overwrite|rewrite|fix|remove|delete|forget|clear).{0,18}(?:记忆|常驻|分节|背景|本月|喜好|偏好|约定|观察|实体|画像|资料|vault|memor|pinned|section|profile|observ|entit)/i
const allowModifyReverse = /(?:记忆|常驻记忆|分节记忆|个人背景|工作背景|喜好|偏好|聊天约定|观察所得|行为观察|实体|entity|entities|observation|section|pinned|memory|vault).{0,18}(?:修改|改一下|改成|改为|更新|补充|追加|合并|完善|修正|纠正|更正|调整|重写|编辑|记一下|加上|加一条|删掉|删除|去掉|忘掉|移除|清掉|清空|update|edit|modify|change|revise|correct|append|enrich|merge|fix|remove|delete|clear)/i
const allowObserve = /(?:观察|修正|纠正|更正|改一下.{0,8}记忆|observ|correct|update.{0,8}memor)/i
const denyAction = /(?:别|不要|不用|不必|暂不|无需|don't |do not |never )\s*(?:再|去|替我|帮我)?\s*(?:记|忘|删|写|改|更新|修改|运行|整理|跳过|remember|forget|edit|update|modify|delete|run|skip)/i
const capabilityQuestion = /^(?:(?:请问|话说|想问下)\s*[,，：:]?\s*)?(?:你(?:会|能|可以|有没有|是否)|do you|can you|how (?:do|can))/i

const canEditMemory = (request: string) =>
  allowModify.test(request) || allowModifyReverse.test(request) ||
  allowRemember.test(request) || allowForget.test(request) || allowObserve.test(request)

const searchMemory = async (folderId: string, query: string, scope: string, context: ToolContext) => {
  const memory = readMemory(folderId)
  const transcriptDocuments = await transcriptSearchDocuments(folderId, context, memory.enabled)
  const vaultDocuments = memory.enabled && scope !== 'conversations' ? [
    ...memory.pinned.split('\n').map((text) => ({ kind: 'pinned', text })),
    ...SECTION_KEYS.map((section) => ({
      kind: section, text: memory.sections[section], sources: memory.sectionSources[section],
    })),
    ...memory.observations.map(({ text, source, weight }) => ({ kind: 'observation', text, source, weight: observationWeight({ weight }) })),
    ...memory.entities.map(({ name, aliases, text, source }) =>
      ({ kind: 'entity', name, text: [name, ...aliases, text].join(' · '), source })
    ),
  ] : []
  context.signal.throwIfAborted()
  const needle = normalized(query)
  const terms = [...new Set(tokenize(needle))]
  const lexical = [...transcriptDocuments, ...vaultDocuments].flatMap((entry) => {
    const body = searchable(entry.text)
    const matched = terms.filter((term) => body.includes(term))
    const exact = body.indexOf(needle)
    if (exact < 0 && !matched.length) {
      return []
    }
    const score = (exact >= 0 ? terms.length + 3 : 0) + matched.length
    const cardName = entry.kind === 'entity' && 'name' in entry && typeof entry.name === 'string' ? entry.name : ''
    const position = exact >= 0 ? exact : body.indexOf(matched[0])
    const start = cardName ? 0 : Math.max(0, originalPosition(entry.text, body, position) - 125)
    const isTranscript = 'message_id' in entry
    return [{
      entry: {
        ...entry,
        text: cardName || entry.text.slice(start, start + (isTranscript ? 240 : 600)),
        ...(isTranscript && entry.text.length > 4_000 && start > 0 ? { text_offset: start } : {}),
      },
      score,
    }]
  })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ entry }) => entry)
  if (!memory.enabled || memory.recallMode !== 'rag' || context.question.heartbeat) { return lexical }
  const hits = await semanticSearch(folderId, query, { signal: context.signal })
  context.signal.throwIfAborted()
  if (!readMemory(folderId).enabled) { return [] }
  if (!hits?.length) { return lexical }
  const matched = new Set(hits.filter(hit => !hit.file_id).map(hit => JSON.stringify([hit.session_id, hit.message_id])))
  const other = lexical.filter(entry => !('message_id' in entry && 'session_id' in entry) ||
    !matched.has(JSON.stringify([entry.session_id, entry.message_id])))
  return [...other.slice(0, 2), ...hits, ...other.slice(2)].slice(0, 8)
}

export const executeMemoryTool = async (folderId: string, call: ToolUseBlock, context: ToolContext): Promise<ToolResponse> => {
  const { input, name } = call
  const { question, sessionId, signal, compactedHistory } = context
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
    if (!query) { return fail('Provide a search query.') }
    const hits = await searchMemory(folderId, query, scope, context)
    const images = hits.some(hit => 'file_id' in hit && hit.file_id)
    return ok('Search complete. Use mem_entity with an entity name to read its card. Use mem_fetch with the session_id and message_id of a conversation hit to read its original context.' +
      (images ? ' Image candidates are approximate. Call chat_file_read with file_id to see the image.' : ''), hits)
  }
  if (name === 'mem_fetch') {
    const targetSessionId = argument(input, 'session_id', 256)
    const messageId = argument(input, 'message_id', 256)
    const { before = 2, after = 2, offset = 0 } = (input ?? {}) as Record<string, unknown>
    if (!targetSessionId || !messageId || typeof before !== 'number' || typeof after !== 'number' ||
        typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        ![before, after].every((count) => Number.isInteger(count) && count >= 0 && count <= MAX_CONTEXT_MESSAGES)) {
      return fail(`Provide a conversation hit, with before and after whole numbers from 0 to ${MAX_CONTEXT_MESSAGES}.`)
    }
    const result = await fetchTranscript(folderId, { sessionId: targetSessionId, messageId, before, after, offset }, context, memory.enabled)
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
    /(?:吗[？?]?|[？?])\s*$/.test(request) && !/(?:帮我|替我|为我|给我|for me)/i.test(request))) {
    return fail('The current request does not authorize this operation. No changes were made.')
  }
  const sourceId = `${sessionId}:${question.id}`

  if (name === 'mem_remember' && (allowRemember.test(request) || canEditMemory(request))) {
    const text = argument(input, 'text', Infinity).replace(/\s+/g, ' ')
    const replaceNeedle = normalized(argument(input, 'replace', Infinity))
    if (!text) {
      return fail('Provide a valid memory entry.')
    }
    const lines = memory.pinned ? memory.pinned.split('\n') : []
    if (replaceNeedle) {
      const idx = lines.findIndex((line) => normalized(line).includes(replaceNeedle))
      if (idx >= 0) {
        const updated = lines.map((line, i) => i === idx ? text : line)
        const pinned = updated.join('\n')
        saveChatMemory({ pinned }, folderId)
        return ok('Updated pinned memory.', { previous: lines[idx], text })
      }
    }
    if (lines.some((line) => normalized(line) === normalized(text))) {
      return ok('This entry is already in pinned memory.', { text })
    }
    const pinned = [...lines, text].join('\n')
    saveChatMemory({ pinned }, folderId)
    return ok('Saved to pinned memory.', { text })
  }

  if (name === 'mem_section' && canEditMemory(request)) {
    const section = argument(input, 'section', 24) as MemorySection
    const mode = argument(input, 'mode', 12)
    const content = argument(input, 'content', SECTION_LIMIT)
    if (!SECTION_KEYS.includes(section)) {
      return fail(`Invalid section. Choose one of: ${SECTION_KEYS.join(', ')}.`)
    }
    if (mode !== 'replace' && mode !== 'append' && mode !== 'clear') {
      return fail('Mode must be replace, append, or clear.')
    }
    const currentText = memory.sections[section] ?? ''
    let nextText = ''
    if (mode === 'replace') {
      if (!content) { return fail('Provide content when mode is replace.') }
      nextText = content.slice(0, SECTION_LIMIT).trimEnd()
    } else if (mode === 'append') {
      if (!content) { return fail('Provide content when mode is append.') }
      nextText = currentText.trim()
        ? `${currentText.trim()}\n${content}`.slice(0, SECTION_LIMIT).trimEnd()
        : content.slice(0, SECTION_LIMIT).trimEnd()
    }
    const prevSources = memory.sectionSources[section] ?? []
    const nextSectionSources = { ...memory.sectionSources }
    if (nextText) {
      nextSectionSources[section] = [...new Set([sourceId, ...prevSources])].slice(0, 50)
    } else {
      nextSectionSources[section] = []
    }
    saveChatMemory({
      sections: { ...memory.sections, [section]: nextText },
      sectionSources: nextSectionSources,
    }, folderId)
    return ok(`Updated section "${section}".`, { section, mode, text: nextText })
  }

  if (name === 'mem_entity_upsert' && canEditMemory(request)) {
    const entityName = argument(input, 'name', 80)
    const text = argument(input, 'text', 4000)
    const aliases = stringList(input, 'aliases', 8, 80)
    const mode = argument(input, 'mode', 12) || 'append'
    if (!entityName || !text) {
      return fail('Provide both entity name and text.')
    }
    const keys = new Set([entityName, ...aliases].map(normalized).filter(Boolean))
    const existingIdx = memory.entities.findIndex((item) =>
      [item.name, ...item.aliases].some((label) => keys.has(normalized(label)))
    )
    const nextEntities = [...memory.entities]
    if (existingIdx >= 0) {
      const existing = nextEntities[existingIdx]
      const mergedAliases = [...new Set([
        ...existing.aliases,
        ...(normalized(entityName) !== normalized(existing.name) ? [entityName] : []),
        ...aliases,
      ])].filter((alias) => normalized(alias) !== normalized(existing.name))
      nextEntities[existingIdx] = {
        name: existing.name,
        aliases: mergedAliases,
        text: mode === 'replace' ? text : mergeEntityText(existing.text, text),
        ...(mode === 'replace' ? {} : { sources: [sourceId, ...(existing.sources ?? [existing.source])] }),
        source: sourceId,
      }
      saveChatMemory({ entities: nextEntities }, folderId)
      return ok('Updated existing entity.', { name: existing.name })
    }
    const created = {
      name: entityName,
      aliases: aliases.filter((alias) => normalized(alias) !== normalized(entityName)),
      text,
      source: sourceId,
    }
    saveChatMemory({ entities: [created, ...nextEntities] }, folderId)
    return ok('Created entity.', { name: created.name })
  }

  if (name === 'mem_observe' && (allowObserve.test(request) || canEditMemory(request))) {
    const text = argument(input, 'text', 600)
    const confidence = argument(input, 'confidence', 12) as Observation['confidence']
    const matchNeedle = normalized(argument(input, 'match', 300))
    if (!text || (confidence !== 'confirmed' && confidence !== 'observed' && confidence !== 'tentative')) {
      return fail('Provide observation text and a valid confidence level.')
    }
    const now = Date.now()
    let existingIdx = -1
    if (matchNeedle) {
      existingIdx = memory.observations.findIndex((item) => normalized(item.text).includes(matchNeedle))
    }
    if (existingIdx < 0) {
      existingIdx = findSimilarObservationIndex(memory.observations, text, 0.55)
    }
    if (existingIdx >= 0) {
      const existing = memory.observations[existingIdx]
      const nextWeight = Math.min(99, observationWeight(existing) + 1)
      const updated: Observation = {
        text: matchNeedle ? text : mergeEntityText(existing.text, text, 600),
        confidence: higherConfidence(existing.confidence, confidence),
        source: sourceId,
        weight: nextWeight,
        lastSeenAt: now,
      }
      const rest = memory.observations.filter((_, idx) => idx !== existingIdx)
      saveChatMemory({ observations: [updated, ...rest] }, folderId)
      return ok('Reinforced and updated existing observation.', { text: updated.text, confidence: updated.confidence, weight: nextWeight })
    }
    const created: Observation = { text, confidence, source: sourceId, weight: 1, lastSeenAt: now }
    saveChatMemory({ observations: [created, ...memory.observations] }, folderId)
    return ok('Behavioral observation saved.', { text, confidence, weight: 1 })
  }

  if (name === 'mem_forget' && (allowForget.test(request) || canEditMemory(request))) {
    const rawNeedle = argument(input, 'text', 500)
    const needle = normalized(rawNeedle)
    const target = argument(input, 'target', 16) || 'all'
    const sectionKey = argument(input, 'section', 24) as MemorySection | ''
    if (!needle || needle.length < 2) {
      return fail('Provide at least 2 characters identifying the memory to remove.')
    }

    // 1. Pinned memory
    if (target === 'pinned' || target === 'all') {
      const lines = memory.pinned.split('\n')
      const exact = lines.filter((line) => normalized(line) === needle)
      const matches = exact.length ? exact : lines.filter((line) => normalized(line).includes(needle))
      if (matches.length === 1) {
        saveChatMemory({ pinned: lines.filter((line) => line !== matches[0]).join('\n') }, folderId)
        return ok('Removed the matching pinned entry.', { layer: 'pinned', text: matches[0] })
      }
      if (matches.length > 1 && target === 'pinned') {
        return fail('Several pinned entries match. Ask the user which one to remove.')
      }
    }

    // 2. Entity
    if (target === 'entity' || target === 'all') {
      const exact = memory.entities.filter((entry) =>
        [entry.name, ...entry.aliases].some((label) => normalized(label) === needle)
      )
      const matches = exact.length ? exact : memory.entities.filter((entry) =>
        [entry.name, ...entry.aliases, entry.text].some((fieldText) => normalized(fieldText).includes(needle))
      )
      if (matches.length === 1) {
        saveChatMemory({ entities: memory.entities.filter((entry) => entry !== matches[0]) }, folderId)
        return ok('Removed the matching entity.', { layer: 'entity', name: matches[0].name })
      }
      if (matches.length > 1 && target === 'entity') {
        return fail('Several entities match. Ask the user which one to remove.')
      }
    }

    // 3. Observation
    if (target === 'observation' || target === 'all') {
      const exact = memory.observations.filter((item) => normalized(item.text) === needle)
      const matches = exact.length ? exact : memory.observations.filter((item) => normalized(item.text).includes(needle))
      if (matches.length === 1) {
        saveChatMemory({ observations: memory.observations.filter((item) => item !== matches[0]) }, folderId)
        return ok('Removed the matching observation.', { layer: 'observation', text: matches[0].text })
      }
      if (matches.length > 1 && target === 'observation') {
        return fail('Several observations match. Ask the user which one to remove.')
      }
    }

    // 4. Sections
    if (target === 'section' || target === 'all') {
      const keysToCheck = sectionKey && SECTION_KEYS.includes(sectionKey) ? [sectionKey] : [...SECTION_KEYS]
      const hits: { key: MemorySection; lines: string[]; removed: string[] }[] = []
      for (const key of keysToCheck) {
        const currentText = memory.sections[key]
        if (!currentText || !normalized(currentText).includes(needle)) { continue }
        const lines = currentText.split('\n')
        const removed = lines.filter((line) => normalized(line).includes(needle))
        if (removed.length) {
          hits.push({ key, lines: lines.filter((line) => !normalized(line).includes(needle)), removed })
        }
      }
      if (hits.length === 1) {
        const hit = hits[0]
        const nextText = hit.lines.join('\n').trim()
        const nextSectionSources = { ...memory.sectionSources }
        if (!nextText) {
          nextSectionSources[hit.key] = []
        }
        saveChatMemory({
          sections: { ...memory.sections, [hit.key]: nextText },
          sectionSources: nextSectionSources,
        }, folderId)
        return ok(`Removed matching lines from section "${hit.key}".`, { layer: 'section', section: hit.key, removed: hit.removed })
      }
      if (hits.length > 1) {
        return fail(`Multiple sections match (${hits.map((h) => h.key).join(', ')}). Specify the target section.`)
      }
    }

    return fail('No matching memory entry was found.')
  }

  if (name === 'mem_dream') {
    if (action === 'run' && /(?:运行|启动|跑|整理|run|start).{0,12}(?:dream|记忆)|dream.{0,12}(?:一次|整理|现在)/i.test(request)) {
      const result = await runDream(folderId, () => !signal.aborted && readMemory(folderId).enabled)
      if (result === 'unconfigured') { return fail('Choose a configured model in Chat memory → Dream before running Dream.') }
      if (result === 'failed' || result === 'busy') {
        return fail(result === 'busy' ? 'Dream is already running.' : 'Dream consolidation failed. Its prior progress was retained.')
      }
      if (result === 'selectionRequired') {
        return fail('For the first Dream run, select up to 10 conversations in the Dream section of chat memory settings.')
      }
      if (result === 'unchanged') { return ok('Dream processed the new turns. Memory content was unchanged.') }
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
