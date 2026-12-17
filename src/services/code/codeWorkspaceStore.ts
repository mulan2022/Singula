import { create } from 'zustand'
import type { CodeConnectionStatus } from './androidCode.js'
import type { composerStatus } from './sessionComposers.js'
import type { GatewayAgent, GatewaySessionSummary } from './gatewayClient.js'

export const HARNESS_LABELS: Record<string, string> = {
  codex: 'Codex',
  kimi: 'Kimi Code',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  dsh: 'DSH',
}

export const harnessLabel = (id: string) => HARNESS_LABELS[id] ?? id

export const CODE_IDLE_TIMEOUT_STORAGE_KEY = 'singula:code-idle-timeout-ms'
export const DEFAULT_CODE_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000

export const CODE_IDLE_TIMEOUT_VALUES = [
  30 * 60 * 1000,
  60 * 60 * 1000,
  3 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  0,
] as const

export const loadCodeIdleTimeoutMs = (): number => {
  try {
    const raw = window.localStorage.getItem(CODE_IDLE_TIMEOUT_STORAGE_KEY)
    if (raw === null) { return DEFAULT_CODE_IDLE_TIMEOUT_MS }
    const parsed = Number(raw)
    if (parsed === 0 || (Number.isFinite(parsed) && parsed >= 60_000)) {
      return Math.floor(parsed)
    }
  } catch {
    // Ignore storage unavailability.
  }
  return DEFAULT_CODE_IDLE_TIMEOUT_MS
}

export type CodeChatView = 'conversation' | 'files' | 'changes'

export type CodeLiveSessionMeta = {
  sessionId: string
  nativeSessionId: string
  agent: string
  cwd: string
  title: string
  running: boolean
  composer?: ReturnType<typeof composerStatus>
}

export type CodeWorkspaceHandlers = {
  disconnectRelay?: () => void
  selectAgent?: (agentId: string) => void
  refreshSessions?: () => void
  startNewSession?: (cwd?: string) => void
  attachLiveSession?: (sessionId: string) => void
  resumeHistorySession?: (session: GatewaySessionSummary, agent?: string) => void
  closeLiveSession?: (sessionId: string) => void
  closeAllLiveSessions?: () => void
  setChatView?: (view: CodeChatView) => void
  syncIdleTimeout?: (ms: number) => void
}

type CodeWorkspaceState = {
  connected: boolean
  connectionStatus: CodeConnectionStatus
  agents: GatewayAgent[]
  selectedAgentId: string
  activeSessionId: string
  activeNativeSessionId: string
  activeCwd: string
  activeChatView: CodeChatView
  liveSessions: CodeLiveSessionMeta[]
  historySessions: GatewaySessionSummary[]
  historyLoading: boolean
  gitChangedCount: number
  sessionIdleMs: number
  handlers: CodeWorkspaceHandlers
}

export const useCodeWorkspace = create<CodeWorkspaceState>(() => ({
  connected: false,
  connectionStatus: 'idle',
  agents: [],
  selectedAgentId: '',
  activeSessionId: '',
  activeNativeSessionId: '',
  activeCwd: '',
  activeChatView: 'conversation',
  liveSessions: [],
  historySessions: [],
  historyLoading: false,
  gitChangedCount: 0,
  sessionIdleMs: loadCodeIdleTimeoutMs(),
  handlers: {},
}))

export const patchCodeWorkspace = (partial: Partial<Omit<CodeWorkspaceState, 'handlers'>>) => {
  useCodeWorkspace.setState(partial)
}

export const registerCodeWorkspaceHandlers = (next: Partial<CodeWorkspaceHandlers>) => {
  useCodeWorkspace.setState((state) => ({
    handlers: { ...state.handlers, ...next },
  }))
}

export const clearCodeWorkspaceHandlers = (keys: Array<keyof CodeWorkspaceHandlers>) => {
  const drop = new Set<string>(keys)
  useCodeWorkspace.setState((state) => ({
    handlers: Object.fromEntries(
      Object.entries(state.handlers).filter(([key]) => !drop.has(key)),
    ) as CodeWorkspaceHandlers,
  }))
}

export const setCodeIdleTimeoutMs = (ms: number) => {
  const normalized = ms === 0 ? 0 : Math.max(60_000, Math.floor(ms))
  try {
    window.localStorage.setItem(CODE_IDLE_TIMEOUT_STORAGE_KEY, String(normalized))
  } catch {
    // Ignore storage unavailability.
  }
  useCodeWorkspace.setState({ sessionIdleMs: normalized })
  useCodeWorkspace.getState().handlers.syncIdleTimeout?.(normalized)
}
