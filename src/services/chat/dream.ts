import { create } from 'zustand'
import { ApiError, streamMessage } from '../api/client.js'
import { isRetryableApiError } from '../api/errors.js'
import { useSettings } from '../settings.js'
import {
  dedupeEntities, findSimilarObservationIndex, higherConfidence, isObservationActive,
  mergeEntityText, monthKey, observationWeight, readMemory, saveChatMemory, SECTION_KEYS, SECTION_LIMIT,
  type DreamCheckpoint, type MemoryEntity, type MemorySection, type MemoryVault, type Observation,
} from './memory.js'
import { loadRecallSessions } from './recall.js'
import { splitMemorySources } from './memorySources.js'
import { DREAM_EXTRACT_PROMPT, DREAM_MERGE_PROMPT } from './memoryPrompts.js'

const MINUTE = 60_000
const BATCH_SIZE = 6
export const DREAM_SELECTION_LIMIT = 10
const TURNS_PER_EXTRACTION = 24
const LOCK_NAME = 'chat-demo:memory-dream'
type DreamResult = 'saved' | 'empty' | 'busy' | 'failed' | 'selectionRequired'

export const useDreamState = create<{ running: boolean; result: DreamResult | null; detail: string }>(() => ({
  running: false, result: null, detail: '',
}))

export const isDreamDue = (now: number, lastDream: number, lastActivity: number) => {
  const threshold = new Date(now)
  threshold.setHours(3, 0, 0, 0)
  const dayStart = new Date(now).setHours(0, 0, 0, 0)
  return now >= +threshold && lastDream < dayStart &&
    now - lastDream >= 360 * MINUTE && now - lastActivity >= 15 * MINUTE
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const object = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error('Invalid Dream object')
  }
  return value
}

const clipText = (value: unknown, max: number): string => {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max).trimEnd() : trimmed
}

const extractJsonObject = (raw: string): Record<string, unknown> => {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced ? fenced[1] : trimmed).trim()
  try {
    return object(JSON.parse(candidate))
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return object(JSON.parse(candidate.slice(start, end + 1)))
    }
    throw new Error('Dream response was not valid JSON')
  }
}

const requestJsonOnce = async (apiKey: string, system: string, input: unknown) => {
  let output = ''
  let stopReason: string | null = null
  const stream = streamMessage(apiKey, {
    model: 'deepseek-flash', system, max_tokens: 8_192,
    messages: [{ role: 'user', content: JSON.stringify(input) }],
    thinking: { type: 'disabled' }, tools: [],
  }, AbortSignal.timeout(120_000))
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      output += event.delta.text
      if (output.length > 64_000) {
        throw new Error('Dream response too long')
      }
    }
    if (event.type === 'message_delta') {
      stopReason = event.delta.stop_reason
    }
  }
  if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') {
    throw new Error(`Dream response interrupted (${stopReason ?? 'incomplete'})`)
  }
  return extractJsonObject(output)
}

const requestJson = async (apiKey: string, system: string, input: unknown, canCommit: () => boolean) => {
  try {
    return await requestJsonOnce(apiKey, system, input)
  } catch (error) {
    if (!canCommit()) {
      throw new Error('Dream paused')
    }
    const retryable = error instanceof ApiError
      ? error.kind === 'interrupted' || isRetryableApiError(error)
      : error instanceof Error && (error.name === 'TimeoutError' || /interrupted|valid JSON/i.test(error.message))
    if (!retryable) {
      throw error
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 2_000))
    if (!canCommit()) {
      throw new Error('Dream paused')
    }
    return await requestJsonOnce(apiKey, system, input)
  }
}

const parseConfidence = (value: unknown): Observation['confidence'] => {
  if (value === 'confirmed' || value === 'observed' || value === 'tentative') {
    return value
  }
  return 'observed'
}

const mergeVault = (
  old: MemoryVault,
  result: Record<string, unknown>,
  sources: Set<string>,
  sectionFallbackSources: ReadonlyMap<MemorySection, string[]>,
  nowMs: number,
  fallbackSeenAt: number
): MemoryVault => {
  const sections = { ...old.sections }
  const sectionSources = { ...old.sectionSources }
  const changes = isRecord(result.sections) ? result.sections : {}
  const references = isRecord(result.sectionSources) ? result.sectionSources : {}
  for (const key of SECTION_KEYS) {
    if (Object.hasOwn(changes, key) && typeof changes[key] === 'string') {
      const value = splitMemorySources(clipText(changes[key], SECTION_LIMIT))
      const changed = value.text !== old.sections[key]
      const rawRefs = Array.isArray(references[key]) ? references[key] : []
      const reported = references[key] === undefined
        ? (changed ? [] : sectionSources[key] ?? [])
        : rawRefs.slice(0, 50).map((source) => clipText(source, 160)).filter(Boolean)
      let verified = [...new Set([...reported, ...value.sources])]
        .filter((source) => sources.has(source)).slice(0, 50)
      if (value.text && changed && !verified.length) {
        const fallback = [
          ...(sectionFallbackSources.get(key) ?? []),
          ...(old.sectionSources[key] ?? []),
        ].filter((source) => sources.has(source))
        verified = [...new Set(fallback)].slice(0, 50)
      }
      if (!value.text || !changed || verified.length) {
        sections[key] = value.text
        sectionSources[key] = value.text ? verified : []
      }
    }
  }
  const observations: Observation[] = []
  if (Array.isArray(result.observations)) {
    const matchedOld = new Set<number>()
    for (const value of result.observations.slice(0, 50)) {
      if (!isRecord(value)) { continue }
      const source = clipText(value.source, 160)
      const content = splitMemorySources(clipText(value.text, 600)).text
      if (!content || !sources.has(source)) { continue }
      const conf = parseConfidence(value.confidence)
      const modelWeight = typeof value.weight === 'number' && Number.isFinite(value.weight) && value.weight >= 1
        ? Math.min(99, Math.round(value.weight))
        : 0
      const reinforcedFlag = value.reinforced === true

      // Match against existing observations to preserve 30-day decay clock or increment weight on reinforcement
      let oldIdx = old.observations.findIndex((item, idx) =>
        !matchedOld.has(idx) && item.source === source && item.text.trim() === content
      )
      if (oldIdx < 0) {
        oldIdx = old.observations.findIndex((item, idx) =>
          !matchedOld.has(idx) && item.source === source
        )
      }
      if (oldIdx < 0) {
        const candidateIdx = findSimilarObservationIndex(old.observations, content, 0.55)
        if (candidateIdx >= 0 && !matchedOld.has(candidateIdx)) {
          oldIdx = candidateIdx
        }
      }

      let nextWeight: number
      let nextLastSeenAt: number
      let nextConf: Observation['confidence'] = conf
      if (oldIdx >= 0) {
        matchedOld.add(oldIdx)
        const prev = old.observations[oldIdx]
        const prevWeight = observationWeight(prev)
        const prevSeen = prev.lastSeenAt ?? fallbackSeenAt
        const changed = prev.text.trim() !== content || prev.source !== source
        const reinforced = reinforcedFlag || changed || modelWeight > prevWeight
        nextWeight = reinforced ? Math.min(99, Math.max(prevWeight + 1, modelWeight)) : prevWeight
        nextLastSeenAt = reinforced ? nowMs : prevSeen
        if (reinforced && nextWeight >= 3) {
          nextConf = higherConfidence(conf, 'confirmed')
        }
      } else {
        nextWeight = Math.max(1, modelWeight || 1)
        nextLastSeenAt = nowMs
      }

      // Deduplicate against already accepted observations in this batch
      const dupIdx = findSimilarObservationIndex(observations, content, 0.62)
      if (dupIdx >= 0) {
        const existing = observations[dupIdx]
        const combinedWeight = Math.min(99, observationWeight(existing) + nextWeight)
        observations[dupIdx] = {
          text: mergeEntityText(existing.text, content, 600),
          confidence: higherConfidence(existing.confidence, nextConf),
          source,
          weight: combinedWeight,
          lastSeenAt: Math.max(existing.lastSeenAt ?? nowMs, nextLastSeenAt),
        }
      } else {
        observations.push({
          text: content,
          confidence: nextConf,
          source,
          weight: nextWeight,
          lastSeenAt: nextLastSeenAt,
        })
      }
    }
  } else {
    observations.push(...old.observations)
  }

  const rawEntities = Array.isArray(result.entities)
    ? result.entities.slice(0, 50).flatMap((value): MemoryEntity[] => {
        if (!isRecord(value)) { return [] }
        const source = clipText(value.source, 160)
        const name = clipText(value.name, 80)
        const content = splitMemorySources(clipText(value.text, 600)).text
        if (!name || !content || !sources.has(source)) { return [] }
        const aliases = Array.isArray(value.aliases)
          ? value.aliases.slice(0, 8).map((alias) => clipText(alias, 80)).filter(Boolean)
          : []
        return [{ name, aliases, text: content, source }]
      })
    : old.entities
  const entities = dedupeEntities(rawEntities, 50)
  return { sections, sectionSources, observations: observations.slice(0, 50), entities }
}

const prepareBatch = async (
  folderId: string, checkpoints: Record<string, DreamCheckpoint>, skipped: string[],
  selectedIds?: ReadonlySet<string>, includeAssistantReplies = false
) => {
  const sessions = await loadRecallSessions(folderId, undefined, Infinity, selectedIds, includeAssistantReplies)
  return sessions.reverse().flatMap((session) => {
    if (skipped.includes(session.id)) {
      return []
    }
    const previous = checkpoints[session.id]
    const checkpointIndex = previous ? session.turnIds.indexOf(previous.messageId) : -1
    const first = checkpointIndex + 1
    if (first === session.turns.length) {
      return []
    }
    const turns = session.turns.slice(first, first + TURNS_PER_EXTRACTION).map((turn, index) => {
      const position = first + index
      const assistantText = session.assistantReplies?.[position]
      return {
        source: `${session.id}:${session.turnIds[position]}`,
        date: new Date(session.turnTimes[position]).toLocaleDateString('sv-SE'),
        text: turn.length > 900 ? `${turn.slice(0, 540)}[TL;DR]${turn.slice(-360)}` : turn,
        ...(assistantText ? { assistantText } : {}),
      }
    })
    return [{
      id: session.id, date: session.date, turns,
      title: session.title,
      previousDigest: checkpointIndex >= 0 ? previous.digest : '',
      messageId: session.turnIds[first + turns.length - 1],
      more: first + turns.length < session.turns.length,
    }]
  })
}

export const dreamPendingCount = async (folderId: string) => {
  const memory = readMemory(folderId)
  return (await prepareBatch(folderId, memory.checkpoints, memory.skippedSessions)).length
}

export const loadDreamCandidates = async (folderId: string) => {
  const memory = readMemory(folderId)
  return (await prepareBatch(folderId, memory.checkpoints, [])).reverse().map(({ id, date, title }) => ({
    id, date, title, skipped: memory.skippedSessions.includes(id),
  }))
}

export type DreamOptions = { automatic?: boolean; sessionIds?: readonly string[] }

const processBatch = async (folderId: string, apiKey: string, canCommit: () => boolean, options: DreamOptions) => {
  const previous = readMemory(folderId)
  const firstRun = previous.dreamNeedsSelection || previous.log.length === 0
  const selected = options.sessionIds ?? previous.nextDreamSessionIds
  if (firstRun && !selected?.length) {
    return 'selectionRequired'
  }
  const selectedIds = selected === null ? undefined : new Set(selected.slice(0, DREAM_SELECTION_LIMIT))
  const pending = await prepareBatch(
    folderId, previous.checkpoints, options.automatic ? previous.skippedSessions : [], selectedIds, true
  )
  const batch = selectedIds ? pending : pending.slice(0, BATCH_SIZE)
  if (!batch.length) {
    return 'empty'
  }
  const checkpoints = { ...previous.checkpoints }
  const oldVault: MemoryVault = {
    sections: { ...previous.sections }, sectionSources: { ...previous.sectionSources },
    observations: previous.observations, entities: previous.entities,
  }
  const now = new Date()
  const month = monthKey(now)
  if (month !== previous.month && oldVault.sections.thisMonth) {
    const archived = `${previous.month}\n${oldVault.sections.thisMonth}`
    oldVault.sections.earlierMonths = `${archived}\n\n${oldVault.sections.earlierMonths}`.slice(0, SECTION_LIMIT)
    oldVault.sections.thisMonth = ''
    oldVault.sectionSources.earlierMonths = [...new Set([
      ...(oldVault.sectionSources.thisMonth ?? []), ...(oldVault.sectionSources.earlierMonths ?? []),
    ])].slice(0, 50)
    delete oldVault.sectionSources.thisMonth
  }
  const sources = new Set([
    ...[...oldVault.observations, ...oldVault.entities].map((item) => item.source),
    ...Object.values(oldVault.sectionSources).flat(),
  ])
  const nowMs = now.getTime()
  const fallbackSeenAt = previous.lastDream || nowMs
  const existingEntities = oldVault.entities.map(({ name, aliases }) => ({ name, aliases }))
  const existingObservations = oldVault.observations.map((obs) => ({
    text: obs.text,
    weight: observationWeight(obs),
    dormant: !isObservationActive(obs, nowMs, fallbackSeenAt),
  }))
  const extracts = []
  const sectionFallbackSources = new Map<MemorySection, string[]>()
  for (const session of batch) {
    if (!canCommit()) {
      throw new Error('Dream paused')
    }
    const known = new Set(session.turns.map((turn) => turn.source))
    const result = await requestJson(apiKey, DREAM_EXTRACT_PROMPT, {
      title: session.title, date: session.date, previousDigest: session.previousDigest, turns: session.turns,
      existingEntities, existingObservations,
    }, canCommit)
    const rawFindings = Array.isArray(result.findings) ? result.findings.slice(0, 12) : []
    const findings = rawFindings.flatMap((value) => {
      if (!isRecord(value)) { return [] }
      const source = clipText(value.source, 160)
      const content = clipText(value.text, 400)
      const section = clipText(value.section, 32)
      if (!source || !known.has(source) || !content || !section) { return [] }
      return [{
        section, text: content, source,
        name: clipText(value.name, 80),
        confidence: parseConfidence(value.confidence),
      }]
    })
    for (const item of findings) {
      sources.add(item.source)
      if (SECTION_KEYS.includes(item.section as MemorySection)) {
        const key = item.section as MemorySection
        const existing = sectionFallbackSources.get(key) ?? []
        existing.push(item.source)
        sectionFallbackSources.set(key, existing)
      }
    }
    extracts.push(...findings)
    checkpoints[session.id] = { messageId: session.messageId, digest: clipText(result.digest, 1_200) }
  }
  const mergeInputVault = {
    sections: oldVault.sections,
    sectionSources: oldVault.sectionSources,
    observations: oldVault.observations.map((obs) => ({
      text: obs.text,
      confidence: obs.confidence,
      source: obs.source,
      weight: observationWeight(obs),
      lastSeen: new Date(obs.lastSeenAt ?? fallbackSeenAt).toLocaleDateString('sv-SE'),
      dormant: !isObservationActive(obs, nowMs, fallbackSeenAt),
    })),
    entities: oldVault.entities,
  }
  const vault = extracts.length
    ? mergeVault(oldVault, await requestJson(apiKey, DREAM_MERGE_PROMPT, {
      today: now.toLocaleDateString('sv-SE'), month, oldVault: mergeInputVault, findings: extracts,
    }, canCommit), sources, sectionFallbackSources, nowMs, fallbackSeenAt)
    : oldVault
  if (!canCommit()) {
    throw new Error('Dream paused')
  }
  const current = readMemory(folderId)
  if (JSON.stringify(current.sections) !== JSON.stringify(previous.sections) ||
    JSON.stringify(current.sectionSources) !== JSON.stringify(previous.sectionSources) ||
    JSON.stringify(current.observations) !== JSON.stringify(previous.observations) ||
    JSON.stringify(current.entities) !== JSON.stringify(previous.entities) ||
    JSON.stringify(current.skippedSessions) !== JSON.stringify(previous.skippedSessions)) {
    throw new Error('Memory was edited during Dream')
  }
  const more = pending.length > batch.length || batch.some((session) => session.more)
  const processed = new Set(batch.map((session) => session.id))
  const remainingSelection = current.nextDreamSessionIds?.filter((id) => !processed.has(id))
  const at = Date.now()
  saveChatMemory({
    ...vault, checkpoints, month,
    dreamNeedsSelection: false,
    ...(remainingSelection ? { nextDreamSessionIds: remainingSelection.length ? remainingSelection : null } : {}),
    ...(firstRun || selectedIds || !more ? { lastDream: at } : {}),
    log: [{ at, sessions: batch.length }, ...current.log].slice(0, 25),
  }, folderId)
  return 'saved'
}

export const runDream = async (
  folderId: string, apiKey: string, canCommit: () => boolean = () => true, options: DreamOptions = {}
): Promise<DreamResult> => {
  if (useDreamState.getState().running) {
    return 'busy'
  }
  const canSave = () => useSettings.getState().apiKey === apiKey && canCommit()
  useDreamState.setState({ running: true, result: null, detail: '' })
  let result: DreamResult = 'failed'
  let detail = ''
  const run = async (): Promise<DreamResult> => {
    if (!canSave()) {
      return 'busy'
    }
    return await processBatch(folderId, apiKey, canSave, options)
  }
  try {
    result = navigator.locks
      ? await navigator.locks.request(`${LOCK_NAME}:${folderId}`, { ifAvailable: true }, (lock) => lock ? run() : 'busy')
      : await run()
  } catch (error) {
    result = 'failed'
    detail = error instanceof Error ? error.message : String(error)
  } finally {
    useDreamState.setState({ running: false, result, detail })
  }
  return result
}
