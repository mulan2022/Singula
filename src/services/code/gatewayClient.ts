import { openClientSecureChannel, type SecureChannel, type Transport } from '@getpaseo/relay/e2ee'
import { parseRelayPairing, relayClientUrl, type RelayPairing } from './relayPairing.js'

export type GatewayAgent = {
  id: string
  models: Array<{ id: string; displayName?: string; default?: boolean; disabled?: boolean }>
  error?: { code: string; message: string }
}

export type GatewaySessionEvent =
  | { kind: 'text_delta'; text: string; messageId?: string }
  | { kind: 'tool_call_started'; callId: string; tool: string; input?: string }
  | { kind: 'tool_call_ended'; callId: string; result?: 'ok' | 'failed'; exitCode?: number | null }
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
  role: 'user' | 'assistant'
  text: string
}

export type GatewayWorkspaceEntry = {
  name: string
  path: string
  type: 'directory' | 'file'
  size: number
  mtime: string | number
}

export type GatewayWorkspaceFile = {
  relativePath: string
  name: string
  mime: string
  size: number
  text?: string
  base64?: string
}

export type GatewayGitFile = {
  path: string
  status: 'M' | 'A' | 'D' | 'R' | '?' | 'U'
  staged: boolean
}

export type GatewayActiveSession = {
  sessionId: string
  agent: string
  cwd: string
  nativeSessionId?: string
}

export type GatewayMessage =
  | { type: 'agents/list/result'; agents: GatewayAgent[] }
  | { type: 'sessions/list/result'; agent: string; sessions: GatewaySessionSummary[] }
  | { type: 'sessions/active/result'; sessions: GatewayActiveSession[] }
  | { type: 'session/created'; sessionId: string; nativeSessionId?: string }
  | { type: 'session/history/result'; agent: string; nativeSessionId: string; entries: GatewayHistoryEntry[] }
  | { type: 'session/prompt/result'; sessionId: string; accepted: boolean; status: string; code?: string; message?: string }
  | { type: 'session/event'; sessionId: string; event: GatewaySessionEvent }
  | { type: 'session/abort/result'; sessionId: string; accepted: boolean; status: string; code?: string; message?: string }
  | { type: 'session/disposed'; sessionId: string }
  | { type: 'workspace/list/result'; entries: GatewayWorkspaceEntry[] }
  | ({ type: 'workspace/read/result' } & GatewayWorkspaceFile)
  | { type: 'workspace/write/result'; relativePath: string; name: string; mime: string; size: number }
  | { type: 'git/status/result'; sessionId: string; branch: string; files: GatewayGitFile[]; truncated: boolean }
  | { type: 'git/diff/result'; sessionId: string; path: string; diff: string; truncated: boolean }
  | { type: 'error'; code: string; message: string }
  | { type: 'gateway/close'; code?: number; reason?: string; message?: string }

export type GatewayCommand =
  | { type: 'agents/list' }
  | { type: 'sessions/list'; agent: string }
  | { type: 'sessions/active' }
  | { type: 'session/create'; agent: string; cwd: string; model?: string; resume?: string }
  | { type: 'session/history'; agent: string; nativeSessionId: string }
  | { type: 'session/prompt'; sessionId: string; text: string }
  | { type: 'session/abort'; sessionId: string }
  | { type: 'session/dispose'; sessionId: string }
  | { type: 'workspace/list'; sessionId: string; path: string }
  | { type: 'workspace/read'; sessionId: string; path: string }
  | { type: 'workspace/write'; sessionId: string; path: string; base64: string }
  | { type: 'git/status'; sessionId: string }
  | { type: 'git/diff'; sessionId: string; path?: string }

let relayPairing: RelayPairing | null = null
let relayOffer = ''
let relayWanted = false
let relaySocket: WebSocket | null = null
let relayChannel: SecureChannel | null = null
let relayGeneration = 0
let relayRetry: number | undefined
let relayAttempt = 0
let relayPending: string[] = []

const emitGateway = (message: Record<string, unknown>) => {
  window.dispatchEvent(new CustomEvent('android-gateway-event', { detail: JSON.stringify(message) }))
}

const closeRelay = () => {
  relayGeneration += 1
  relayWanted = false
  relayPairing = null
  relayOffer = ''
  relayPending = []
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
  relayChannel = null
  relaySocket = null
  if (relayWanted) {
    emitGateway({ type: 'gateway/close', code, reason, message: 'Singula Relay reconnecting' })
    scheduleRelayRetry(generation)
  }
}

const openRelay = (generation: number) => {
  const pairing = relayPairing
  if (!pairing || !relayWanted || generation !== relayGeneration) { return }
  const connectionId = crypto.randomUUID()
  const socket = new WebSocket(relayClientUrl(pairing, connectionId))
  socket.binaryType = 'arraybuffer'
  relaySocket = socket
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
  socket.onmessage = (event) => {
    const isBinary = event.data instanceof ArrayBuffer
    if (typeof event.data === 'string' || isBinary) {
      transport.onmessage?.({ data: event.data as string | ArrayBuffer, isBinary })
    }
  }
  socket.onclose = (event) => transport.onclose?.(event.code, event.reason)
  socket.onerror = () => transport.onerror?.(new Error('Relay WebSocket failed'))

  void openClientSecureChannel(transport, {
    daemonPublicKeyB64: pairing.publicKey,
    minimumMode: 'protected',
    events: {
      onopen: () => {
        if (generation !== relayGeneration || !relayWanted) { return }
        relayAttempt = 0
        void relayChannel?.send(JSON.stringify({ type: 'hello', token: pairing.token }))
        void relayChannel?.send(JSON.stringify({ type: 'agents/list' }))
        for (const command of relayPending.splice(0)) { void relayChannel?.send(command) }
      },
      onmessage: (data) => {
        if (typeof data === 'string') {
          window.dispatchEvent(new CustomEvent('android-gateway-event', { detail: data }))
        }
      },
      onclose: (code, reason) => relayClosed(generation, code, reason),
      onerror: () => {},
    },
  }).then((channel) => {
    if (generation !== relayGeneration || !relayWanted) { channel.close(); return }
    relayChannel = channel
  }).catch(() => relayClosed(generation))
}

export const connectGatewayRelay = (offer: string) => {
  const pairing = parseRelayPairing(offer)
  if (relayWanted && relayOffer === offer.trim()) { return }
  closeRelay()
  relayPairing = pairing
  relayOffer = offer.trim()
  relayWanted = true
  relayAttempt = 0
  const generation = relayGeneration
  openRelay(generation)
}

export const disconnectGateway = () => { closeRelay() }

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

export const sendGatewayCommand = (command: GatewayCommand) => {
  const json = JSON.stringify(command)
  if (relayWanted) {
    if (relayChannel?.isOpen()) {
      void relayChannel.send(json).catch(() => relayChannel?.close())
    } else {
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
    if (type === 'sessions/list/result') {
      if (typeof value.agent !== 'string' || !Array.isArray(value.sessions)) { return null }
      const sessions = value.sessions.flatMap((session): GatewaySessionSummary[] => {
        if (!session || typeof session !== 'object' || Array.isArray(session)) { return [] }
        const record = session as Record<string, unknown>
        if (typeof record.id !== 'string') { return [] }
        return [{
          id: record.id,
          preview: typeof record.preview === 'string' ? record.preview : '',
          name: typeof record.name === 'string' ? record.name : '',
          cwd: typeof record.cwd === 'string' ? record.cwd : '',
          updatedAt: typeof record.updatedAt === 'string' || typeof record.updatedAt === 'number'
            ? record.updatedAt : '',
        }]
      })
      return { type, agent: value.agent, sessions }
    }
    if (type === 'session/history/result') {
      if (typeof value.agent !== 'string' || typeof value.nativeSessionId !== 'string' ||
        !Array.isArray(value.entries)) { return null }
      const entries = value.entries.flatMap((entry): GatewayHistoryEntry[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { return [] }
        const record = entry as Record<string, unknown>
        return (record.role === 'user' || record.role === 'assistant') && typeof record.text === 'string'
          ? [{ role: record.role, text: record.text }] : []
      })
      return { type, agent: value.agent, nativeSessionId: value.nativeSessionId, entries }
    }
    if (type === 'workspace/list/result') {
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
      return { type, entries }
    }
    if (type === 'workspace/read/result') {
      if (typeof value.relativePath !== 'string' || typeof value.name !== 'string' ||
        typeof value.mime !== 'string' || typeof value.size !== 'number') { return null }
      return {
        type,
        relativePath: value.relativePath,
        name: value.name,
        mime: value.mime,
        size: value.size,
        text: typeof value.text === 'string' ? value.text : undefined,
        base64: typeof value.base64 === 'string' ? value.base64 : undefined,
      }
    }
    if (type === 'workspace/write/result') {
      if (typeof value.relativePath !== 'string' || typeof value.name !== 'string' ||
        typeof value.mime !== 'string' || typeof value.size !== 'number') { return null }
      return {
        type,
        relativePath: value.relativePath,
        name: value.name,
        mime: value.mime,
        size: value.size,
      }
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
        }]
      })
      return { type, sessions }
    }
    if (type === 'error') {
      return typeof value.code === 'string' && typeof value.message === 'string'
        ? { type, code: value.code, message: value.message } : null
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
    if (type === 'session/created') {
      return {
        type, sessionId,
        nativeSessionId: typeof value.nativeSessionId === 'string' ? value.nativeSessionId : undefined,
      }
    }
    if (type === 'session/disposed') { return { type, sessionId } }
    if (type === 'session/prompt/result' || type === 'session/abort/result') {
      return {
        type, sessionId,
        accepted: value.accepted === true,
        status: typeof value.status === 'string' ? value.status : '',
        code: typeof value.code === 'string' ? value.code : undefined,
        message: typeof value.message === 'string' ? value.message : undefined,
      }
    }
    if (type === 'session/event' && value.event && typeof value.event === 'object' &&
      !Array.isArray(value.event) && typeof (value.event as Record<string, unknown>).kind === 'string') {
      return { type, sessionId, event: value.event as GatewaySessionEvent }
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

export const subscribeGatewayMessages = (listener: (message: GatewayMessage) => void) => {
  const onMessage = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail !== 'string') { return }
    const message = parseGatewayMessage(detail)
    if (message) { listener(message) }
  }
  window.addEventListener('android-gateway-event', onMessage)
  return () => window.removeEventListener('android-gateway-event', onMessage)
}
