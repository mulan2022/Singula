import { parseTools, type ToolSnapshot } from './sessionTimeline.js'
import { openClientSecureChannel, type SecureChannel, type Transport } from '@getpaseo/relay/e2ee'
import { parseRelayPairing, relayClientUrl, type RelayPairing } from './relayPairing.js'
import { LanSocket } from './lanSocket.js'
import { DirectLink, createRtcPeer, type Route } from '../../../gateway/src/direct-link.js'
import type { ModelDelta } from '../../../gateway/src/model-delta.js'
import type { ToolSummary } from '../../../gateway/src/tool-summary.js'

export type GatewayAgent = {
  id: string
  models: Array<{ id: string; displayName?: string; default?: boolean; disabled?: boolean }>
  error?: { code: string; message: string }
}

export type GatewaySessionEvent =
  | { kind: 'text_delta'; text: string; messageId?: string }
  | { kind: 'tool_call_started'; callId: string; tool: string; toolName?: string; input?: string }
  | { kind: 'tool_call_input'; callId: string; input: string }
  | { kind: 'tool_call_input_delta'; callId: string; delta: string }
  | { kind: 'tool_call_progress'; callId: string; output?: string; outputDelta?: string }
  | { kind: 'tool_call_ended'; callId: string; result?: 'ok' | 'failed'; exitCode?: number | null
      activity?: ToolSummary
      content?: Array<{ type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string }
        | { type: 'image_ref'; imageId: string; mediaType: string; size: number }>
      fileChanges?: Array<{ path: string; kind: string; moveTo?: string }> }
  | {
      kind: 'turn_ended'
      outcome: { kind: string; error?: string; message?: string; detail?: string }
    }

export type GatewaySessionSummary = {
  id: string
  preview: string
  name: string
  cwd: string
  updatedAt: string | number
}

export type GatewayHistoryEntry = {
  id?: string
  role: 'user' | 'assistant'
  text: string
}

// Earlier clients prepended guidance, so a truncated native preview can contain
// nothing but a directory. New clients put it last. Never rewrite agent output.
export const visiblePrompt = (text: string) => text
  .replace(/\n\n\[Singula Context v1\]\n[\s\S]*$/u, '')
  .replace(/^\s*\[Singula Workspace Note:[^\n]*?\]\s*/iu, '')
  .replace(/(?:^|\s+)\[Singula Workspace Note:(?: Current project directory is )?[^\n]*$/iu, '')
  .trim()

export const codeTitle = (text: string) => {
  const plain = visiblePrompt(text)
  const upload = /^(?:已将文件上传到项目目录，请(?:读取并处理|查看以下文件)：|Uploaded file\(s\) to the project folder(?:\. Please inspect)?:)\s*/iu
  const content = plain.replace(upload, '')
  const parts = content.split(/\r?\n\s*\r?\n/u)
  const title = content !== plain ? parts.slice(1).join(' ') || parts[0].replace(/^-\s*|[\x60]/gu, '') : content
  return Array.from(title.replace(/\s+/gu, ' ').trim()).slice(0, 64).join('')
}

export type GatewayWorkspaceEntry = {
  name: string
  path: string
  type: 'directory' | 'file'
  size: number
  mtime: string | number
}

export type GatewayWorkspaceFile = {
  imageId?: string
  relativePath: string
  name: string
  mime: string
  size: number
  text?: string
  base64?: string
  downloadRevision?: string
}

export type GatewayGitFile = {
  path: string
  status: 'M' | 'A' | 'D' | 'R' | '?' | 'U'
  staged: boolean
}

const legacySubscriptionAgents = ['codex', 'kimi', 'antigravity'] as const
export const subscriptionAgents = ['codex', 'kimi', 'claude', 'antigravity'] as const
export type SubscriptionAgent = typeof subscriptionAgents[number]
const isSubscriptionAgent = (value: unknown): value is SubscriptionAgent =>
  subscriptionAgents.some((agent) => agent === value)
export type GatewayQuotaWindow = { minutes: number; remainingPercent: number; resetsAt?: number; group?: string }
export type GatewayQuotaResult = {
  type: 'subscription/quotas/result'; requestId: string; agent: SubscriptionAgent
  status: 'available' | 'unavailable'; windows: GatewayQuotaWindow[]
  reason?: 'subscription_required' | 'cli_update_required'
}

export type GatewayActiveSession = {
  sessionId: string
  agent: string
  cwd: string
  nativeSessionId?: string
  model?: string
  running?: boolean
  lastActivityAt?: number
}

export type ProjectMemory = { project: string; recall: boolean; updates: boolean; status?: string; sources: string[] }
const parseProjectMemory = (raw: unknown): ProjectMemory | undefined => {
  if (!raw || typeof raw !== 'object') { return undefined }
  const value = raw as Record<string, unknown>
  if (typeof value.project !== 'string' || typeof value.recall !== 'boolean' || typeof value.updates !== 'boolean') { return undefined }
  return {
    project: value.project, recall: value.recall, updates: value.updates,
    status: typeof value.status === 'string' ? value.status : undefined,
    sources: Array.isArray(value.sources) ? value.sources.filter((item): item is string => typeof item === 'string').slice(0, 3) : [],
  }
}

export type HistoryWatch = { count: number; revision: string; append: boolean; status: string }
export type AgentAccess = { type: 'agent/access/result'; requestId: string; agent: string; cli: string; apps: string[]; server: boolean }

export type GatewayMessage =
  | AgentAccess
  | { type: 'recall/result'; requestId: string; result: unknown }
  | { type: 'model/reply'; requestId: string; seq?: number } & (
    | { kind: 'resumed' }
    | { kind: 'missing'; ids: string[] }
    | { kind: 'head'; status: number; sse: boolean }
    | { kind: 'data'; text: string }
    | { kind: 'end' }
    | { kind: 'error'; code: string })
  | { type: 'gateway/open' }
  | { type: 'gateway/proxy'; unavailable: boolean }
  | { type: 'gateway/config/result'; protocol: number; externalSessions?: boolean; continuity: boolean; sessionIdleMs: number; subscriptionQuotaAgents: readonly SubscriptionAgent[] }
  | { type: 'session/status/result'; sessionId: string; requestId: string; exists: boolean; running: boolean; pending: boolean; lastInputId?: string; revision: number }
  | GatewayQuotaResult
  | { type: 'agents/list/result'; agents: GatewayAgent[] }
  | { type: 'sessions/list/result'; requestId?: string; agent: string; sessions: GatewaySessionSummary[] }
  | { type: 'sessions/active/result'; sessions: GatewayActiveSession[] }
  | {
      type: 'session/sync/result'
      viaServer?: boolean
      memory?: ProjectMemory
      note?: string
      volatile?: boolean
      requestId?: string
      sessionId: string
      agent: string
      cwd: string
      nativeSessionId?: string
      model?: string
      running: boolean
      pending: boolean
      activeMessageId?: string
      revision?: number
      lastInputId?: string
      tools: ToolSnapshot[]
      entries: GatewayHistoryEntry[]
    }
  | { type: 'session/created'; agent?: string; requestId?: string; sessionId: string; nativeSessionId?: string; model?: string; note?: string; volatile?: boolean; memory?: ProjectMemory }
  | { type: 'session/history/result'; watch?: HistoryWatch; requestId?: string; agent: string; nativeSessionId: string; entries: GatewayHistoryEntry[] }
  | { type: 'session/prompt/result' | 'session/abort/result'; sessionId: string; accepted: boolean; status: string; code?: string; message?: string; running?: boolean; inputId?: string; revision?: number; memory?: ProjectMemory }
  | { type: 'session/event'; sessionId: string; entryId?: string; revision?: number; event: GatewaySessionEvent }
  | { type: 'workspace/upload/result'; requestId: string; offset: number; next: number; digest: string }
  | { type: 'workspace/upload/error'; requestId: string; code: string; message: string }
  | { type: 'session/disposed'; sessionId: string }
  | { type: 'workspace/list/result'; sessionId: string; entries: GatewayWorkspaceEntry[] }
  | ({ type: 'workspace/read/result'; sessionId: string; requestId?: string } & GatewayWorkspaceFile)
  | { type: 'workspace/download/result'; requestId: string; offset: number; base64: string }
  | { type: 'workspace/download/error'; requestId: string; code: string; message: string }
  | { type: 'workspace/write/result'; requestId?: string; sessionId: string; relativePath: string; name: string; mime: string; size: number }
  | { type: 'git/status/result'; sessionId: string; branch: string; files: GatewayGitFile[]; truncated: boolean }
  | { type: 'git/diff/result'; sessionId: string; path: string; diff: string; truncated: boolean }
  | { type: 'error'; requestId?: string; sessionId?: string; code: string; message: string }
  | { type: 'gateway/close'; code?: number; reason?: string; message?: string }

export type GatewayCommand =
  | { type: 'model/request'; requestId: string; operation: 'models' | 'chat' | 'image'; key: string; body?: string; delta?: ModelDelta; resumeToken?: string }
  | { type: 'model/cancel'; requestId: string; resumeToken?: string }
  | { type: 'model/resume' | 'model/ack'; requestId: string; resumeToken: string; after: number }
  | { type: 'recall/request'; requestId: string; library: string; action: string; data: unknown }
  | { type: 'embedding/cancel'; requestId: string }
  | { type: 'agents/list' }
  | { type: 'agent/access'; requestId: string; agent: string }
  | { type: 'gateway/config'; sessionIdleMs?: number; protocol?: 2; lazyImages?: 1; timeline?: 1 }
  | { type: 'session/status'; sessionId: string; requestId: string }
  | { type: 'subscription/quotas'; requestId: string; agent?: SubscriptionAgent }
  | { type: 'sessions/list'; requestId?: string; agent: string }
  | { type: 'sessions/active' }
  | { type: 'session/sync'; requestId?: string; sessionId: string }
  | { type: 'session/cancel-create'; requestId: string }
  | { type: 'session/create'; requestId?: string; agent: string; cwd: string; model?: string; resume?: string; continuity?: 1; emptyResume?: 1; interruptible?: 1
      fromHistory?: { agent: string; revision: string; server?: true } }
  | { type: 'session/switch'; requestId: string; sessionId: string; from: string; agent: string; model?: string; revision?: number; viaServer?: boolean }
  | { type: 'session/memory'; requestId: string; sessionId: string; previous: string; note: string; revision?: number
      preferences?: { wasRecall: boolean; wasUpdates: boolean; recall: boolean; updates: boolean } }
  | { type: 'session/history'; watch?: 1; cursor?: HistoryWatch; requestId?: string; agent: string; nativeSessionId: string; continuity?: 1; cwd?: string }
  | { type: 'session/prompt'; sessionId: string; text: string; inputId?: string; agent?: string }
  | { type: 'session/abort'; sessionId: string }
  | { type: 'session/dispose'; sessionId: string }
  | { type: 'workspace/list'; sessionId: string; path: string }
  | { type: 'workspace/read'; sessionId: string; path: string; requestId?: string; previewImage?: 1 }
  | { type: 'workspace/download'; sessionId: string; path: string; imageId?: string; requestId: string; offset: number; revision: string; maxBytes?: number }
  | { type: 'workspace/write'; requestId?: string; sessionId: string; path: string; base64: string }
  | { type: 'workspace/upload'; sessionId: string; transferId: string; requestId: string; path: string; size: number; offset: number; base64: string }
  | { type: 'workspace/upload/cancel'; sessionId: string; transferId: string; requestId: string }
  | { type: 'git/status'; sessionId: string }
  | { type: 'git/diff'; sessionId: string; path?: string; requestId?: string }

let relayPairing: RelayPairing | null = null
let relayOffer = ''
let relayWanted = false
let modelOnly = false
export const modelRelayRequested = () => relayWanted && modelOnly
let relaySocket: WebSocket | LanSocket | null = null
let directOnly: WebSocket | LanSocket | null = null
let relayChannel: SecureChannel | null = null
let relayGeneration = 0
let relayRetry: number | undefined
let relayAttempt = 0
let relayPending: string[] = []
let relaySendQueue: Promise<void> = Promise.resolve()
let direct: DirectLink | null = null
let route: Route | 'offline' = 'offline'
export type RoutePolicy = 'auto' | 'fixed' | 'relay'
const policyKey = 'singula.code.route-policy.v1'
let preference: RoutePolicy = 'auto'
try {
  const saved = localStorage.getItem(policyKey)
  if (document.documentElement.dataset.singula === 'code' && (saved === 'fixed' || saved === 'relay')) {
    preference = saved
  }
} catch { /* Private storage may be unavailable. */ }
export const gatewayRoutePolicy = () => preference
const fixedLan = () => !modelOnly && preference === 'fixed'
export const gatewayRoute = () => route
export const pairedGatewayReady = () => relayWanted && (!!directOnly || !!relayChannel?.isOpen()) && (!fixedLan() || route === 'lan')
export const embeddingPeer = () => pairedGatewayReady() && modelOnly ? relayPairing?.publicKey : undefined
export const modelGatewayPeer = () => modelRelayRequested() ? relayPairing?.publicKey : undefined
let modelDelta: { known: Set<string>; resume: boolean } | undefined
export const gatewayDeltaCache = () => modelDelta
export const subscribeGatewayRoute = (notify: () => void) => {
  window.addEventListener('singula-code-route', notify)
  return () => window.removeEventListener('singula-code-route', notify)
}
const updateRoute = (next: Route | 'offline') => {
  if (next === route) { return }
  route = next
  window.dispatchEvent(new Event('singula-code-route'))
}
const stopDirect = () => {
  directOnly = null
  modelDelta = undefined
  direct?.close()
  direct = null
  updateRoute('offline')
}

const RELAY_CHUNK_THRESHOLD = 48_000
const DOWNLOAD_CHUNK_BASE64_LIMIT = Math.ceil(512 * 1024 / 3) * 4
const RELAY_CHUNK_SIZE = 48_000
const RELAY_MAX_INFLIGHT = 16
const RELAY_MAX_REASSEMBLED_CHARS = 28 * 1024 * 1024

type RelayChunkBuffer = { parts: Array<string | undefined>; received: number; total: number }
const relayChunkBuffers = new Map<string, RelayChunkBuffer>()

const splitRelayChunks = (data: string): string[] => {
  if (data.length <= RELAY_CHUNK_THRESHOLD) { return [data] }
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const total = Math.ceil(data.length / RELAY_CHUNK_SIZE)
  const frames: string[] = []
  for (let i = 0; i < total; i += 1) {
    const slice = data.slice(i * RELAY_CHUNK_SIZE, (i + 1) * RELAY_CHUNK_SIZE)
    frames.push(JSON.stringify({ __sgrChunk: 1, id, i, n: total, d: slice }))
  }
  return frames
}

const reassembleRelayMessage = (data: string): string | null => {
  if (!data.startsWith('{"__sgrChunk":1,')) { return data }
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return data
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { return data }
  const frame = parsed as Record<string, unknown>
  if (frame.__sgrChunk !== 1 || typeof frame.id !== 'string' || typeof frame.d !== 'string') { return data }
  const index = frame.i
  const total = frame.n
  if (typeof index !== 'number' || typeof total !== 'number' ||
    !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 0 || index >= total) {
    return null
  }
  if (total * RELAY_CHUNK_SIZE > RELAY_MAX_REASSEMBLED_CHARS) { return null }

  let entry = relayChunkBuffers.get(frame.id)
  if (!entry) {
    if (relayChunkBuffers.size >= RELAY_MAX_INFLIGHT) {
      const oldest = relayChunkBuffers.keys().next().value
      if (oldest !== undefined) { relayChunkBuffers.delete(oldest) }
    }
    entry = { parts: new Array<string | undefined>(total), received: 0, total }
    relayChunkBuffers.set(frame.id, entry)
  }
  if (entry.total !== total) {
    relayChunkBuffers.delete(frame.id)
    return null
  }
  if (entry.parts[index] === undefined) {
    entry.parts[index] = frame.d
    entry.received += 1
  }
  if (entry.received === entry.total) {
    relayChunkBuffers.delete(frame.id)
    return entry.parts.join('')
  }
  return null
}

const waitForSocketDrain = async () => {
  const socket = relaySocket
  if (!socket || socket.readyState !== WebSocket.OPEN) { return }
  while (socket.readyState === WebSocket.OPEN && socket.bufferedAmount > 256 * 1024) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 15))
  }
}

const sendOnRelayChannel = (
  channel: SecureChannel,
  payload: string,
  onChunkSent?: (sent: number, total: number) => void,
) => {
  const frames = splitRelayChunks(payload)
  for (let idx = 0; idx < frames.length; idx += 1) {
    const frame = frames[idx]
    relaySendQueue = relaySendQueue
      .then(async () => {
        if (channel !== relayChannel) { return }
        if (frames.length > 1 && idx > 0) {
          await waitForSocketDrain()
        }
        await channel.send(frame)
        if (frames.length > 1 && onChunkSent) {
          onChunkSent(idx + 1, frames.length)
        }
      })
      .catch(() => { channel.close() })
  }
}

const emitGateway = (message: Record<string, unknown>) => {
  window.dispatchEvent(new CustomEvent('android-gateway-event', { detail: JSON.stringify(message) }))
}

const closeRelay = () => {
  stopDirect()
  relayGeneration += 1
  relayWanted = false
  relayPairing = null
  relayOffer = ''
  relayPending = []
  relayChunkBuffers.clear()
  relaySendQueue = Promise.resolve()
  if (relayRetry !== undefined) { window.clearTimeout(relayRetry) }
  relayRetry = undefined
  const channel = relayChannel
  const socket = relaySocket
  relayChannel = null
  relaySocket = null
  try { channel?.close() } catch { socket?.close() }
  if (!channel) { try { socket?.close() } catch { /* Already closed. */ } }
}

const scheduleRelayRetry = (generation: number) => {
  if (!relayWanted || generation !== relayGeneration || relayRetry !== undefined) { return }
  relayAttempt += 1
  const base = Math.min(30_000, 1000 * 2 ** Math.min(relayAttempt - 1, 5))
  relayRetry = window.setTimeout(() => {
    relayRetry = undefined
    if (relayWanted && generation === relayGeneration) { openRelay(generation) }
  }, Math.floor(base * (0.5 + Math.random() / 2)))
}

const relayClosed = (generation: number, code?: number, reason?: string) => {
  if (generation !== relayGeneration) { return }
  stopDirect()
  relayChannel = null
  relaySocket = null
  relayChunkBuffers.clear()
  relaySendQueue = Promise.resolve()
  if (relayWanted) {
    emitGateway({ type: 'gateway/close', code, reason, message: 'Singula Relay reconnecting' })
    scheduleRelayRetry(generation)
  }
}

const openRelay = (generation: number, skipLan = false) => {
  const pairing = relayPairing
  if (!pairing || !relayWanted || generation !== relayGeneration || directOnly || relaySocket) { return }
  const connectionId = crypto.randomUUID()
  const lan = !skipLan && !!window.AndroidGatewayLan && (modelOnly || preference !== 'relay')
  const socket = lan ? new LanSocket(pairing.token) : new WebSocket(relayClientUrl(pairing, connectionId))
  let established = false
  socket.binaryType = 'arraybuffer'
  relaySocket = socket
  const current = () => generation === relayGeneration && socket === relaySocket && relayWanted
  const currentSession = () => current() || (directOnly === socket && generation === relayGeneration && relayWanted)
  const deliver = (detail: string) => {
    if (!currentSession()) { return }
    if (detail.startsWith('{"type":"gateway/config/result",')) {
      try {
        const config = JSON.parse(detail)
        if (config.protocol === 2 && config.modelDelta === 1) {
          modelDelta ??= { known: new Set(), resume: config.modelResume === 1 }
        }
      } catch { /* Ignore malformed advertisements. */ }
    }
    window.dispatchEvent(new CustomEvent('android-gateway-event', { detail }))
  }
  const negotiate = (message: string) => {
    if (lan || direct || typeof RTCPeerConnection !== 'function' || !relayChannel ||
        !message.startsWith('{"type":"gateway/config/result",')) { return }
    let config
    try { config = JSON.parse(message) } catch { return }
    if (!modelOnly && preference === 'relay') { return }
    if (config.protocol !== 2 || (fixedLan() ? config.direct !== 'fixed' :
      config.direct !== 'auto' && config.direct !== 'lan')) { return }
    const channel = relayChannel
    direct = new DirectLink({
      mode: config.direct,
      initiator: true,
      create: hooks => createRtcPeer(RTCPeerConnection, true, hooks),
      relay: data => { if (current()) { sendOnRelayChannel(channel, data) } },
      deliver,
      changed(next) {
        if (!currentSession()) { return }
        if (!fixedLan()) { updateRoute(next); return }
        const wasReady = route === 'lan'
        updateRoute(next === 'lan' ? 'lan' : 'waiting-lan')
        if (next === 'lan' && !wasReady) {
          emitGateway({ type: 'gateway/open' })
          sendGatewayCommand({ type: 'agents/list' })
          sendGatewayCommand({ type: 'sessions/active' })
        } else if (next !== 'lan' && wasReady) {
          emitGateway({ type: 'gateway/close', message: 'Singula Relay reconnecting' })
        }
      },
    })
    direct.start()
  }
  const handshake = window.setTimeout(() => {
    if (current() && !established) { lost(); socket.close() }
  }, lan ? 3500 : 20_000)
  const lost = (code?: number, reason?: string) => {
    window.clearTimeout(handshake)
    if (!current()) { return }
    if (lan && !established) {
      relaySocket = null
      relayChannel = null
      openRelay(generation, true)
      return
    }
    if (direct?.detach(() => relayClosed(generation, code, reason))) {
      directOnly = socket
      relaySocket = null
      relayChannel = null
      relayChunkBuffers.clear()
      relaySendQueue = Promise.resolve()
      return
    }
    relayClosed(generation, code, reason)
  }
  const pendingWire: Array<string | ArrayBuffer> = []
  let socketOpen = false
  const transport: Transport = {
    send(data) {
      if (socketOpen) { socket.send(data) } else { pendingWire.push(data) }
    },
    close(code = 1000, reason = '') { socket.close(code, reason) },
    onmessage: null,
    onclose: null,
    onerror: null,
  }
  socket.onopen = () => {
    socketOpen = true
    for (const data of pendingWire.splice(0)) { socket.send(data) }
  }
  socket.onmessage = (event: MessageEvent) => {
    const isBinary = event.data instanceof ArrayBuffer
    if (typeof event.data === 'string' || isBinary) {
      transport.onmessage?.({ data: event.data as string | ArrayBuffer, isBinary })
    }
  }
  socket.onclose = (event: CloseEvent) => {
    transport.onclose?.(event.code, event.reason)
    lost(event.code, event.reason)
  }
  socket.onerror = () => transport.onerror?.(new Error('Relay WebSocket failed'))

  void openClientSecureChannel(transport, {
    daemonPublicKeyB64: pairing.publicKey,
    minimumMode: 'protected',
    events: {
      onopen: () => {
        if (!current()) { return }
        window.clearTimeout(handshake)
        established = true
        relayAttempt = 0
        if (fixedLan() && !lan) {
          updateRoute('waiting-lan')
          if (relayChannel) {
            sendOnRelayChannel(relayChannel, JSON.stringify({ type: 'hello', token: pairing.token, lanOnly: 1 }))
            sendOnRelayChannel(relayChannel, JSON.stringify({ type: 'gateway/config', protocol: 2, direct: 1, lazyImages: 1 }))
          }
          return
        }
        updateRoute(lan ? 'lan' : 'relay')
        if (relayChannel) {
          sendOnRelayChannel(relayChannel, JSON.stringify({ type: 'hello', token: pairing.token }))
          if (modelOnly) {
            // Negotiate model deltas and direct transport without altering the Code app's idle timeout.
            sendGatewayCommand({ type: 'gateway/config', protocol: 2 })
          } else {
            sendOnRelayChannel(relayChannel, JSON.stringify({ type: 'agents/list' }))
            sendOnRelayChannel(relayChannel, JSON.stringify({ type: 'sessions/active' }))
          }
          for (const command of relayPending.splice(0)) { sendOnRelayChannel(relayChannel, command) }
        }
        emitGateway({ type: 'gateway/open' })
      },
      onmessage: (data) => {
        if (!current()) { return }
        if (typeof data === 'string') {
          const assembled = reassembleRelayMessage(data)
          if (assembled !== null && !direct?.receive(assembled)) {
            negotiate(assembled)
            if (!lan && fixedLan() && !assembled.startsWith('{"type":"gateway/config/result",') &&
              !assembled.startsWith('{"type":"error",')) { return }
            deliver(assembled)
          }
        }
      },
      onclose: lost,
      onerror: () => {},
    },
  }).then((channel) => {
    if (!current()) { channel.close(); return }
    relayChannel = channel
  }).catch(() => { lost(); socket.close() })
}

// Preserve the paired host and any resumable transfers. Superseded sockets
// cannot deliver events or close their replacements.
export const restartRelay = () => {
  if (!relayWanted) { return false }
  const socket = relaySocket
  relayClosed(relayGeneration)
  try { socket?.close() } catch { /* Already closed. */ }
  return true
}

const ensureRelayAliveNow = () => {
  if (!relayWanted || !relayPairing || document.visibilityState !== 'visible') { return }
  if (directOnly || relayChannel?.isOpen()) { return } // Preserve an active direct session.
  if (relayRetry !== undefined) {
    window.clearTimeout(relayRetry)
    relayRetry = undefined
  }
  if (!relaySocket || relaySocket.readyState === WebSocket.CLOSED || relaySocket.readyState === WebSocket.CLOSING) {
    relayAttempt = 0
    openRelay(relayGeneration)
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', ensureRelayAliveNow)
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', ensureRelayAliveNow)
}

export const connectGatewayRelay = (offer: string, purpose: 'code' | 'models' = 'code') => {
  const pairing = parseRelayPairing(offer)
  if (relayWanted && relayOffer === offer.trim() && modelOnly === (purpose === 'models')) {
    if (pairedGatewayReady()) { emitGateway({ type: 'gateway/open' }) }
    else { ensureRelayAliveNow() }
    return
  }
  closeRelay()
  modelOnly = purpose === 'models'
  relayPairing = pairing
  relayOffer = offer.trim()
  relayWanted = true
  relayAttempt = 0
  const generation = relayGeneration
  openRelay(generation)
}

export const disconnectGateway = () => { closeRelay() }

export const selectGatewayRoute = (next: string) => {
  if (next === preference || (next !== 'auto' && next !== 'fixed' && next !== 'relay')) { return }
  const previous = preference
  preference = next
  try { localStorage.setItem(policyKey, next) } catch { /* Keep the in-memory choice. */ }
  window.dispatchEvent(new Event('singula-code-route'))
  if (!relayWanted || modelOnly) { return }
  // Auto and relay share an authenticated session. LAN-only changes the handshake
  // and must never drain pending data into a relay after the policy change.
  if (previous !== 'fixed' && next !== 'fixed' && !(relaySocket instanceof LanSocket) && relayChannel?.isOpen()) {
    if (next === 'relay') {
      direct?.useRelay()
      updateRoute('relay')
    } else if (direct) { direct.start() }
    else { sendGatewayCommand({ type: 'gateway/config', protocol: 2, lazyImages: 1, timeline: 1 }) }
    return
  }
  const offer = relayOffer
  closeRelay()
  emitGateway({ type: 'gateway/close', message: 'Singula Relay reconnecting' })
  connectGatewayRelay(offer)
}

const requireHost = () => {
  const host = window.AndroidCodeHost
  if (!host?.gatewayConnect || !host.gatewayCommand) {
    throw new Error('AndroidCodeHost gateway bridge is unavailable')
  }
  return host
}

export const connectGateway = (port: number, token: string) => {
  closeRelay()
  requireHost().gatewayConnect(JSON.stringify({ port, token }))
}

export const sendGatewayCommand = (
  command: GatewayCommand,
  options?: { onChunkProgress?: (sent: number, total: number) => void },
) => {
  if ((command.type === 'recall/request' || command.type === 'embedding/cancel') && !embeddingPeer()) {
    throw new DownloadInterrupted()
  }
  if (command.type.startsWith('model/') && !pairedGatewayReady()) {
    throw new DownloadInterrupted()
  }
  const nativeLan = relaySocket instanceof LanSocket
  const json = JSON.stringify(relayWanted && !nativeLan && (modelOnly || preference !== 'relay') && command.type === 'gateway/config' &&
    command.protocol === 2 && typeof RTCPeerConnection === 'function' ? { ...command, direct: 1 } : command)
  if (relayWanted) {
    if (directOnly) {
      if (direct?.send(json)) { return }
      throw new DownloadInterrupted()
    }
    // The protected relay is for pairing and WebRTC negotiation only in LAN lock.
    // Never enqueue a prompt or retry an unconfirmed command through another route.
    if (fixedLan() && !nativeLan) {
      if (route === 'lan' && direct?.send(json)) { return }
      if (command.type === 'agents/list' || command.type === 'sessions/active') { return }
      throw new DownloadInterrupted()
    }
    if (relayChannel?.isOpen()) {
      if (!direct?.send(json)) { sendOnRelayChannel(relayChannel, json, options?.onChunkProgress) }
    } else {
      // onopen always sends both exactly once, including on retries.
      if (command.type === 'agents/list' || command.type === 'sessions/active') { return }
      if (command.type === 'session/prompt' || command.type === 'session/abort' || command.type === 'session/cancel-create' ||
          (command.type === 'session/create' && command.interruptible === 1) ||
          command.type === 'session/switch' || command.type === 'session/memory' ||
          command.type === 'workspace/write' || command.type === 'workspace/upload' || command.type === 'workspace/download' ||
          command.type === 'session/status') {
        throw new DownloadInterrupted()
      }
      if (relayPending.length >= 200) { relayPending.shift() }
      relayPending.push(json)
    }
    return
  }
  requireHost().gatewayCommand(json)
}

const messageType = (value: Record<string, unknown>) => typeof value.type === 'string' ? value.type : ''

/** Validates the public envelope while leaving forward-compatible event details intact. */
export const parseGatewayMessage = (detail: string): GatewayMessage | null => {
  try {
    const parsed: unknown = JSON.parse(detail)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { return null }
    const value = parsed as Record<string, unknown>
    const type = messageType(value)
    if (type === 'recall/result' && typeof value.requestId === 'string') {
      return { type, requestId: value.requestId, result: value.result }
    }
    if (type === 'model/reply') {
      const { requestId, kind, status, sse, text, code } = value
      if (typeof requestId !== 'string') { return null }
      const seq = typeof value.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq > 0 ? value.seq : undefined
      if (kind === 'resumed') { return { type, requestId, kind } }
      if (kind === 'missing' && Array.isArray(value.ids) && value.ids.length > 0 && value.ids.length <= 8192 &&
          value.ids.every(id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))) {
        return { type, requestId, kind, ids: value.ids }
      }
      if (kind === 'head' && typeof status === 'number' && Number.isInteger(status) &&
          status >= 200 && status <= 599 && typeof sse === 'boolean') {
        return { type, requestId, kind, status, sse, seq }
      }
      if (kind === 'data' && typeof text === 'string') { return { type, requestId, kind, text, seq } }
      if (kind === 'end') { return { type, requestId, kind, seq } }
      if (kind === 'error' && typeof code === 'string') { return { type, requestId, kind, code, seq } }
      return null
    }
    if (type === 'gateway/proxy' && typeof value.unavailable === 'boolean') { return { type, unavailable: value.unavailable } }
    if (type === 'agents/list/result') {
      if (!Array.isArray(value.agents)) { return null }
      const agents = value.agents.flatMap((agent): GatewayAgent[] => {
        if (!agent || typeof agent !== 'object' || Array.isArray(agent)) { return [] }
        const record = agent as Record<string, unknown>
        if (typeof record.id !== 'string') { return [] }
        const models = Array.isArray(record.models) ? record.models.flatMap((model) => {
          if (!model || typeof model !== 'object' || Array.isArray(model)) { return [] }
          const item = model as Record<string, unknown>
          return typeof item.id === 'string' ? [{
            id: item.id,
            displayName: typeof item.displayName === 'string' ? item.displayName : undefined,
            default: typeof item.default === 'boolean' ? item.default : undefined,
            disabled: typeof item.disabled === 'boolean' ? item.disabled : undefined,
          }] : []
        }) : []
        const error = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
          ? record.error as Record<string, unknown> : null
        return [{
          id: record.id,
          models,
          ...(error && typeof error.code === 'string' && typeof error.message === 'string'
            ? { error: { code: error.code, message: error.message } } : {}),
        }]
      })
      return { type, agents }
    }
    const requestId = typeof value.requestId === 'string' ? value.requestId : undefined
    if (type === 'sessions/list/result') {
      if (typeof value.agent !== 'string' || !Array.isArray(value.sessions)) { return null }
      const sessions = value.sessions.flatMap((session): GatewaySessionSummary[] => {
        if (!session || typeof session !== 'object' || Array.isArray(session)) { return [] }
        const record = session as Record<string, unknown>
        if (typeof record.id !== 'string') { return [] }
        return [{
          id: record.id,
          preview: typeof record.preview === 'string' ? visiblePrompt(record.preview) : '',
          name: typeof record.name === 'string' ? codeTitle(record.name) : '',
          cwd: typeof record.cwd === 'string' ? record.cwd : '',
          updatedAt: typeof record.updatedAt === 'string' || typeof record.updatedAt === 'number'
            ? record.updatedAt : '',
        }]
      })
      return { type, requestId, agent: value.agent, sessions }
    }
    if (type === 'agent/access/result' && requestId && typeof value.agent === 'string' && typeof value.cli === 'string') {
      return { type, requestId, agent: value.agent, cli: value.cli, server: value.server === true,
        apps: Array.isArray(value.apps) ? value.apps.filter((app): app is string => typeof app === 'string') : [] }
    }
    if (type === 'session/history/result') {
      if (typeof value.agent !== 'string' || typeof value.nativeSessionId !== 'string' ||
        !Array.isArray(value.entries)) { return null }
      const entries = value.entries.flatMap((entry): GatewayHistoryEntry[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { return [] }
        const record = entry as Record<string, unknown>
        return (record.role === 'user' || record.role === 'assistant') && typeof record.text === 'string'
          ? [{ role: record.role, text: record.role === 'user' ? visiblePrompt(record.text) : record.text }] : []
      })
      const cursor = value.watch as Partial<HistoryWatch> | undefined
      const watch = cursor && typeof cursor.count === 'number' && typeof cursor.revision === 'string' &&
        typeof cursor.status === 'string' ? { count: cursor.count, revision: cursor.revision,
          status: cursor.status, append: cursor.append === true } : undefined
      return { type, requestId, agent: value.agent, nativeSessionId: value.nativeSessionId, entries, watch }
    }
    if (type === 'workspace/list/result') {
      if (typeof value.sessionId !== 'string') { return null }
      if (!Array.isArray(value.entries)) { return null }
      const entries = value.entries.flatMap((entry): GatewayWorkspaceEntry[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { return [] }
        const record = entry as Record<string, unknown>
        const entryPath = typeof record.relativePath === 'string' ? record.relativePath : record.path
        if (typeof record.name !== 'string' || typeof entryPath !== 'string' ||
          (record.type !== 'directory' && record.type !== 'file') || typeof record.size !== 'number') { return [] }
        return [{
          name: record.name,
          path: entryPath,
          type: record.type,
          size: record.size,
          mtime: typeof record.mtime === 'string' || typeof record.mtime === 'number' ? record.mtime : '',
        }]
      })
      return { type, sessionId: value.sessionId, entries }
    }
    if (type === 'workspace/read/result') {
      if (typeof value.sessionId !== 'string') { return null }
      if (typeof value.relativePath !== 'string' || typeof value.name !== 'string' ||
        typeof value.mime !== 'string' || typeof value.size !== 'number') { return null }
      return {
        type, sessionId: value.sessionId, requestId,
        relativePath: value.relativePath,
        name: value.name,
        mime: value.mime,
        size: value.size,
        text: typeof value.text === 'string' ? value.text : undefined,
        base64: typeof value.base64 === 'string' ? value.base64 : undefined,
        downloadRevision: typeof value.downloadRevision === 'string' ? value.downloadRevision : undefined,
      }
    }
    if (type === 'workspace/download/result' && typeof value.requestId === 'string' && typeof value.offset === 'number' &&
      Number.isSafeInteger(value.offset) && typeof value.base64 === 'string' && value.base64.length <= DOWNLOAD_CHUNK_BASE64_LIMIT) {
      return { type, requestId: value.requestId, offset: value.offset, base64: value.base64 }
    }
    if (type === 'workspace/upload/result' && typeof value.requestId === 'string' && typeof value.offset === 'number' &&
        typeof value.next === 'number' && typeof value.digest === 'string') {
      return { type, requestId: value.requestId, offset: value.offset, next: value.next, digest: value.digest }
    }
    if ((type === 'workspace/download/error' || type === 'workspace/upload/error') && typeof value.requestId === 'string' &&
      typeof value.code === 'string' && typeof value.message === 'string') {
      return { type, requestId: value.requestId, code: value.code, message: value.message }
    }
    if (type === 'workspace/write/result') {
      if (typeof value.sessionId !== 'string') { return null }
      if (typeof value.relativePath !== 'string' || typeof value.name !== 'string' ||
        typeof value.mime !== 'string' || typeof value.size !== 'number') { return null }
      return {
        requestId,
        type, sessionId: value.sessionId,
        relativePath: value.relativePath,
        name: value.name,
        mime: value.mime,
        size: value.size,
      }
    }
    if (type === 'gateway/open') {
      return { type }
    }
    if (type === 'gateway/config/result' && typeof value.sessionIdleMs === 'number') {
      const advertised = value.subscriptionQuotaAgents
      const subscriptionQuotaAgents = Array.isArray(advertised)
        ? subscriptionAgents.filter((agent) => advertised.includes(agent))
        : value.subscriptionQuotas === true ? legacySubscriptionAgents : []
      return { type, sessionIdleMs: value.sessionIdleMs, subscriptionQuotaAgents, externalSessions: value.externalSessions === 1, continuity: value.continuity === 1, protocol: value.protocol === 2 ? 2 : 1 }
    }
    if (type === 'subscription/quotas/result' && typeof value.requestId === 'string' &&
      isSubscriptionAgent(value.agent) && Array.isArray(value.windows)) {
      const windows = value.windows.flatMap((item): GatewayQuotaWindow[] => {
        if (!item || typeof item !== 'object') { return [] }
        const record = item as Record<string, unknown>
        const { minutes, remainingPercent, resetsAt, group } = record
        if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0 ||
          typeof remainingPercent !== 'number' || !Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100) { return [] }
        return [{ minutes, remainingPercent,
          resetsAt: typeof resetsAt === 'number' && resetsAt > 0 && resetsAt < 8.64e15 ? resetsAt : undefined,
          group: typeof group === 'string' ? group.slice(0, 80) : undefined }]
      })
      return { type, requestId: value.requestId, agent: value.agent,
        status: value.status === 'available' && windows.length ? 'available' : 'unavailable', windows,
        reason: value.agent === 'claude' && (value.reason === 'subscription_required' || value.reason === 'cli_update_required')
          ? value.reason : undefined }
    }
    if (type === 'sessions/active/result') {
      if (!Array.isArray(value.sessions)) { return null }
      const sessions = value.sessions.flatMap((session): GatewayActiveSession[] => {
        if (!session || typeof session !== 'object' || Array.isArray(session)) { return [] }
        const record = session as Record<string, unknown>
        if (typeof record.sessionId !== 'string' || typeof record.agent !== 'string' || typeof record.cwd !== 'string') {
          return []
        }
        return [{
          sessionId: record.sessionId,
          agent: record.agent,
          cwd: record.cwd,
          nativeSessionId: typeof record.nativeSessionId === 'string' ? record.nativeSessionId : undefined,
          model: typeof record.model === 'string' ? record.model : undefined,
          running: typeof record.running === 'boolean' ? record.running : undefined,
          lastActivityAt: typeof record.lastActivityAt === 'number' ? record.lastActivityAt : undefined,
        }]
      })
      return { type, sessions }
    }
    if (type === 'session/sync/result') {
      if (typeof value.sessionId !== 'string' || typeof value.agent !== 'string' ||
        typeof value.cwd !== 'string' || !Array.isArray(value.entries)) { return null }
      const entries = value.entries.flatMap((entry): GatewayHistoryEntry[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { return [] }
        const record = entry as Record<string, unknown>
        return (record.role === 'user' || record.role === 'assistant') && typeof record.text === 'string'
          ? [{ id: typeof record.id === 'string' && record.id ? record.id : undefined, role: record.role, text: record.role === 'user' ? visiblePrompt(record.text) : record.text }] : []
      })
      return {
        type, requestId,
        sessionId: value.sessionId,
        viaServer: value.viaServer === true,
        agent: value.agent,
        cwd: value.cwd,
        note: typeof value.note === 'string' ? value.note : undefined,
        memory: parseProjectMemory(value.memory),
        volatile: value.volatile === true,
        nativeSessionId: typeof value.nativeSessionId === 'string' ? value.nativeSessionId : undefined,
        model: typeof value.model === 'string' ? value.model : undefined,
        running: value.running === true,
        pending: value.pending === true,
        activeMessageId: typeof value.activeMessageId === 'string' ? value.activeMessageId : undefined,
        revision: typeof value.revision === 'number' ? value.revision : undefined,
        lastInputId: typeof value.lastInputId === 'string' ? value.lastInputId : undefined,
        tools: parseTools(value.tools), entries,
      }
    }
    if (type === 'error') {
      return typeof value.code === 'string' && typeof value.message === 'string'
        ? { type, code: value.code, message: value.message,
            sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
            requestId: typeof value.requestId === 'string' ? value.requestId : undefined } : null
    }
    if (type === 'gateway/close') {
      return {
        type,
        code: typeof value.code === 'number' ? value.code : undefined,
        reason: typeof value.reason === 'string' ? value.reason : undefined,
        message: typeof value.message === 'string' ? value.message : undefined,
      }
    }
    if (typeof value.sessionId !== 'string') { return null }
    const sessionId = value.sessionId
    if (type === 'session/status/result' && typeof value.requestId === 'string' &&
        typeof value.exists === 'boolean' && typeof value.running === 'boolean' && typeof value.revision === 'number') {
      return { type, sessionId, requestId: value.requestId, running: value.running,
        exists: value.exists, pending: value.pending === true, revision: value.revision,
        lastInputId: typeof value.lastInputId === 'string' ? value.lastInputId : undefined }
    }
    if (type === 'session/created') {
      return {
        requestId, agent: typeof value.agent === 'string' ? value.agent : undefined,
        type, sessionId,
        note: typeof value.note === 'string' ? value.note : undefined,
        memory: parseProjectMemory(value.memory),
        volatile: value.volatile === true,
        nativeSessionId: typeof value.nativeSessionId === 'string' ? value.nativeSessionId : undefined,
        model: typeof value.model === 'string' ? value.model : undefined,
      }
    }
    if (type === 'session/disposed') { return { type, sessionId } }
    if (type === 'session/prompt/result' || type === 'session/abort/result') {
      return {
        type, sessionId,
        accepted: value.accepted === true,
        ...(type === 'session/prompt/result' ? {
          memory: parseProjectMemory(value.memory),
          inputId: typeof value.inputId === 'string' ? value.inputId : undefined,
          revision: typeof value.revision === 'number' ? value.revision : undefined,
          running: typeof value.running === 'boolean' ? value.running : undefined,
        } : {}),
        status: typeof value.status === 'string' ? value.status : '',
        code: typeof value.code === 'string' ? value.code : undefined,
        message: typeof value.message === 'string' ? value.message : undefined,
      }
    }
    if (type === 'session/event' && value.event && typeof value.event === 'object' &&
      !Array.isArray(value.event) && typeof (value.event as Record<string, unknown>).kind === 'string') {
      return { type, sessionId, event: value.event as GatewaySessionEvent,
        entryId: typeof value.entryId === 'string' ? value.entryId : undefined,
        revision: typeof value.revision === 'number' ? value.revision : undefined }
    }
    if (type === 'git/status/result' && typeof value.branch === 'string' && Array.isArray(value.files)) {
      const files = value.files.flatMap((item): GatewayGitFile[] => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) { return [] }
        const record = item as Record<string, unknown>
        const status = record.status
        if (typeof record.path !== 'string' ||
          (status !== 'M' && status !== 'A' && status !== 'D' && status !== 'R' && status !== '?' && status !== 'U')) {
          return []
        }
        return [{ path: record.path, status, staged: record.staged === true }]
      })
      return { type, sessionId, branch: value.branch, files, truncated: value.truncated === true }
    }
    if (type === 'git/diff/result' && typeof value.path === 'string' && typeof value.diff === 'string') {
      return { type, sessionId, path: value.path, diff: value.diff, truncated: value.truncated === true }
    }
    return null
  } catch {
    return null
  }
}

const parsedEvents = new WeakMap<Event, GatewayMessage | null>()
export const subscribeGatewayMessages = (listener: (message: GatewayMessage) => void) => {
  const onMessage = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail !== 'string') { return }
    let message = parsedEvents.get(event)
    if (message === undefined) {
      message = parseGatewayMessage(detail)
      parsedEvents.set(event, message)
    }
    if (message) { listener(message) }
  }
  window.addEventListener('android-gateway-event', onMessage)
  return () => window.removeEventListener('android-gateway-event', onMessage)
}

export class DownloadInterrupted extends Error {}

const requestBlock = (
  command: Extract<GatewayCommand, { type: 'workspace/download' | 'workspace/upload' }>, signal: AbortSignal,
) => new Promise<string>((resolve, reject) => {
  signal.throwIfAborted()
  const finish = (callback: () => void) => {
    unsubscribe()
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
    callback()
  }
  const onAbort = () => finish(() => reject(signal.reason))
  const request = () => {
    try {
      sendGatewayCommand(command)
    } catch (error) {
      finish(() => reject(error))
    }
  }
  // Wait for a new authenticated connection without queuing a stale request after cancellation.
  let waiting = relayWanted && !pairedGatewayReady()
  const unsubscribe = subscribeGatewayMessages((message) => {
    if (message.type === 'gateway/close') {
      if (relayWanted && !waiting) {
        finish(() => reject(new DownloadInterrupted()))
      } else if (!relayWanted) {
        finish(() => reject(new Error(message.message || 'Gateway disconnected.')))
      }
      return
    }
    if (waiting && message.type === 'gateway/open') {
      waiting = false
      request()
      return
    }
    if (!('requestId' in message) || message.requestId !== command.requestId) { return }
    if (message.type === 'workspace/download/error' || message.type === 'workspace/upload/error') {
      finish(() => reject(Object.assign(new Error(message.message), { code: message.code })))
    } else if (message.type === 'workspace/upload/result' && command.type === 'workspace/upload') {
      finish(() => message.offset === command.offset && message.next === Math.min(command.size, command.offset + uploadBlock)
        ? resolve(message.digest) : reject(new Error('Invalid upload acknowledgement.')))
    } else if (message.type === 'workspace/download/result') {
      finish(() => message.offset === command.offset ? resolve(message.base64)
        : reject(new Error('The file transfer returned an invalid offset.')))
    }
  })
  const timeout = window.setTimeout(() => finish(() => reject(new DownloadInterrupted())), 30_000)
  signal.addEventListener('abort', onAbort, { once: true })
  if (!waiting) { request() }
})

const uploadBlock = 192 * 1024
const onDirectRoute = () => route === 'lan' || route === 'p2p' || route === 'ipv6' || route === 'direct'
const base64Block = (data: Uint8Array) => {
  if (typeof data.toBase64 === 'function') { return data.toBase64() }
  let raw = ''
  for (let i = 0; i < data.length; i += 8192) { raw += String.fromCharCode(...data.subarray(i, i + 8192)) }
  return btoa(raw)
}

// Batches bound memory and preserve transfer order. Retries reuse the transfer
// and offsets but carry new request IDs so late replies cannot advance progress.
export const uploadWorkspaceFile = async (
  sessionId: string, path: string, file: File, signal: AbortSignal, progress?: (bytes: number, total: number) => void,
) => {
  const transferId = crypto.randomUUID()
  const generation = relayGeneration
  try {
    for (let start = 0; start < file.size;) {
      const count = Math.min(onDirectRoute() ? 8 : 3, Math.ceil((file.size - start) / uploadBlock))
      const parts = await Promise.all(Array.from({ length: count }, async (_, index) => {
        const offset = start + index * uploadBlock
        signal.throwIfAborted()
        const data = new Uint8Array(await file.slice(offset, offset + uploadBlock).arrayBuffer())
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
        return { offset, base64: base64Block(data), digest: Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') }
      }))
      for (let retry = 0; ; retry++) {
        if (generation !== relayGeneration) { throw new Error('Gateway changed.') }
        try {
          await Promise.all(parts.map(async ({ offset, base64, digest }) => {
            const saved = await requestBlock({ type: 'workspace/upload', transferId, requestId: crypto.randomUUID(),
              sessionId, path, size: file.size, offset, base64 }, signal)
            if (saved !== digest) { throw new Error('Upload checksum mismatch.') }
          }))
          break
        } catch (error) {
          if (!(error instanceof DownloadInterrupted) || retry >= 3) { throw error }
        }
      }
      start += parts.length * uploadBlock
      progress?.(Math.min(file.size, start), file.size)
    }
  } catch (error) {
    if (generation === relayGeneration) {
      try { sendGatewayCommand({ type: 'workspace/upload/cancel', transferId, sessionId, requestId: crypto.randomUUID() }) }
      catch { /* The server also expires inactive partial files. */ }
    }
    throw error
  }
}

export async function* streamWorkspaceDownload(
  sessionId: string, file: GatewayWorkspaceFile & { downloadRevision: string }, signal: AbortSignal,
  start = 0, progress?: (bytes: number, retry: number) => void, modern = false, preview = false,
) {
  if (!Number.isSafeInteger(start) || start < 0 || start > file.size) {
    throw new Error('Invalid download position.')
  }
  const generation = relayGeneration
  let offset = start
  let retry = 0
  const full = relayWanted ? (modern ? 192 : 64) * 1024 : 512 * 1024
  let maxBytes = relayWanted ? 64 * 1024 : full
  let good = 0
  // A complete cached file still needs a revision check before invoking the picker.
  do {
    signal.throwIfAborted()
    if (generation !== relayGeneration) { throw new Error('Gateway changed.') }
    progress?.(offset, retry)
    const width = preview ? (onDirectRoute() ? 2 : 1) : good >= 2 ? (onDirectRoute() ? 8 : 4) : 1
    let replies: string[]
    try {
      const count = Math.max(1, Math.min(width, Math.ceil((file.size - offset) / maxBytes)))
      replies = await Promise.all(Array.from({ length: count }, (_, index) =>
        requestBlock({ type: 'workspace/download', sessionId, path: file.relativePath, requestId: crypto.randomUUID(),
          ...(file.imageId ? { imageId: file.imageId } : {}),
          offset: offset + index * maxBytes, revision: file.downloadRevision, maxBytes }, signal)))
    } catch (error) {
      if (!(error instanceof DownloadInterrupted) || retry >= 3) { throw error }
      retry++
      good = 0
      maxBytes = 32 * 1024
      continue
    }
    for (const reply of replies) {
      signal.throwIfAborted()
      const binary = atob(reply)
      if ((!binary.length && offset < file.size) || binary.length > maxBytes || offset + binary.length > file.size) {
        throw new Error('The file transfer returned an invalid range.')
      }
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) { bytes[index] = binary.charCodeAt(index) }
      if (bytes.length) { yield bytes }
      offset += bytes.length
      if (binary.length < maxBytes) { break } // Never skip a gap after a short read.
    }
    retry = 0
    if (++good >= 2) { maxBytes = full }
  } while (offset < file.size || retry > 0)
  progress?.(offset, 0)
}
