import { create } from 'zustand'
import { runDreamAgent, type DreamProgress } from './dreamAgent.js'
import { dreamTarget, dreamTargetCurrent, type DreamTarget } from './dreamModel.js'
import {
  mergeEntityText, findSimilarObservationIndex, higherConfidence, isObservationActive,
  monthKey, observationWeight, readMemory, saveChatMemory, SECTION_KEYS, SECTION_LIMIT,
  type DreamCheckpoint, type MemorySection, type MemoryVault, type Observation,
} from './memory.js'
import { loadRecallSessions, tokenize } from './recall.js'
import { splitMemorySources } from './memorySources.js'
import { DREAM_EXTRACT_PROMPT, DREAM_MERGE_PROMPT } from './memoryPrompts.js'

const MINUTE = 60_000
const BATCH_SIZE = 6
export const DREAM_SELECTION_LIMIT = 10
const TURNS_PER_EXTRACTION = 24
const LOCK_NAME = 'chat-demo:memory-dream'
type DreamResult = 'saved' | 'unchanged' | 'empty' | 'busy' | 'failed' | 'unconfigured' | 'selectionRequired'

export const useDreamState = create<{ running: boolean; progress?: DreamProgress; result: DreamResult | null; detail: string }>(() => ({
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

const reportProgress = (progress: DreamProgress) => useDreamState.setState({ progress })

const parseConfidence = (value: unknown): Observation['confidence'] => {
  if (value === 'confirmed' || value === 'observed' || value === 'tentative') {
    return value
  }
  return 'observed'
}

// Retrieve only related observations for Dream. Dormant records can be reinforced.
const relevantObservations = (observations: Observation[], text: string) => {
  const terms = new Set(tokenize(text))
  return observations.map((item, index) => {
    const keys = [...new Set(tokenize(item.text))]
    const hits = keys.filter(key => terms.has(key)).length
    return { item, index, score: hits / Math.sqrt(keys.length || 1) }
  }).filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, 16)
}

const mergeVault = (
  old: MemoryVault,
  result: Record<string, unknown>,
  sources: Set<string>,
  sectionFallbackSources: ReadonlyMap<MemorySection, string[]>,
  nowMs: number,
  candidates: ReturnType<typeof relevantObservations>,
  evidence: Set<string>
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
  // Omitted records, including dormant observations, remain intact.
  const observations = [...old.observations]
  if (Array.isArray(result.observations)) {
    for (const value of result.observations) {
      if (!isRecord(value)) { throw new Error('Invalid observation') }
      const source = clipText(value.source, 160)
      const text = splitMemorySources(clipText(value.text, 600)).text
      if (!text || !evidence.has(source)) { throw new Error('Invalid observation evidence') }
      const target = candidates.find(({ index }) => value.ref === 'o' + index)
      if (value.ref && !target) { throw new Error('Unknown observation reference') }
      const index = target?.index ?? findSimilarObservationIndex(observations, text)
      const prior = observations[index]
      const confidence = parseConfidence(value.confidence)
      if (!prior) {
        observations.push({ text, confidence, source, weight: 1, lastSeenAt: nowMs })
        continue
      }
      if (prior.text === text && prior.source === source) { continue }
      const weight = Math.min(99, observationWeight(prior) + Number(prior.source !== source))
      observations[index] = {
        text, source, weight, lastSeenAt: nowMs,
        confidence: higherConfidence(confidence, weight >= 3 ? 'confirmed' : prior.confidence),
      }
    }
  }

  const entities = [...old.entities]
  const labels = new Map<string, number>()
  const normalize = (label: string) => label.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
  entities.forEach((item, index) => {
    for (const label of [item.name, ...item.aliases]) { labels.set(normalize(label), index) }
  })
  const edited = new Set<number>()
  for (const value of Array.isArray(result.entities) ? result.entities : []) {
    const entry = object(value)
    const source = clipText(entry.source, 160)
    const name = clipText(entry.name, 80)
    const text = typeof entry.text === 'string' ? splitMemorySources(entry.text).text.trim() : ''
    if (!name || !text || text.length > 4000 || !evidence.has(source)) { throw new Error('Invalid entity evidence') }
    const aliases = Array.isArray(entry.aliases)
      ? entry.aliases.map(alias => clipText(alias, 80)).filter(Boolean) : []
    const targets = new Set([name, ...aliases].map(label => labels.get(normalize(label))).filter(i => i !== undefined))
    if (targets.size > 1) { throw new Error('Dream entity aliases match different cards') }
    const index = [...targets][0] ?? entities.length
    if (edited.has(index)) { throw new Error('Duplicate Dream card update') }
    edited.add(index)
    const prior = entities[index]
    const replacement = entry.replace
    let content = prior ? mergeEntityText(prior.text, text, Infinity) : text
    if (replacement !== undefined && replacement !== '') {
      if (!prior || typeof replacement !== 'string' || !replacement.trim() ||
        !prior.text.includes(replacement) || prior.text.indexOf(replacement) !== prior.text.lastIndexOf(replacement)) {
        throw new Error('Dream correction needs a unique exact passage')
      }
      content = prior.text.replace(replacement, () => text)
    }
    const sources = [...new Set([source, ...(prior?.sources ?? (prior ? [prior.source] : []))])]
    const canonical = prior?.name ?? name
    const names = [...new Set([...(prior?.aliases ?? []), name, ...aliases])]
      .filter(alias => normalize(alias) !== normalize(canonical))
    entities[index] = { name: canonical, aliases: names, text: content, source, ...(sources.length > 1 ? { sources } : {}) }
    for (const label of [canonical, ...names]) { labels.set(normalize(label), index) }
  }
  return { sections, sectionSources, observations, entities }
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

const processBatch = async (folderId: string, target: DreamTarget, canCommit: () => boolean, options: DreamOptions) => {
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
  const nowMs = now.getTime()
  const fallbackSeenAt = previous.lastDream || nowMs
  const extracts = []
  for (const [index, session] of batch.entries()) {
    if (!canCommit()) {
      throw new Error('Dream paused')
    }
    const known = new Set(session.turns.map((turn) => turn.source))
    const prose = session.turns.map(turn => turn.text).join('\n')
    const existingObservations = relevantObservations(oldVault.observations, prose)
      .map(({ item }) => ({
        text: item.text.slice(0, 600), weight: observationWeight(item),
        dormant: !isObservationActive(item, nowMs, fallbackSeenAt),
      }))
    const result = await runDreamAgent(target, DREAM_EXTRACT_PROMPT, {
      title: session.title, date: session.date, previousDigest: session.previousDigest, turns: session.turns,
      existingObservations,
    }, oldVault.entities, canCommit, { stage: 'extract', batch: index + 1, total: batch.length }, reportProgress)
    if (!Array.isArray(result.findings)) { throw new Error('Missing Dream findings') }
    const rawFindings = result.findings
    const findings = rawFindings.flatMap((value) => {
      if (!isRecord(value)) { return [] }
      const source = clipText(value.source, 160)
      const section = clipText(value.section, 32)
      const content = clipText(value.text, section === 'entity' ? 1600 : 400)
      if (!source || !known.has(source) || !content || !section) { return [] }
      return [{
        section, text: content, source,
        name: clipText(value.name, 80),
        confidence: parseConfidence(value.confidence),
      }]
    })
    if (findings.length !== rawFindings.length) { throw new Error('Invalid Dream finding or source') }
    extracts.push(...findings)
    checkpoints[session.id] = { messageId: session.messageId, digest: clipText(result.digest, 1_200) }
  }
  let vault = oldVault
  // Bound each merge independently of both the library size and the selected chat count.
  for (let offset = 0; offset < extracts.length; offset += 12) {
    if (!canCommit()) { throw new Error('Dream paused') }
    const findings = extracts.slice(offset, offset + 12)
    const evidence = new Set(findings.map(item => item.source))
    const sources = new Set([...evidence, ...Object.values(vault.sectionSources).flat()])
    const sectionFallbackSources = new Map<MemorySection, string[]>()
    for (const key of SECTION_KEYS) {
      sectionFallbackSources.set(key, findings.filter(item => item.section === key).map(item => item.source))
    }
    const prose = findings.map(item => item.name + '\n' + item.text).join('\n')
    const candidates = relevantObservations(vault.observations, prose)
    const mergeInputVault = {
      sections: vault.sections, sectionSources: vault.sectionSources,
      observations: candidates.map(({ item, index }) => ({
        ref: 'o' + index, text: item.text.slice(0, 600), confidence: item.confidence, source: item.source,
        weight: observationWeight(item),
        lastSeen: new Date(item.lastSeenAt ?? fallbackSeenAt).toLocaleDateString('sv-SE'),
        dormant: !isObservationActive(item, nowMs, fallbackSeenAt),
      })),
    }
    const patch = await runDreamAgent(target, DREAM_MERGE_PROMPT, {
      today: now.toLocaleDateString('sv-SE'), month, oldVault: mergeInputVault, findings,
    }, vault.entities, canCommit, {
      stage: 'merge', batch: offset / 12 + 1, total: Math.ceil(extracts.length / 12),
    }, reportProgress)
    if (!isRecord(patch.sections) || !Array.isArray(patch.observations) || !Array.isArray(patch.entities)) {
      throw new Error('Invalid Dream merge')
    }
    vault = mergeVault(vault, patch, sources, sectionFallbackSources, nowMs, candidates, evidence)
  }
  if (!canCommit()) { throw new Error('Dream paused') }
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
  const changed = JSON.stringify(vault.sections) !== JSON.stringify(previous.sections) ||
    JSON.stringify(vault.observations) !== JSON.stringify(previous.observations) ||
    JSON.stringify(vault.entities) !== JSON.stringify(previous.entities)
  return changed ? 'saved' : 'unchanged'
}

export const runDream = async (
  folderId: string, canCommit: () => boolean = () => true, options: DreamOptions = {}
): Promise<DreamResult> => {
  if (useDreamState.getState().running) {
    return 'busy'
  }
  const target = dreamTarget(folderId)
  if (!target) {
    useDreamState.setState({ result: 'unconfigured', detail: '' })
    return 'unconfigured'
  }
  const canSave = () => dreamTargetCurrent(folderId, target) && canCommit()
  useDreamState.setState({ running: true, progress: undefined, result: null, detail: '' })
  let result: DreamResult = 'failed'
  let detail = ''
  const run = async (): Promise<DreamResult> => {
    if (!canSave()) {
      return 'busy'
    }
    return await processBatch(folderId, target, canSave, options)
  }
  try {
    result = navigator.locks
      ? await navigator.locks.request(`${LOCK_NAME}:${folderId}`, { ifAvailable: true }, (lock) => lock ? run() : 'busy')
      : await run()
  } catch (error) {
    result = 'failed'
    detail = error instanceof Error ? error.message : String(error)
  } finally {
    useDreamState.setState({ running: false, progress: undefined, result, detail })
  }
  return result
}
