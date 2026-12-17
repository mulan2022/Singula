import { create } from 'zustand'
import { buildRecentRecall, findRccPatch, loadRecallSessions, tokenize } from './recall.js'
import { semanticSearch } from './semanticRecall.js'
import { publicMemoryPayload, splitMemorySources, withoutMemorySources } from './memorySources.js'
import { chatMemoryInstructions, hasChatRecallInstructions } from './memoryPrompts.js'
import type { ChatMemoryFrame, RccSnapshot } from './types.js'
import {
  CHAT_MEMORY_STORAGE_KEY as STORAGE_KEY,
  getActiveFolderId,
  readFolderValue,
  scopedStorageKey,
  writeFolderValue,
} from './folderStorage.js'

export const SECTION_KEYS = ['personal', 'work', 'thisMonth', 'earlierMonths', 'taste', 'tips'] as const
export type MemorySection = (typeof SECTION_KEYS)[number]
export const OBSERVATION_DECAY_DAYS = 30
export const OBSERVATION_DECAY_MS = OBSERVATION_DECAY_DAYS * 24 * 60 * 60 * 1000
export type Observation = {
  text: string
  confidence: 'confirmed' | 'observed' | 'tentative'
  source: string
  /** Reinforcement weight (starts at 1; increments when similar observations repeat). */
  weight?: number
  /** Timestamp (ms) of creation or latest reinforcement; used for 30-day dormancy decay. */
  lastSeenAt?: number
}
export type MemoryEntity = { name: string; aliases: string[]; text: string; source: string }
export type DreamCheckpoint = { messageId: string; digest: string }
export type MemoryVault = {
  sections: Record<MemorySection, string>
  sectionSources: Partial<Record<MemorySection, string[]>>
  observations: Observation[]
  entities: MemoryEntity[]
}
export type ChatMemory = MemoryVault & {
  enabled: boolean
  semanticPeer?: string
  semanticLibrary?: string
  recallMode?: 'bm25' | 'rag'
  autoDream: boolean
  pinned: string
  month: string
  lastDream: number
  checkpoints: Record<string, DreamCheckpoint>
  skippedSessions: string[]
  nextDreamSessionIds: string[] | null
  dreamNeedsSelection: boolean
  log: { at: number; sessions: number }[]
}

export const PINNED_LIMIT = 4_000
export const SECTION_LIMIT = 2_000
const emptySections: MemoryVault['sections'] = {
  personal: '', work: '', thisMonth: '', earlierMonths: '', taste: '', tips: '',
}
export const monthKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`

const normKey = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')

export const observationWeight = (obs: Pick<Observation, 'weight'>) =>
  typeof obs.weight === 'number' && Number.isFinite(obs.weight) && obs.weight >= 1
    ? Math.min(99, Math.round(obs.weight))
    : 1

export const isObservationActive = (
  obs: Pick<Observation, 'lastSeenAt'>, now = Date.now(), fallbackAt = now
) => {
  const seen = typeof obs.lastSeenAt === 'number' && Number.isFinite(obs.lastSeenAt) && obs.lastSeenAt > 0
    ? obs.lastSeenAt
    : fallbackAt
  return now - seen < OBSERVATION_DECAY_MS
}

const CONFIDENCE_RANK: Record<Observation['confidence'], number> = {
  confirmed: 3, observed: 2, tentative: 1,
}

export const higherConfidence = (
  a: Observation['confidence'], b: Observation['confidence']
): Observation['confidence'] => (CONFIDENCE_RANK[a] >= CONFIDENCE_RANK[b] ? a : b)

export const activeObservationsForPrompt = (
  observations: readonly Observation[], now = Date.now(), fallbackAt = now, limit = 12
) =>
  observations
    .filter((obs) => obs.text.trim() && isObservationActive(obs, now, fallbackAt))
    .sort((a, b) =>
      observationWeight(b) - observationWeight(a) ||
      CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
      (b.lastSeenAt ?? fallbackAt) - (a.lastSeenAt ?? fallbackAt)
    )
    .slice(0, limit)

export const observationSimilarity = (a: string, b: string): number => {
  const na = normKey(a)
  const nb = normKey(b)
  if (!na || !nb) { return 0 }
  if (na === nb) { return 1 }
  if (na.length >= 10 && nb.length >= 10 && (na.includes(nb) || nb.includes(na))) { return 0.85 }
  const ta = new Set(tokenize(na))
  const tb = new Set(tokenize(nb))
  if (ta.size < 2 || tb.size < 2) { return 0 }
  let overlap = 0
  for (const token of ta) {
    if (tb.has(token)) { overlap += 1 }
  }
  if (overlap < 2) { return 0 }
  const union = ta.size + tb.size - overlap
  const jaccard = overlap / union
  const containment = overlap / Math.min(ta.size, tb.size)
  return Math.max(jaccard, containment * 0.8)
}

export const findSimilarObservationIndex = (
  observations: readonly Observation[], candidateText: string, threshold = 0.55
): number => {
  let bestIndex = -1
  let bestScore = threshold
  for (let i = 0; i < observations.length; i += 1) {
    const score = observationSimilarity(observations[i].text, candidateText)
    if (score >= bestScore) {
      bestScore = score
      bestIndex = i
    }
  }
  return bestIndex
}

export const mergeEntityText = (base: string, addition: string, max = 600): string => {
  const a = base.trim()
  const b = addition.trim()
  if (!a) { return b.slice(0, max).trimEnd() }
  if (!b) { return a.slice(0, max).trimEnd() }
  const na = normKey(a)
  const nb = normKey(b)
  if (na.includes(nb)) { return a.slice(0, max).trimEnd() }
  if (nb.includes(na)) { return b.slice(0, max).trimEnd() }
  const joined = `${a}\n${b}`
  return joined.length > max ? joined.slice(0, max).trimEnd() : joined
}

export const entityMatchesKey = (entity: Pick<MemoryEntity, 'name' | 'aliases'>, keys: ReadonlySet<string>) =>
  [entity.name, ...entity.aliases].some((label) => {
    const k = normKey(label)
    return k.length > 0 && keys.has(k)
  })

export const dedupeEntities = (entities: readonly MemoryEntity[], limit = 50): MemoryEntity[] => {
  const merged: MemoryEntity[] = []
  for (const raw of entities) {
    const name = raw.name.trim().slice(0, 80)
    const text = splitMemorySources(raw.text).text.trim().slice(0, 600)
    if (!name || !text) { continue }
    const aliases = [...new Set(raw.aliases.map((alias) => alias.trim().slice(0, 80)).filter(Boolean))]
      .filter((alias) => normKey(alias) !== normKey(name))
      .slice(0, 8)
    const keys = new Set([name, ...aliases].map(normKey).filter(Boolean))
    const existingIndex = merged.findIndex((item) => entityMatchesKey(item, keys))
    if (existingIndex < 0) {
      merged.push({ name, aliases, text, source: raw.source })
      continue
    }
    const existing = merged[existingIndex]
    const existingNameKey = normKey(existing.name)
    const aliasMap = new Map<string, string>()
    for (const candidate of [...existing.aliases, name, ...aliases]) {
      const k = normKey(candidate)
      if (k && k !== existingNameKey && !aliasMap.has(k)) {
        aliasMap.set(k, candidate)
      }
    }
    merged[existingIndex] = {
      name: existing.name,
      aliases: [...aliasMap.values()].slice(0, 8),
      text: mergeEntityText(existing.text, text, 600),
      source: raw.source || existing.source,
    }
  }
  return merged.slice(0, limit)
}

const cleanStoredMemory = (memory: ChatMemory): ChatMemory => {
  const sections = { ...memory.sections }
  const sectionSources: MemoryVault['sectionSources'] = {}
  for (const key of SECTION_KEYS) {
    const { text, sources } = splitMemorySources(sections[key])
    sections[key] = text
    const combined = [...new Set([...(memory.sectionSources[key] ?? []), ...sources])]
    if (text.trim() && combined.length) {
      sectionSources[key] = combined
    }
  }
  return {
    ...memory,
    pinned: splitMemorySources(memory.pinned).text,
    sections, sectionSources,
    observations: memory.observations.map((item) => ({
      ...item,
      text: splitMemorySources(item.text).text,
      weight: observationWeight(item),
      ...(typeof item.lastSeenAt === 'number' && Number.isFinite(item.lastSeenAt) && item.lastSeenAt > 0
        ? { lastSeenAt: item.lastSeenAt }
        : memory.lastDream > 0 ? { lastSeenAt: memory.lastDream } : {}),
    })),
    entities: dedupeEntities(memory.entities),
  }
}

const loadMemory = (folderId: string, forUpdate: boolean): ChatMemory => {
  const defaults: ChatMemory = {
    enabled: false, autoDream: true, pinned: '', month: monthKey(new Date()), lastDream: 0,
    sections: emptySections, sectionSources: {}, observations: [], entities: [], checkpoints: {}, skippedSessions: [],
    nextDreamSessionIds: null, dreamNeedsSelection: false, log: [],
  }
  try {
    const stored = JSON.parse(readFolderValue(folderId, STORAGE_KEY) ?? 'null')
    if (stored === null) { return defaults }
    if (typeof stored !== 'object' || Array.isArray(stored)) { throw new Error('Invalid memory') }
    // Keep the single summary from v0.1.2 as an archive entry.
    const legacy = typeof stored.summary === 'string' ? stored.summary : ''
    delete stored.summary
    return cleanStoredMemory({
      ...defaults, ...stored,
      sections: { ...emptySections, earlierMonths: legacy, ...stored.sections },
    })
  } catch (error) {
    if (forUpdate) { throw error }
    return defaults
  }
}

export const readMemory = (folderId = getActiveFolderId()) => loadMemory(folderId, false)

export const useChatMemory = create<ChatMemory>(() => readMemory())

export const activateChatMemory = (folderId: string) => {
  useChatMemory.setState(readMemory(folderId), true)
}

export const saveChatMemory = (update: Partial<ChatMemory>, folderId = getActiveFolderId()) => {
  const next = cleanStoredMemory({ ...loadMemory(folderId, true), ...update })
  writeFolderValue(folderId, STORAGE_KEY, JSON.stringify(next))
  if (folderId === getActiveFolderId()) {
    useChatMemory.setState(next)
  }
}

export const syncChatMemory = (event: StorageEvent) => {
  if (event.key === scopedStorageKey(getActiveFolderId(), STORAGE_KEY) || event.key === null) {
    useChatMemory.setState(readMemory(), true)
  }
}

export const captureRcc = async (folderId: string, sessionId: string): Promise<RccSnapshot | null> => {
  if (!readMemory(folderId).enabled) {
    return null
  }
  const capturedAt = Date.now()
  const sessions = await loadRecallSessions(folderId, sessionId).catch(() => [])
  return { capturedAt, recent: buildRecentRecall(sessions) }
}

export const buildChatMemoryFrame = async (
  folderId: string, sessionId: string, snapshot: RccSnapshot | null | undefined,
  previousFrames: ChatMemoryFrame[], question: string, signal?: AbortSignal
): Promise<ChatMemoryFrame | undefined> => {
  const { enabled, pinned, sections, observations, entities, lastDream } = readMemory(folderId)
  if (!enabled) {
    return
  }
  const now = Date.now()
  const activeObservations = activeObservationsForPrompt(observations, now, lastDream || now)
    .map(({ text, confidence, weight }) => ({ text, confidence, weight: observationWeight({ weight }) }))
  const needsGuide = !previousFrames.some((frame) => frame.hasGuide)
  const recent = snapshot?.recent.length && !previousFrames.some((frame) => frame.hasRcc)
    ? snapshot.recent.map(({ date, title, quotes }) => ({ date, title, quotes }))
    : undefined
  const coveredIds = new Set(snapshot?.recent.map(({ id }) => id))
  const seenQuotes = new Set(previousFrames.flatMap(({ relatedQuote }) => relatedQuote ? [relatedQuote] : []))
  const hits = signal ? await semanticSearch(folderId, question, { exclude: sessionId, signal, auto: true }) : undefined
  if (signal?.aborted || !readMemory(folderId).enabled) { return }
  const relatedQuote = hits === undefined && snapshot && coveredIds.size && question.trim()
    ? findRccPatch(
        await loadRecallSessions(folderId, sessionId, coveredIds.size, coveredIds).catch(() => []),
        snapshot, question, seenQuotes
      )
    : undefined
  const needsRecallGuide = Boolean(recent || relatedQuote) ||
    (previousFrames.some((frame) => frame.hasRcc || frame.relatedQuote) &&
      !previousFrames.some((frame) => hasChatRecallInstructions(frame.instructions)))
  const hasVaultContent = Boolean(pinned || Object.values(sections).some(Boolean) || activeObservations.length)
  const currentVault = hasVaultContent
    ? { pinned, sections, ...(activeObservations.length ? { observations: activeObservations } : {}) }
    : null
  const vaultSnapshot = JSON.stringify(withoutMemorySources(currentVault))
  const previousVault = [...previousFrames].reverse().find((frame) => frame.vaultSnapshot !== undefined)
  const vaultChanged = vaultSnapshot !== publicMemoryPayload(previousVault?.vaultSnapshot ?? 'null')
  const query = question.toLowerCase()
  const relevantEntities = entities.filter((entity) =>
    [entity.name, ...entity.aliases].some((name) => name.length >= 2 && query.includes(name.toLowerCase()))
  ).slice(0, 4)
  if (!needsGuide && !needsRecallGuide && !vaultChanged && !relevantEntities.length && !hits?.length) {
    return
  }
  return {
    instructions: chatMemoryInstructions(needsGuide, needsRecallGuide),
    ...(needsGuide ? { hasGuide: true } : {}),
    payload: JSON.stringify({
      vault: vaultChanged ? withoutMemorySources(currentVault) : undefined,
      recent, relatedQuote,
      ...(hits?.length ? {
        retrieved: hits.map(({ role, title, text, created_at, file_id, name }) =>
          ({ role, title, text, created_at, file_id, name })),
        ...(hits.some(hit => hit.file_id) ? {
          imageReferences: 'Candidate matches only. Use chat_file_read with file_id to inspect an image before describing it. Use mem_search for additional visual matches.',
        } : {}),
      } : {}),
      entities: relevantEntities.length ? withoutMemorySources(relevantEntities) : undefined,
    }),
    ...(recent ? { hasRcc: true } : {}),
    ...(vaultChanged ? { vaultSnapshot } : {}),
    relatedQuote,
  }
}
