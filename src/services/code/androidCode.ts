export const CODE_CONFIG_STORAGE_KEY = 'chat-demo:code-config'
export const CODE_AUTO_CONNECT_STORAGE_KEY = 'chat-demo:code-auto-connect'
export const DEFAULT_CODE_COMMAND = 'dsh web --host 127.0.0.1 --port 0 --no-open'

export type CodeAuth = 'password' | 'key'
export type CodeMode = 'managed' | 'attach'
export type CodeBackend = 'dsh' | 'gateway' | 'gatewayRelay'
export type CodeConnectionStatus =
  | 'idle'
  | 'verifyingHostKey'
  | 'connecting'
  | 'startingDsh'
  | 'ready'
  | 'reconnecting'
  | 'failed'

export type CodeConfig = {
  backend: CodeBackend
  host: string
  port: number
  username: string
  auth: CodeAuth
  password: string
  privateKey: string
  passphrase: string
  mode: CodeMode
  command: string
  remotePort: number
  token: string
  relayOffer: string
  remember: true
}

export type AndroidCodeState = {
  status: CodeConnectionStatus
  message?: string
  fingerprint?: string
  url?: string
  localPort?: number
}

export type AndroidCodeBounds = { x: number; y: number; width: number; height: number }

export interface AndroidCodeHost {
  connect(configJson: string): void
  disconnect(): void
  trustHostKey(): void
  show(boundsJson: string): void
  hide(): void
  gatewayConnect(configJson: string): void
  gatewayCommand(commandJson: string): void
  gatewayRelaySave?(pairing: string): void
  gatewayRelaySaved?(): string
  notifyCodeDone?(title: string, body: string): void
  setHtmlPreview?(id: string, html: string): string
}

type StoredCodeConfig = Pick<CodeConfig,
  'backend' | 'host' | 'port' | 'username' | 'auth' | 'mode' | 'command' | 'remotePort'>

const numberOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
const stringOr = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback

export const shouldAutoConnectCode = () => {
  try {
    return window.localStorage.getItem(CODE_AUTO_CONNECT_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export const setCodeAutoConnect = (enabled: boolean) => {
  try {
    window.localStorage.setItem(CODE_AUTO_CONNECT_STORAGE_KEY, String(enabled))
  } catch {
    // A blocked or full localStorage must not prevent a native connection.
  }
}

/** Secrets are deliberately excluded from the persisted shape. */
export const saveCodeConfig = (config: CodeConfig) => {
  const stored: StoredCodeConfig = {
    backend: config.backend,
    host: config.host,
    port: config.port,
    username: config.username,
    auth: config.auth,
    mode: config.mode,
    command: config.command,
    remotePort: config.remotePort,
  }
  try {
    window.localStorage.setItem(CODE_CONFIG_STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // A blocked or full localStorage must not prevent a native connection.
  }
}

export const loadCodeConfig = (): CodeConfig => {
  let stored: Partial<StoredCodeConfig> = {}
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(CODE_CONFIG_STORAGE_KEY) ?? '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      stored = parsed as Partial<StoredCodeConfig>
    }
  } catch {
    // Invalid or unavailable storage falls back to a blank configuration.
  }
  const backend: CodeBackend = 'gatewayRelay'
  let relayOffer = ''
  try { relayOffer = stringOr(window.AndroidCodeHost?.gatewayRelaySaved?.()) } catch { relayOffer = '' }
  return {
    backend,
    host: stringOr(stored.host),
    port: numberOr(stored.port, 22),
    username: stringOr(stored.username),
    auth: stored.auth === 'key' ? 'key' : 'password',
    password: '',
    privateKey: '',
    passphrase: '',
    mode: 'attach',
    command: stringOr(stored.command, DEFAULT_CODE_COMMAND),
    remotePort: numberOr(stored.remotePort, 8787),
    token: '',
    relayOffer,
    remember: true,
  }
}

const statuses: readonly CodeConnectionStatus[] = [
  'idle', 'verifyingHostKey', 'connecting', 'startingDsh', 'ready', 'reconnecting', 'failed',
]

export const parseAndroidCodeState = (detail: string): AndroidCodeState | null => {
  try {
    const parsed: unknown = JSON.parse(detail)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { return null }
    const value = parsed as Record<string, unknown>
    if (typeof value.status !== 'string' || !statuses.includes(value.status as CodeConnectionStatus)) {
      return null
    }
    return {
      status: value.status as CodeConnectionStatus,
      message: typeof value.message === 'string' ? value.message : undefined,
      fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : undefined,
      url: typeof value.url === 'string' ? value.url : undefined,
      localPort: typeof value.localPort === 'number' ? value.localPort : undefined,
    }
  } catch {
    return null
  }
}

export const subscribeAndroidCodeState = (listener: (state: AndroidCodeState) => void) => {
  const onState = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail !== 'string') { return }
    const state = parseAndroidCodeState(detail)
    if (state) { listener(state) }
  }
  window.addEventListener('android-code-state', onState)
  return () => window.removeEventListener('android-code-state', onState)
}

const requireHost = () => {
  const host = window.AndroidCodeHost
  if (!host) { throw new Error('AndroidCodeHost is unavailable') }
  return host
}

export const connectAndroidCode = (config: CodeConfig) => {
  requireHost().connect(JSON.stringify(config))
}

export const saveRelayPairing = (offer: string) => {
  const host = requireHost()
  if (!host.gatewayRelaySave) { throw new Error('Android Relay pairing storage is unavailable') }
  host.gatewayRelaySave(offer)
}

export const disconnectAndroidCode = () => requireHost().disconnect()
export const trustAndroidCodeHostKey = () => requireHost().trustHostKey()
export const showAndroidCode = (bounds: AndroidCodeBounds) => {
  requireHost().show(JSON.stringify(bounds))
}
export const hideAndroidCode = () => window.AndroidCodeHost?.hide()
export const notifyAndroidCodeDone = (title: string, body: string) => {
  try {
    window.AndroidCodeHost?.notifyCodeDone?.(title, body)
  } catch {
    // Notification delivery is best-effort and must not disrupt the session stream.
  }
}

export const registerAndroidHtmlPreview = (id: string, html: string): string | null => {
  try {
    const url = window.AndroidCodeHost?.setHtmlPreview?.(id, html)
    return url && url.startsWith('https://localhost/_preview/') ? url : null
  } catch {
    return null
  }
}
