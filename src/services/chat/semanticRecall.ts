import { create } from 'zustand'
import { embeddingPeer, subscribeGatewayRoute } from '../code/gatewayClient.js'
import { getVisibleMessages } from './branches.js'
import { loadFile, loadSession, loadSessionSummaries } from './db.js'
import { jpegPreview, recallRequest, type Library } from './embeddingClient.js'
import { getActiveFolderId } from './folderStorage.js'
import { getEditableReplyText } from './reply.js'
import type { Message, Session } from './types.js'
type State = {
  status: 'off' | 'offline' | 'preparing' | 'working' | 'ready' | 'failed'
  done: number; total: number; part: number; parts: number; skipped: number
}
const empty = { done: 0, total: 0, part: 0, parts: 0, skipped: 0 }
export const useSemanticStatus = create<State>(() => ({ status: 'off', ...empty }))
const update = useSemanticStatus.setState
type Job = Library & {
  folder: string; controller: AbortController; ready: boolean
  dirty: Set<string>; full: boolean; running: boolean
}
let active: Job | undefined
let timer: number | undefined

const textOf = (message: Message) => message.role === 'user'
  ? message.content : getEditableReplyText(message) ?? ''

type Source = { messageId: string; role: Message['role']; offset: number; fileId?: string }
type Part = Source & { text: string }
type Row = Source & { sessionId: string; digest: string; key: string }
function* parts(session: Session): Generator<Part> {
  const visible = getVisibleMessages(session)
  for (let i = visible.length - 1; i >= 0; i--) {
    const message = visible[i]
    const user = message.role === 'user' ? message : visible[i - 1]
    if (user?.role === 'user' && user.heartbeat) { continue }
    if (message.role === 'assistant' && message.status !== 'done') { continue }
    const base = { messageId: message.id, role: message.role }
    for (const file of message.files ?? []) {
      if (file.isImage) { yield { ...base, offset: 0, fileId: file.id, text: file.id } }
    }
    const text = textOf(message)
    if (!text.trim() || text.trim() === 'HEARTBEAT_OK') { continue }
    for (let offset = 0; offset < text.length; offset += 520) {
      const chunk = text.slice(offset, offset + 600)
      if (chunk.trim()) { yield { ...base, offset, text: chunk } }
      if (offset + 600 >= text.length) { break }
    }
  }
}

const digest = async (text: string) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}

// Check content fingerprints before transmitting bodies. Each acknowledged batch
// is durable on the Gateway even if the phone disconnects mid-conversation.
const indexSession = async (job: Job, run: string, session: Session) => {
  const { signal } = job.controller
  const sessionId = session.id
  const entries = [...parts(session)]
  update({ part: 0, parts: entries.length })
  let processed = 0
  const advance = (count: number) => {
    signal.throwIfAborted()
    processed += count
    update({ part: processed })
  }
  for (let start = 0; start < entries.length; start += 128) {
    signal.throwIfAborted()
    const group = await Promise.all(entries.slice(start, start + 128).map(async ({ text, ...part }) => {
      const hash = await digest((part.fileId ? 'image:' : 'text:') + text)
      const key = await digest(JSON.stringify([sessionId, part.messageId, part.role, part.offset, hash]))
      return { source: { ...part, sessionId, digest: hash, key }, content: text }
    }))
    const keys = group.map(({ source }) => source.key)
    const missing = await recallRequest(job, 'check', { run, sessionId, keys }, signal)
    if (!Array.isArray(missing) || missing.some(key => !keys.includes(key))) { throw new Error('Invalid manifest') }
    const pending = group.filter(({ source }) => missing.includes(source.key))
    advance(group.length - pending.length)
    const send = async (items: { source: Row; content: string }[]) => {
      await recallRequest(job, 'put', { run, sessionId, items }, signal)
      advance(items.length)
    }
    const batch = []
    for (const item of pending) {
      signal.throwIfAborted()
      if (item.source.fileId) {
        const blob = await loadFile(job.folder, item.source.fileId)
        const preview = blob && await jpegPreview(blob).catch(() => undefined)
        signal.throwIfAborted()
        if (preview) { await send([{ source: item.source, content: preview }]) }
        else { update(state => ({ skipped: state.skipped + 1 })); advance(1) }
      } else {
        batch.push(item)
        if (batch.length === 4) { await send(batch.splice(0)) }
      }
    }
    if (batch.length) { await send(batch) }
  }
  await recallRequest(job, 'finish', { run, sessionId }, signal)
}

const refresh = async (job: Job) => {
  if (job.running) { return }
  job.running = true
  const { folder, controller: { signal }, dirty, full } = job
  job.full = false
  job.dirty = new Set()
  try {
    const run = crypto.randomUUID()
    const summaries = await loadSessionSummaries(folder)
    signal.throwIfAborted()
    const work = full ? summaries : summaries.filter(item => dirty.has(item.id))
    let done = summaries.length - work.length
    update({ ...empty, status: 'preparing', done, total: summaries.length })
    await flushDrops()
    signal.throwIfAborted()
    await recallRequest(job, 'begin', { run }, signal)
    signal.throwIfAborted()
    update({ status: 'working' })
    for (const { id } of work.sort((a, b) => b.updatedAt - a.updatedAt)) {
      const session = await loadSession(folder, id)
      signal.throwIfAborted()
      if (session) { await indexSession(job, run, session) }
      signal.throwIfAborted()
      update({ done: ++done, part: 0, parts: 0 })
    }
    if (full) { await recallRequest(job, 'finish', { run }, signal) }
    signal.throwIfAborted()
    job.ready = true
    update({ status: 'ready' })
  } catch {
    if (!signal.aborted) {
      job.ready = false
      update({ status: 'failed' })
    }
  } finally {
    job.running = false
    if (active === job && (job.full || job.dirty.size)) { debounce() }
    if (!job.ready) { job.full = true }
  }
}

const debounce = () => {
  clearTimeout(timer)
  timer = window.setTimeout(() => { if (active) { void refresh(active) } }, 400)
}

export const scheduleIndex = (id?: string) => {
  if (!active) { return }
  if (id) { active.dirty.add(id) } else { active.full = true }
  debounce()
}

type Settings = { enabled: boolean; semanticPeer?: string; semanticLibrary?: string; recallMode?: 'bm25' | 'rag' }
const binding = (s: Settings) => s.semanticPeer && s.semanticLibrary
  ? { peer: s.semanticPeer, library: s.semanticLibrary } : undefined

export const configureIndex = (settings: Settings) => {
  active?.controller.abort()
  active = undefined
  clearTimeout(timer)
  const target = settings.enabled && settings.recallMode === 'rag' && binding(settings)
  const online = target && target.peer === embeddingPeer()
  update({ ...empty, status: online ? 'preparing' : target ? 'offline' : 'off' })
  if (!target || !online) { return }
  active = { ...target, folder: getActiveFolderId(), controller: new AbortController(), ready: false,
    dirty: new Set(), full: true, running: false }
  scheduleIndex()
}

// Deletions survive offline folder removal. Only the original paired peer may
// receive the opaque library ID, never a replacement Gateway.
const deletionKey = 'singula:pending-recall-removals'
type Removal = Library & { sessionId?: string }
const removals = (): Removal[] => {
  try { return JSON.parse(localStorage.getItem(deletionKey) ?? '[]') }
  catch { return [] }
}
let draining: Promise<void> | undefined
const drain = async () => {
  for (;;) {
    const item = removals().find(item => item.peer === embeddingPeer())
    if (!item) { return }
    await recallRequest(item, 'drop', { sessionId: item.sessionId }, new AbortController().signal)
    localStorage.setItem(deletionKey, JSON.stringify(removals().filter(other =>
      item.peer !== other.peer || item.library !== other.library || item.sessionId !== other.sessionId)))
  }
}
const flushDrops = () => draining ??= drain().finally(() => { draining = undefined })

export const watchIndex = (settings: () => Settings) => {
  subscribeGatewayRoute(() => {
    if (!active || active.peer !== embeddingPeer()) { configureIndex(settings()) }
    void flushDrops().catch(() => {})
  })
}

export const invalidateIndex = (folder: string, settings: Settings, sessionId?: string) => {
  const target = binding(settings)
  if (!target) { return }
  if (active?.folder === folder) { configureIndex(settings) }
  try {
    localStorage.setItem(deletionKey, JSON.stringify([...removals(), { ...target, sessionId }]))
    void flushDrops().catch(() => {})
  } catch { /* Local history deletion must not depend on the availability of Web Storage. */ }
}

export const removeLibrary = async (settings: Settings) => {
  const target = binding(settings)
  if (!target || target.peer !== embeddingPeer()) { throw new Error('Unavailable') }
  await recallRequest(target, 'drop', {}, new AbortController().signal)
}

export type SemanticHit = {
  kind: 'image' | 'chat'; role: Message['role']; title: string; text: string; created_at: number
  session_id: string; message_id: string; text_offset?: number; file_id?: string; name?: string
}

export const semanticSearch = async (
  folder: string, query: string, options: { exclude?: string; signal?: AbortSignal; auto?: boolean } = {},
): Promise<SemanticHit[] | undefined> => {
  const job = active
  if (!job?.ready || job.folder !== folder || !query.trim()) { return }
  const signal = job.controller.signal
  const cancel = new AbortController()
  const stop = () => cancel.abort()
  if (options.signal?.aborted || signal.aborted) { return }
  signal.addEventListener('abort', stop)
  options.signal?.addEventListener('abort', stop)
  try {
    const rows = await recallRequest(job, 'query', {
      query: query.trim().slice(0, 800), auto: options.auto, exclude: options.exclude,
    }, cancel.signal)
    if (!Array.isArray(rows) || rows.length > 24) { return }
    const hits: SemanticHit[] = []
    const seen = new Set<string>()
    for (const image of [true, false]) {
      let remaining = options.auto ? (image ? 1 : 2) : (image ? 2 : 4)
      for (const row of rows) {
        cancel.signal.throwIfAborted()
        if (!row || !!row.fileId !== image || typeof row.sessionId !== 'string' ||
          row.sessionId === options.exclude || !Number.isSafeInteger(row.offset) || row.offset < 0 ||
          (options.auto && !image && row.role !== 'user')) { continue }
        const sessionId: string = row.sessionId
        const key = row.fileId ?? row.digest
        if (seen.has(key)) { continue }
        const session = await loadSession(folder, sessionId)
        if (!session || session.folderId !== folder) { continue }
        const message = getVisibleMessages(session).find(item => item.id === row.messageId)
        if (!message || message.role !== row.role) { continue }
        const file = row.fileId ? message.files?.find(item => item.id === row.fileId && item.isImage) : undefined
        if (row.fileId && (!file || !await loadFile(folder, file.id))) { continue }
        const text = textOf(message).slice(row.offset, row.offset + 600)
        if (!file && await digest('text:' + text) !== row.digest) { continue }
        hits.push({
          kind: file ? 'image' : 'chat', role: row.role, title: session.title.slice(0, 80),
          session_id: sessionId, message_id: row.messageId, created_at: message.createdAt,
          text: text.slice(0, file ? 120 : 400), ...(row.offset ? { text_offset: row.offset } : {}),
          ...(file ? { file_id: file.id, name: file.name.slice(0, 120) } : {}),
        })
        seen.add(key)
        if (!--remaining) { break }
      }
    }
    cancel.signal.throwIfAborted()
    return hits
  } catch { return undefined }
  finally {
    signal.removeEventListener('abort', stop)
    options.signal?.removeEventListener('abort', stop)
  }
}
