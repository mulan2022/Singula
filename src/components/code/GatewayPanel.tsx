import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  connectGateway,
  connectGatewayRelay,
  gatewayRoute,
  subscribeGatewayRoute,
  codeTitle,
  visiblePrompt,
  restartRelay,
  DownloadInterrupted,
  sendGatewayCommand,
  streamWorkspaceDownload,
  uploadWorkspaceFile,
  subscribeGatewayMessages,
  type GatewayAgent,
  type GatewayGitFile,
  type GatewaySessionEvent,
  type GatewaySessionSummary,
  type GatewayWorkspaceEntry,
  type GatewayWorkspaceFile,
  type SubscriptionAgent,
} from '../../services/code/gatewayClient.js'
import { saveLocalFile, saveLocalFileStream } from '../../services/download.js'
import { CodeQuotaButton } from './CodeQuotaButton.js'
import { notifyAndroidCodeDone } from '../../services/code/androidCode.js'
import { useAppSection } from '../../services/code/appSection.js'
import {
  clearCodeWorkspaceHandlers,
  harnessLabel,
  loadCodeIdleTimeoutMs,
  patchCodeWorkspace,
  registerCodeWorkspaceHandlers,
  type CodeChatView,
  type CodeWorkspaceHandlers,
} from '../../services/code/codeWorkspaceStore.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import {
  IconCheckOutline16,
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import { Markdown } from '../markdown/Markdown.js'
import { ScrollToBottomContext } from '../messages/scrollContext.js'
import { WorkspaceHtmlPreview } from './WorkspaceHtmlPreview.js'
import { WorkspacePdfViewer } from './WorkspacePdfViewer.js'
import styles from './GatewayPanel.module.css'

type PanelPhase = 'loading' | 'selection' | 'historyLoading' | 'history' | 'creating' |
  'backfilling' | 'historyError' | 'resumeError' | 'chat' | 'disposing'
type HistoryOperation = 'list' | 'create' | 'history'
type WorkspaceOperation = { kind: 'list' | 'read' | 'write'; path: string; directory?: string }
type GitOperation = { kind: 'status' } | { kind: 'diff'; path: string }
type LiveSessionRecord = {
  sessionId: string
  nativeSessionId: string
  agent: string
  cwd: string
  title: string
  entries: ChatEntry[]
  running: boolean
  notice: string
}
type ToolState = 'running' | 'done' | 'failed'
type ChatEntry = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  callId?: string
  toolState?: ToolState
}

type PersistedGatewaySession = {
  sessionId: string
  nativeSessionId: string
  agentId: string
  cwd: string
  model?: string
  entries: ChatEntry[]
  updatedAt: number
}

const PERSIST_SESSION_KEY = 'singula:gateway-session-v1'
const PERSIST_MAX_ENTRIES = 120

export const clearPersistedGatewaySession = () => {
  try {
    localStorage.removeItem(PERSIST_SESSION_KEY)
  } catch {
    // Ignore storage unavailability.
  }
}

const loadPersistedGatewaySession = (): PersistedGatewaySession | null => {
  try {
    const raw = localStorage.getItem(PERSIST_SESSION_KEY)
    if (!raw) { return null }
    const parsed = JSON.parse(raw) as Partial<PersistedGatewaySession>
    if (
      typeof parsed.sessionId !== 'string' || !parsed.sessionId ||
      typeof parsed.agentId !== 'string' || !parsed.agentId ||
      typeof parsed.cwd !== 'string' || !parsed.cwd ||
      typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)
    ) {
      clearPersistedGatewaySession()
      return null
    }
    const idleLimitMs = loadCodeIdleTimeoutMs()
    if (idleLimitMs > 0 && Date.now() - parsed.updatedAt > idleLimitMs) {
      clearPersistedGatewaySession()
      return null
    }
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries.filter((item): item is ChatEntry =>
          Boolean(item) && typeof item.id === 'string' && typeof item.text === 'string' &&
          (item.role === 'user' || item.role === 'assistant' || item.role === 'tool'),
        ).slice(-PERSIST_MAX_ENTRIES).map(item => item.role === 'user' ? { ...item, text: visiblePrompt(item.text) } : item)
      : []
    return {
      sessionId: parsed.sessionId,
      nativeSessionId: typeof parsed.nativeSessionId === 'string' ? parsed.nativeSessionId : '',
      agentId: parsed.agentId,
      cwd: parsed.cwd,
      model: typeof parsed.model === 'string' ? parsed.model : '',
      entries,
      updatedAt: parsed.updatedAt,
    }
  } catch {
    clearPersistedGatewaySession()
    return null
  }
}

const savePersistedGatewaySession = (snapshot: PersistedGatewaySession) => {
  try {
    localStorage.setItem(PERSIST_SESSION_KEY, JSON.stringify({
      ...snapshot,
      entries: snapshot.entries.slice(-PERSIST_MAX_ENTRIES),
      updatedAt: Date.now(),
    }))
  } catch {
    // Ignore quota or private-mode errors.
  }
}

type MessageSegment =
  | { kind: 'text'; value: string }
  | { kind: 'file'; path: string }

const nativeError = (error: unknown) => error instanceof Error ? error.message : String(error)
const formatUpdatedAt = (value: string | number) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}
const updatedTimestamp = (value: string | number) => {
  const timestamp = new Date(value).getTime()
  return Number.isNaN(timestamp) ? 0 : timestamp
}
const groupHistory = (sessions: GatewaySessionSummary[]) => {
  const groups = new Map<string, GatewaySessionSummary[]>()
  const sorted = [...sessions].sort((a, b) => updatedTimestamp(b.updatedAt) - updatedTimestamp(a.updatedAt))
  sorted.forEach((session) => {
    const project = groups.get(session.cwd)
    if (project) { project.push(session) } else { groups.set(session.cwd, [session]) }
  })
  return [...groups].map(([cwd, projectSessions]) => ({ cwd, sessions: projectSessions }))
}
const projectName = (cwd: string) => {
  const normalized = cwd.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).at(-1) || cwd
}
const formatFileSize = (size: number) => {
  if (!Number.isFinite(size) || size <= 0) { return '0 B' }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1)
  const value = size / 1024 ** unit
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`
}
const parentWorkspacePath = (path: string) => {
  const normalized = path.replace(/[\\/]+$/, '')
  if (!normalized || normalized === '.' || normalized === '/') { return '' }
  const separator = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return separator < 0 ? '.' : normalized.slice(0, separator) || '.'
}
const uploadLimit = (modern: boolean) => (modern ? 128 : 16) * 1024 * 1024
const workspaceUploadPath = (directory: string, name: string) => {
  const base = directory.trim().replace(/[\\/]+$/, '')
  return !base || base === '.' ? name : `${base}/${name}`
}
const workspaceRelativePath = (reference: string, cwd: string) => {
  const raw = reference.trim().replace(/^file:\/\//iu, '').replace(/\\/g, '/')
  if (!raw || /^[a-z][a-z\d+.-]*:\/\//iu.test(raw)) { return '' }
  const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  let relative = raw
  if (/^(?:[A-Za-z]:\/|\/)/u.test(raw)) {
    const windows = /^[A-Za-z]:\//u.test(raw) || /^[A-Za-z]:\//u.test(normalizedCwd)
    const left = windows ? raw.toLowerCase() : raw
    const root = windows ? normalizedCwd.toLowerCase() : normalizedCwd
    const prefix = root.endsWith('/') ? root : `${root}/`
    if (!root || !left.startsWith(prefix)) { return '' }
    relative = raw.slice(prefix.length)
  }
  relative = relative.replace(/^(?:\.\/)+/u, '')
  if (!relative || relative.split('/').some((part) => !part || part === '..')) { return '' }
  return relative
}
const splitMessageSegments = (text: string, cwd: string): MessageSegment[] => {
  const pattern = /!\[[^\]]*\]\(([^)]+)\)|\[[^\]]*\]\((<[^>\n]+\.apk>|[^()\n]+\.apk)\)|`([^`\n]+\.apk)`|`?((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/])?[\p{L}\p{N}_@#%+=,.()-]+(?:[\\/][\p{L}\p{N}_@#%+=,.()-]+)*\.(?:avif|bmp|gif|jpe?g|png|svg|webp|pdf|html?|apk)(?![\p{L}\p{N}_.-]))`?/giu
  const parts: MessageSegment[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const markdown = match[1]?.trim() ?? ''
    const apkLink = match[2]
    let reference = markdown
      ? markdown.startsWith('<') ? markdown.slice(1, markdown.indexOf('>') > 0 ? markdown.indexOf('>') : undefined)
        : markdown.split(/\s+/u)[0]
      : apkLink ? apkLink.replace(/^<|>$/gu, '') : match[3] ?? match[4] ?? ''
    if (apkLink) {
      try { reference = decodeURI(reference) } catch { /* A workspace filename may contain a literal percent sign. */ }
    }
    const path = workspaceRelativePath(reference, cwd)
    if (!path) { continue }
    if (match.index > cursor) { parts.push({ kind: 'text', value: text.slice(cursor, match.index) }) }
    parts.push({ kind: 'file', path })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) { parts.push({ kind: 'text', value: text.slice(cursor) }) }
  return parts
}
const PHOTO_COMPRESS_THRESHOLD_BYTES = 500 * 1024
const PHOTO_MAX_DIMENSION = 1600

/** Downscale large mobile camera photos so Relay uploads finish in seconds while staying sharp. */
const prepareUploadFile = async (file: File): Promise<File> => {
  if (
    file.size <= PHOTO_COMPRESS_THRESHOLD_BYTES ||
    !/^image\/(?:jpeg|jpg|png|webp)$/iu.test(file.type)
  ) {
    return file
  }
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Image load failed'))
      img.src = url
    })
    const maxSide = Math.max(image.naturalWidth, image.naturalHeight)
    const scale = maxSide > PHOTO_MAX_DIMENSION ? PHOTO_MAX_DIMENSION / maxSide : 1
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) { return file }
    ctx.drawImage(image, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84))
    if (!blob || blob.size >= file.size * 0.9) {
      return file
    }
    const baseName = file.name.replace(/\.[^.]+$/u, '') || 'photo'
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' })
  } catch {
    return file
  } finally {
    URL.revokeObjectURL(url)
  }
}

const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => {
    const result = typeof reader.result === 'string' ? reader.result : ''
    const comma = result.indexOf(',')
    if (comma < 0) {
      reject(new Error('Failed to encode file'))
      return
    }
    resolve(result.slice(comma + 1))
  }
  reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'))
  reader.readAsDataURL(file)
})

const isImageName = (name: string) => /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/iu.test(name)
const isApkName = (name: string) => /\.apk$/iu.test(name)
const isPdfFile = (file: GatewayWorkspaceFile) =>
  file.mime === 'application/pdf' || /\.pdf$/iu.test(file.name)
const isHtmlFile = (file: GatewayWorkspaceFile) =>
  file.mime === 'text/html' || /\.html?$/iu.test(file.name)

const deriveSessionTitle = (entries: ChatEntry[], cwd: string, fallback = '') => {
  const cleanFallback = codeTitle(fallback)
  if (cleanFallback && cleanFallback !== projectName(cwd)) { return cleanFallback }
  const firstUser = entries.find((item) => item.role === 'user' && item.text.trim())
  if (firstUser) {
    return codeTitle(firstUser.text) || projectName(cwd)
  }
  return projectName(cwd)
}

const defaultModelForAgent = (agent: GatewayAgent | undefined) => {
  if (!agent) { return '' }
  const enabled = agent.models.filter((item) => !item.disabled)
  return (enabled.find((item) => item.default) ?? enabled[0])?.id ?? ''
}

const withTimestampSuffix = (name: string) => {
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/gu, '')
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)}-${stamp}${name.slice(dot)}` : `${name}-${stamp}`
}

const IconPaperclip16 = () => (
  <svg width={17} height={17} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M11.6 4.7 6.3 10a1.65 1.65 0 0 0 2.33 2.33l5.15-5.15a3.1 3.1 0 0 0-4.38-4.38L4.1 8.1a4.55 4.55 0 0 0 6.44 6.44l4.16-4.16"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconStopSquare14 = () => (
  <svg width={13} height={13} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
    <rect x={2} y={2} width={10} height={10} rx={2.5} />
  </svg>
)

const IconFolder16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M1.8 4.2A1.4 1.4 0 0 1 3.2 2.8h3.1l1.4 1.5h5.1a1.4 1.4 0 0 1 1.4 1.4v6.1a1.4 1.4 0 0 1-1.4 1.4H3.2a1.4 1.4 0 0 1-1.4-1.4V4.2Z"
      stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
  </svg>
)

const IconFile16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 2.2h5.2L12.8 5.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
      stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
    <path d="M9 2.4V6h3.6" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
  </svg>
)

const IconImage16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x={2.2} y={2.8} width={11.6} height={10.4} rx={1.6} stroke="currentColor" strokeWidth={1.3} />
    <circle cx={5.7} cy={6.2} r={1.1} fill="currentColor" />
    <path d="m3.4 11.4 3.1-3.1 2.2 2.1 1.9-1.8 2 2.8" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
  </svg>
)

const renderAssistantContent = (
  entry: ChatEntry,
  cwd: string,
  streaming: boolean,
  openFile: (path: string) => void,
  openLabel: string,
  downloadLabel: string,
): ReactNode => {
  const segments = splitMessageSegments(entry.text, cwd)
  if (segments.length === 0) { return null }
  return segments.map((segment, index) => {
    if (segment.kind === 'file') {
      return (
        <button key={`${index}-${segment.path}`} type="button" className={styles.messageFile}
          data-workspace-path={segment.path} title={isApkName(segment.path) ? downloadLabel : openLabel}
          onClick={() => openFile(segment.path)}>
          {isApkName(segment.path) ? <IconDownloadOutline16 /> : isImageName(segment.path) ? <IconImage16 /> : <IconFile16 />}
          <span>{segment.path}</span>
        </button>
      )
    }
    return (
      <Markdown
        key={`${entry.id}-${index}`}
        content={segment.value}
        loading={streaming}
        cacheKey={`${entry.id}-${index}`}
        className={styles.markdown}
        disableLink={false}
      />
    )
  })
}

export const GatewayPanel = ({ port, token, relayOffer = '' }: {
  port: number
  token: string
  relayOffer?: string
}) => {
  const t = useTranslate()
  const tRef = useRef(t)
  tRef.current = t
  const initialSavedRef = useRef<PersistedGatewaySession | null | undefined>(undefined)
  if (initialSavedRef.current === undefined) {
    initialSavedRef.current = loadPersistedGatewaySession()
  }
  const initialSaved = initialSavedRef.current
  const [phase, setPhase] = useState<PanelPhase>(initialSaved ? 'chat' : 'loading')
  const [selectionView, setSelectionView] = useState<'new' | 'history'>('new')
  const [historyFilter, setHistoryFilter] = useState('')
  const [agents, setAgents] = useState<GatewayAgent[]>([])
  const [sessions, setSessions] = useState<GatewaySessionSummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [agentId, setAgentId] = useState(initialSaved?.agentId ?? '')
  const [browseAgentId, setBrowseAgentId] = useState(initialSaved?.agentId ?? '')
  const [cwd, setCwd] = useState(initialSaved?.cwd ?? '.')
  const [model, setModel] = useState(initialSaved?.model ?? '')
  const [sessionId, setSessionId] = useState(initialSaved?.sessionId ?? '')
  const [entries, setEntries] = useState<ChatEntry[]>(initialSaved?.entries ?? [])
  const [draft, setDraft] = useState('')
  const [unconfirmedDraft, setUnconfirmedDraft] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const [composerUploading, setComposerUploading] = useState(false)
  const [running, setRunning] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copiedId, setCopiedId] = useState('')
  const [atBottom, setAtBottom] = useState(true)
  const [chatView, setChatView] = useState<'conversation' | 'files' | 'changes'>('conversation')
  const [liveSessions, setLiveSessions] = useState<LiveSessionRecord[]>([])
  const [gitBranch, setGitBranch] = useState('')
  const [gitFiles, setGitFiles] = useState<GatewayGitFile[]>([])
  const [gitLoading, setGitLoading] = useState(false)
  const [gitError, setGitError] = useState('')
  const [gitDiff, setGitDiff] = useState('')
  const [gitDiffPath, setGitDiffPath] = useState('')
  const [gitDiffTruncated, setGitDiffTruncated] = useState(false)
  const [workspacePath, setWorkspacePath] = useState('.')
  const [workspaceEntries, setWorkspaceEntries] = useState<GatewayWorkspaceEntry[]>([])
  const [workspaceFile, setWorkspaceFile] = useState<GatewayWorkspaceFile | null>(null)
  const [htmlPreviewMode, setHtmlPreviewMode] = useState<'preview' | 'source'>('preview')
  const [workspaceLoading, setWorkspaceLoading] = useState(false)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceNotice, setWorkspaceNotice] = useState('')
  const [uploadPath, setUploadPath] = useState('.')
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [transfer, setTransfer] = useState({ name: '', bytes: 0, total: 0, retry: 0 })
  const [subscriptionQuotaAgents, setSubscriptionQuotaAgents] = useState<readonly SubscriptionAgent[]>([])
  const downloadRef = useRef<AbortController | null>(null)
  const uploadRef = useRef<AbortController | null>(null)
  useEffect(() => () => { downloadRef.current?.abort(); uploadRef.current?.abort() }, [])
  const sessionRef = useRef(initialSaved?.sessionId ?? '')
  const nativeSessionRef = useRef(initialSaved?.nativeSessionId ?? '')
  const workspaceGuidedSessionRef = useRef('')
  const pendingReattachRef = useRef<PersistedGatewaySession | null>(initialSaved)
  const reattachingCreateRef = useRef(false)
  const agentRef = useRef(initialSaved?.agentId ?? '')
  agentRef.current = agentId
  const browseAgentRef = useRef(initialSaved?.agentId ?? '')
  browseAgentRef.current = browseAgentId
  const phaseRef = useRef<PanelPhase>(phase)
  phaseRef.current = phase
  const liveSessionsRef = useRef(liveSessions)
  liveSessionsRef.current = liveSessions
  const pendingDisposesRef = useRef(0)
  const resumeTitleRef = useRef('')
  const cwdRef = useRef(initialSaved?.cwd ?? '.')
  cwdRef.current = cwd
  const modelRef = useRef(initialSaved?.model ?? '')
  modelRef.current = model
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const runningRef = useRef(running)
  const protocol = useRef(1)
  const [modern, setModern] = useState(false)
  const route = useSyncExternalStore(subscribeGatewayRoute, gatewayRoute)
  const [checking, setChecking] = useState(false)
  const probe = useRef<{ id: string; sent: number } | null>(null)
  const lastRevision = useRef(-1)
  const missedEvents = useRef(false)
  const observeRevision = (value?: number) => {
    if (value === undefined) { return }
    if (lastRevision.current >= 0 && value > lastRevision.current + 1) { missedEvents.current = true }
    lastRevision.current = value
  }
  const lastEvent = useRef(Date.now())
  const awaitingSend = useRef<{ session: string; id: string; row: string; text: string } | null>(null)
  const restoreUnconfirmed = () => {
    const pending = awaitingSend.current
    if (!pending || pending.session !== sessionRef.current) { return }
    awaitingSend.current = null
    workspaceGuidedSessionRef.current = ''
    setEntries(current => current.filter(entry => entry.id !== pending.row))
    setDraft(current => current ? pending.text + '\n\n' + current : pending.text)
    setUnconfirmedDraft(true)
    setRunning(false)
  }
  runningRef.current = running
  const noticeRef = useRef(notice)
  noticeRef.current = notice
  const historyAgent = useRef('')
  const resumeRef = useRef('')
  const resumeConfig = useRef({ agent: '', cwd: '', model: '' })
  const historyOperation = useRef<HistoryOperation | null>(null)
  const workspaceOperation = useRef<WorkspaceOperation | null>(null)
  const gitOperation = useRef<GitOperation | null>(null)
  const loadWorkspaceRef = useRef<(path: string) => void>(() => {})
  const nextId = useRef(0)
  const activeAssistant = useRef('')
  const activeMessage = useRef('')
  const stickToBottom = useRef(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const composerUploadInputRef = useRef<HTMLInputElement>(null)
  const composerUploadResolver = useRef<{
    path: string
    resolve: (relativePath: string) => void
    reject: (error: { code: string; message: string }) => void
  } | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const selectedAgent = agents.find((agent) => agent.id === agentId)
  const enabledModels = selectedAgent?.models.filter((item) => !item.disabled) ?? []
  const projectGroups = groupHistory(sessions)
  const projectDirectories = projectGroups.map((group) => group.cwd).filter(Boolean)
  const resumeStatus = entries.length ? 'gatewayHistoryReadOnly' : 'gatewayResumeFailed'

  const filterTerm = historyFilter.trim().toLowerCase()
  const filteredGroups = filterTerm
    ? projectGroups
        .map((group) => {
          const cwdMatches = group.cwd.toLowerCase().includes(filterTerm)
          const matched = cwdMatches
            ? group.sessions
            : group.sessions.filter((session) =>
                (session.name || '').toLowerCase().includes(filterTerm) ||
                (session.preview || '').toLowerCase().includes(filterTerm) ||
                session.id.toLowerCase().includes(filterTerm),
              )
          return { ...group, sessions: matched }
        })
        .filter((group) => group.sessions.length > 0)
    : projectGroups

  const newId = (prefix: string) => `${prefix}-${++nextId.current}`
  const resetWorkspace = () => {
    uploadRef.current?.abort()
    uploadRef.current = null
    downloadRef.current?.abort()
    downloadRef.current = null
    workspaceOperation.current = null
    gitOperation.current = null
    setChatView('conversation')
    setWorkspacePath('.')
    setWorkspaceEntries([])
    setWorkspaceFile(null)
    setWorkspaceLoading(false)
    setWorkspaceError('')
    setWorkspaceNotice('')
    setUploadPath('.')
    setUploading(false)
    setDownloading(false)
    setGitBranch('')
    setGitFiles([])
    setGitLoading(false)
    setGitError('')
    setGitDiff('')
    setGitDiffPath('')
    setGitDiffTruncated(false)
  }

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id)
      if (copyTimerRef.current !== null) { window.clearTimeout(copyTimerRef.current) }
      copyTimerRef.current = window.setTimeout(() => setCopiedId(''), 1600)
    })
  }

  useEffect(() => () => {
    if (copyTimerRef.current !== null) { window.clearTimeout(copyTimerRef.current) }
  }, [])

  const scrollToBottomIfSticky = useCallback(() => {
    const scroll = scrollRef.current
    if (scroll && stickToBottom.current) {
      scroll.scrollTop = scroll.scrollHeight
    }
  }, [])

  const handleConversationScroll = () => {
    const scroll = scrollRef.current
    if (!scroll) { return }
    const distance = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop
    const nearBottom = distance < 72
    stickToBottom.current = nearBottom
    setAtBottom(nearBottom)
  }

  const applySessionEvent = (event: GatewaySessionEvent) => {
    if (event.kind === 'text_delta' && typeof event.text === 'string') {
      setEntries((current) => {
        const messageId = typeof event.messageId === 'string' ? event.messageId : ''
        if (activeAssistant.current && (!messageId || !activeMessage.current || activeMessage.current === messageId)) {
          if (messageId) { activeMessage.current = messageId }
          return current.map((entry) => entry.id === activeAssistant.current
            ? { ...entry, text: entry.text + event.text } : entry)
        }
        const id = newId('assistant')
        activeAssistant.current = id
        activeMessage.current = messageId
        return [...current, { id, role: 'assistant', text: event.text }]
      })
      return
    }
    if (event.kind === 'tool_call_started' && typeof event.callId === 'string' &&
      typeof event.tool === 'string') {
      setEntries((current) => [...current, {
        id: newId('tool'), role: 'tool', callId: event.callId, toolState: 'running',
        text: tRef.current('gatewayToolStarted', { tool: event.tool }),
      }])
      return
    }
    if (event.kind === 'tool_call_ended' && typeof event.callId === 'string') {
      const failed = event.result === 'failed'
      setEntries((current) => current.map((entry) => entry.role === 'tool' && entry.callId === event.callId
        ? {
            ...entry,
            toolState: failed ? 'failed' : 'done',
            text: entry.text + ' · ' + tRef.current(failed ? 'gatewayToolFailed' : 'gatewayToolFinished'),
          }
        : entry))
      return
    }
    if (event.kind === 'turn_ended') {
      awaitingSend.current = null
      setChecking(false)
      activeAssistant.current = ''
      activeMessage.current = ''
      setRunning(false)
      setAborting(false)
      const outcome = event.outcome && typeof event.outcome.kind === 'string' ? event.outcome.kind : ''
      if (outcome === 'failed') {
        const details = [event.outcome.error, event.outcome.message, event.outcome.detail]
          .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
          .filter((value, index, values) => values.indexOf(value) === index)
        setError([tRef.current('gatewayTurnFailed'), ...details].join('\n'))
        setNotice('')
      } else {
        setNotice(outcome ? tRef.current('gatewayTurnStatus', { status: outcome }) : '')
      }
      const awayFromCode = document.hidden || useAppSection.getState().active !== 'code'
      if (awayFromCode && outcome !== 'aborted') {
        const failed = outcome === 'failed'
        const titleKey = failed ? 'gatewayNotifyFailedTitle' : 'gatewayNotifyDoneTitle'
        const agentLabel = harnessLabel(agentRef.current) || 'Code'
        const title = tRef.current(titleKey, { agent: agentLabel })
        const lastAssistant = [...entriesRef.current].reverse().find((item) => item.role === 'assistant' && item.text.trim())
        const snippet = lastAssistant
          ? lastAssistant.text.replace(/\s+/gu, ' ').trim().slice(0, 140)
          : tRef.current('gatewayNotifyDoneBody', { project: projectName(cwdRef.current) })
        notifyAndroidCodeDone(title, snippet)
        if (!document.hidden) {
          showToast({
            key: titleKey,
            params: { agent: agentLabel },
            ...(failed ? { type: 'error' as const } : {}),
          })
        }
      }
    }
  }

  useEffect(() => subscribeGatewayMessages((message) => {
    if (message.type === 'workspace/upload/result' || message.type === 'workspace/upload/error' ||
      message.type === 'workspace/download/result' || message.type === 'workspace/download/error' ||
      message.type === 'subscription/quotas/result') { return }
    if (message.type === 'gateway/open') {
      probe.current = null
      setChecking(false)
      setError('')
      try {
        sendGatewayCommand({ type: 'gateway/config', sessionIdleMs: loadCodeIdleTimeoutMs(), protocol: 2 })
      } catch {
        // Ignore transient config sync error.
      }
      if (sessionRef.current) {
        try {
          if (!relayOffer) { sendGatewayCommand({ type: 'sessions/active' }) }
          if (!pendingReattachRef.current) {
            sendGatewayCommand({ type: 'session/sync', sessionId: sessionRef.current })
          }
        } catch {
          // Next sync attempt will retry when open.
        }
      }
      return
    }
    if (message.type === 'agents/list/result') {
      setAgents(message.agents)
      const resolvedAgentId = message.agents.some((agent) => agent.id === agentRef.current)
        ? agentRef.current : message.agents[0]?.id ?? ''
      setAgentId(resolvedAgentId)
      const resolvedBrowseId = message.agents.some((agent) => agent.id === browseAgentRef.current)
        ? browseAgentRef.current : resolvedAgentId
      setBrowseAgentId(resolvedBrowseId)
      browseAgentRef.current = resolvedBrowseId
      const resolvedAgent = message.agents.find((agent) => agent.id === resolvedAgentId)
      const defaultModel = defaultModelForAgent(resolvedAgent)
      if (!modelRef.current && defaultModel) {
        setModel(defaultModel)
      }
      setPhase((current) => current === 'loading' ? 'selection' : current)
      setNotice('')
      if (resolvedBrowseId) {
        historyAgent.current = resolvedBrowseId
        setHistoryLoading(true)
        try {
          sendGatewayCommand({ type: 'sessions/list', agent: resolvedBrowseId })
        } catch {
          setHistoryLoading(false)
        }
      }
      return
    }
    if (message.type === 'sessions/list/result') {
      const matchesBrowse = message.agent === browseAgentRef.current || message.agent === historyAgent.current
      if (!matchesBrowse) { return }
      const wasHistoryOp = historyOperation.current === 'list'
      if (wasHistoryOp) { historyOperation.current = null }
      const directories = groupHistory(message.sessions).map((group) => group.cwd).filter(Boolean)
      setSessions(message.sessions)
      setHistoryLoading(false)
      if (phaseRef.current !== 'chat') {
        setCwd((current) => directories.includes(current) ? current : directories[0] || current)
        setError('')
      }
      if (wasHistoryOp) {
        setPhase('history')
      }
      return
    }
    if (message.type === 'session/history/result') {
      if (historyOperation.current !== 'history' || message.nativeSessionId !== resumeRef.current ||
        message.agent !== resumeConfig.current.agent || message.agent !== agentRef.current) { return }
      const nativeSessionId = resumeRef.current
      const options = resumeConfig.current
      historyOperation.current = 'create'
      activeAssistant.current = ''
      activeMessage.current = ''
      stickToBottom.current = true
      setEntries(message.entries.map((entry) => ({
        id: newId(`history-${entry.role}`), role: entry.role, text: entry.text,
      })))
      setError('')
      setNotice(tRef.current('gatewayCreating'))
      setPhase('creating')
      try {
        sendGatewayCommand({
          type: 'session/create', agent: options.agent, cwd: options.cwd, resume: nativeSessionId,
          ...(options.model ? { model: options.model } : {}),
        })
      } catch (cause) {
        historyOperation.current = null
        setError(nativeError(cause))
        setNotice('')
        setPhase('resumeError')
      }
      return
    }
    if (message.type === 'workspace/list/result') {
      if (workspaceOperation.current?.kind !== 'list') { return }
      workspaceOperation.current = null
      setWorkspaceEntries(message.entries)
      setWorkspaceLoading(false)
      setWorkspaceError('')
      return
    }
    if (message.type === 'workspace/read/result') {
      const operation = workspaceOperation.current
      if (operation?.kind !== 'read' || operation.path !== message.relativePath) { return }
      workspaceOperation.current = null
      setWorkspaceFile({
        relativePath: message.relativePath,
        name: message.name,
        mime: message.mime,
        size: message.size,
        text: message.text,
        base64: message.base64,
        downloadRevision: message.downloadRevision,
      })
      setHtmlPreviewMode('preview')
      setWorkspaceLoading(false)
      setWorkspaceError('')
      return
    }
    if (message.type === 'workspace/write/result') {
      const quickUpload = composerUploadResolver.current
      if (quickUpload && quickUpload.path === message.relativePath) {
        composerUploadResolver.current = null
        quickUpload.resolve(message.relativePath)
        return
      }
      const operation = workspaceOperation.current
      if (operation?.kind !== 'write' || operation.path !== message.relativePath) { return }
      workspaceOperation.current = null
      setUploading(false)
      setWorkspaceNotice(tRef.current('gatewayWorkspaceUploaded', { path: message.relativePath }))
      loadWorkspaceRef.current(operation.directory || '.')
      return
    }
    if (message.type === 'error') {
      const quickUpload = composerUploadResolver.current
      if (quickUpload) {
        composerUploadResolver.current = null
        quickUpload.reject({ code: message.code, message: message.message })
        return
      }
      if (gitOperation.current) {
        gitOperation.current = null
        setGitLoading(false)
        setGitError(message.message)
        return
      }
      if (workspaceOperation.current) {
        workspaceOperation.current = null
        setWorkspaceLoading(false)
        setUploading(false)
        setWorkspaceError(message.message)
        return
      }
      if (message.code === 'invalid_session' && pendingDisposesRef.current > 0) {
        pendingDisposesRef.current -= 1
        return
      }
      if (
        message.code === 'invalid_session' &&
        sessionRef.current &&
        phaseRef.current !== 'disposing' &&
        !reattachingCreateRef.current &&
        agentRef.current &&
        cwdRef.current
      ) {
        reattachingCreateRef.current = true
        setError('')
        setNotice(tRef.current('gatewayCreating'))
        try {
          sendGatewayCommand({
            type: 'session/create',
            agent: agentRef.current,
            cwd: cwdRef.current,
            ...(nativeSessionRef.current ? { resume: nativeSessionRef.current } : {}),
          })
          return
        } catch {
          reattachingCreateRef.current = false
        }
      }
      const operation = historyOperation.current
      historyOperation.current = null
      if (message.code === 'prompt_failed') { restoreUnconfirmed() }
      setError(message.code === 'resume_in_use' ? tRef.current('gatewayResumeInUse') : message.message)
      setNotice('')
      setRunning(false)
      setAborting(false)
      if (operation === 'create' && resumeRef.current) {
        setPhase('resumeError')
      } else if (operation === 'list' || operation === 'create') {
        resumeRef.current = ''
        setPhase('history')
      } else if (operation === 'history') {
        setPhase('historyError')
      } else {
        setPhase((current) => current === 'creating' || current === 'loading'
          ? 'selection' : current === 'disposing' ? 'chat' : current)
      }
      return
    }
    if (message.type === 'gateway/close') {
      probe.current = null
      protocol.current = 1
      setModern(false)
      setChecking(false)
      setSubscriptionQuotaAgents([])
      const quickUpload = composerUploadResolver.current
      if (quickUpload) {
        composerUploadResolver.current = null
        quickUpload.reject({ code: 'gateway_closed', message: message.message || tRef.current('gatewayClosed') })
      }
      const operation = historyOperation.current
      historyOperation.current = null
      if (!uploadRef.current) { workspaceOperation.current = null }
      setWorkspaceLoading(false)
      if (!uploadRef.current) { setUploading(false) }
      const reconnecting = message.message === 'Singula Relay reconnecting'
      if (reconnecting && sessionRef.current) {
        setNotice(tRef.current('gatewayConnecting'))
      } else {
        setError(message.message || message.reason || tRef.current('gatewayClosed'))
      }
      setRunning(false)
      setAborting(false)
      if (operation === 'list' || operation === 'create') {
        resumeRef.current = ''
        setPhase('history')
      } else if (operation === 'history') {
        setPhase('historyError')
      } else {
        setPhase((current) => current === 'loading' ? 'selection' : current)
      }
      return
    }
    if (message.type === 'session/created') {
      if (awaitingSend.current?.session === sessionRef.current) { restoreUnconfirmed() }
      lastRevision.current = -1
      setRunning(false)
      const keepReattachedEntries = reattachingCreateRef.current
      reattachingCreateRef.current = false
      pendingReattachRef.current = null
      sessionRef.current = message.sessionId
      nativeSessionRef.current = message.nativeSessionId || resumeRef.current || nativeSessionRef.current
      if (message.model) { setModel(message.model) }
      setSessionId(message.sessionId)
      resetWorkspace()
      setError('')
      stickToBottom.current = true
      const nativeSessionId = message.nativeSessionId || resumeRef.current
      const restoredEntries = (keepReattachedEntries || (historyOperation.current === 'create' && nativeSessionId))
        ? entriesRef.current : []
      const title = deriveSessionTitle(restoredEntries, cwdRef.current, resumeTitleRef.current)
      resumeTitleRef.current = ''
      setLiveSessions((current) => [
        ...current.filter((item) => item.sessionId !== message.sessionId),
        {
          sessionId: message.sessionId,
          nativeSessionId: nativeSessionId || '',
          agent: agentRef.current,
          cwd: cwdRef.current,
          title,
          entries: restoredEntries,
          running: false,
          notice: tRef.current('gatewaySessionReady'),
        },
      ])
      if (keepReattachedEntries || (historyOperation.current === 'create' && nativeSessionId)) {
        historyOperation.current = null
        resumeRef.current = ''
        setNotice(tRef.current('gatewaySessionReady'))
        setPhase('chat')
        return
      }
      setEntries([])
      historyOperation.current = null
      resumeRef.current = ''
      setNotice(tRef.current('gatewaySessionReady'))
      setPhase('chat')
      return
    }
    if (message.type === 'session/disposed') {
      if (pendingDisposesRef.current > 0) {
        pendingDisposesRef.current -= 1
      }
      const remaining = liveSessionsRef.current.filter((item) => item.sessionId !== message.sessionId)
      setLiveSessions(remaining)
      if (!sessionRef.current || message.sessionId !== sessionRef.current) { return }
      clearPersistedGatewaySession()
      pendingReattachRef.current = null
      reattachingCreateRef.current = false
      sessionRef.current = ''
      nativeSessionRef.current = ''
      resumeRef.current = ''
      historyOperation.current = null
      activeAssistant.current = ''
      activeMessage.current = ''
      setSessionId('')
      setEntries([])
      setRunning(false)
      setAborting(false)
      setSelectionView('new')
      setPhase('selection')
      setNotice(tRef.current('gatewayDisposed'))
      setError('')
      resetWorkspace()
      return
    }
    if (message.type === 'sessions/active/result') {
      if (protocol.current === 1 && probe.current && sessionRef.current) {
        probe.current = null
        const active = message.sessions.find(item => item.sessionId === sessionRef.current)
        if (!active?.running || awaitingSend.current) {
          sendGatewayCommand({ type: 'session/sync', sessionId: sessionRef.current })
        }
      }
      setLiveSessions((current) => {
        const byId = new Map(current.map((item) => [item.sessionId, item]))
        return message.sessions.map((item) => {
          const existing = byId.get(item.sessionId)
          const itemEntries = existing?.entries ?? (item.sessionId === sessionRef.current ? entriesRef.current : [])
          return existing
            ? {
                ...existing,
                nativeSessionId: item.nativeSessionId || existing.nativeSessionId,
                running: item.running ?? existing.running,
              }
            : {
                sessionId: item.sessionId,
                nativeSessionId: item.nativeSessionId ?? '',
                agent: item.agent,
                cwd: item.cwd,
                title: deriveSessionTitle(itemEntries, item.cwd),
                entries: itemEntries,
                running: item.running ?? false,
                notice: tRef.current('gatewaySessionReady'),
              }
        })
      })
      const pending = pendingReattachRef.current
      if (pending) {
        pendingReattachRef.current = null
        const alive = message.sessions.find((item) => item.sessionId === pending.sessionId)
        if (alive) {
          sessionRef.current = alive.sessionId
          nativeSessionRef.current = alive.nativeSessionId || pending.nativeSessionId
          setRunning(alive.running ?? false)
          setNotice(tRef.current('gatewaySessionReady'))
          setError('')
          try {
            sendGatewayCommand({ type: 'session/sync', sessionId: alive.sessionId })
          } catch {
            // Ignore transient sync error.
          }
        } else if (!reattachingCreateRef.current) {
          reattachingCreateRef.current = true
          setNotice(tRef.current('gatewayCreating'))
          try {
            sendGatewayCommand({
              type: 'session/create',
              agent: pending.agentId,
              cwd: pending.cwd,
              ...(pending.model ? { model: pending.model } : {}),
              ...(pending.nativeSessionId ? { resume: pending.nativeSessionId } : {}),
            })
          } catch {
            reattachingCreateRef.current = false
            clearPersistedGatewaySession()
            sessionRef.current = ''
            setSessionId('')
            setPhase('selection')
          }
        }
      }
      return
    }
    if (message.type === 'session/sync/result') {
      if (!sessionRef.current || message.sessionId !== sessionRef.current) { return }
      lastRevision.current = message.revision ?? -1
      missedEvents.current = false
      lastEvent.current = Date.now()
      setChecking(message.pending)
      setAborting(false)
      activeAssistant.current = ''
      activeMessage.current = ''
      const pending = awaitingSend.current
      const confirmed = pending?.session === message.sessionId && (message.lastInputId === pending.id ||
        (protocol.current === 1 && [...message.entries].reverse().find(entry => entry.role === 'user')?.text === pending.text))
      const missing = pending && pending.session === message.sessionId && !confirmed && !message.running
      if (missing) { restoreUnconfirmed() }
      else if (confirmed) { awaitingSend.current = null }
      nativeSessionRef.current = message.nativeSessionId || nativeSessionRef.current
      if (message.model) { setModel(message.model) }
      setRunning(message.running)
      setError('')
      setNotice(message.running ? tRef.current('gatewayRunning') : tRef.current('gatewaySessionReady'))
      if (message.entries.length > 0) {
        setEntries((current) => {
          // Restore the overlapping tail only. Native history can be much longer
          // than the Gateway's rolling window and tool cards are local.
          const synced = message.entries
          const plain = current.filter(item => item.role !== 'tool')
          let start = 0
          let overlap = 0
          for (let i = plain.length - 1; i >= Math.max(0, plain.length - synced.length); i--) {
            const entry = plain[i]
            const j = synced.findLastIndex(item => entry.role === item.role && entry.text === item.text)
            if (j < 0) { continue }
            start = j
            overlap = plain.length - i
            if (entry.role === 'user') { break }
          }
          // A partial first assistant message has no preceding prompt on
          // some resumed sessions. Keep that bubble when the prefix matches.
          if (!overlap && plain.at(-1)?.role === 'assistant' && synced[0].role === 'assistant' &&
              synced[0].text.startsWith(plain[plain.length - 1].text)) { overlap = 1 }
          const next = [...current]
          let cursor = overlap ? current.indexOf(plain[plain.length - overlap]) : current.length
          let last: ChatEntry | undefined
          for (const item of synced.slice(start)) {
            while (next[cursor]?.role === 'tool') { cursor++ }
            const local = next[cursor]
            if (local?.role === item.role && (item.role === 'assistant' || local.text === item.text)) {
              last = { ...local, text: item.text }
              next[cursor] = last
            } else {
              last = { id: newId('sync-' + item.role), role: item.role, text: item.text }
              next.splice(cursor, 0, last)
            }
            cursor++
          }
          if (message.running && last?.role === 'assistant') {
            activeAssistant.current = last.id
            activeMessage.current = message.activeMessageId ?? ''
          }
          return next
        })
      }
      return
    }
    if (message.type === 'gateway/config/result') {
      protocol.current = message.protocol
      setModern(message.protocol === 2)
      setSubscriptionQuotaAgents(message.subscriptionQuotaAgents)
      return
    }
    if (message.type === 'session/status/result') {
      if (probe.current?.id !== message.requestId || message.sessionId !== sessionRef.current) { return }
      probe.current = null
      if (message.pending) { setChecking(true); return }
      if (message.lastInputId && message.lastInputId === awaitingSend.current?.id) { awaitingSend.current = null }
      if (!message.exists || runningRef.current !== message.running || awaitingSend.current ||
          missedEvents.current || lastRevision.current !== message.revision) {
        sendGatewayCommand({ type: 'session/sync', sessionId: message.sessionId })
      } else {
        setChecking(message.running && Date.now() - lastEvent.current > 30_000)
      }
      return
    }
    if (!sessionRef.current || message.sessionId !== sessionRef.current) {
      if (message.type === 'session/event' && message.event.kind === 'turn_ended') {
        const bgOutcome = message.event.outcome && typeof message.event.outcome.kind === 'string'
          ? message.event.outcome.kind : ''
        setLiveSessions((current) => {
          const match = current.find((item) => item.sessionId === message.sessionId)
          if (match && bgOutcome !== 'aborted') {
            const failed = bgOutcome === 'failed'
            const titleKey = failed ? 'gatewayNotifyFailedTitle' : 'gatewayNotifyDoneTitle'
            const title = tRef.current(titleKey, { agent: harnessLabel(match.agent) })
            const body = tRef.current('gatewayNotifyDoneBody', { project: projectName(match.cwd) })
            notifyAndroidCodeDone(title, body)
            if (!document.hidden) {
              showToast({
                key: titleKey,
                params: { agent: harnessLabel(match.agent) },
                ...(failed ? { type: 'error' as const } : {}),
              })
            }
          }
          return current.map((item) =>
            item.sessionId === message.sessionId ? { ...item, running: false } : item,
          )
        })
      }
      return
    }
    if (message.type === 'git/status/result') {
      if (gitOperation.current?.kind !== 'status') { return }
      gitOperation.current = null
      setGitBranch(message.branch)
      setGitFiles(message.files)
      setGitLoading(false)
      setGitError('')
      return
    }
    if (message.type === 'git/diff/result') {
      if (gitOperation.current?.kind !== 'diff') { return }
      gitOperation.current = null
      setGitDiffPath(message.path)
      setGitDiff(message.diff)
      setGitDiffTruncated(message.truncated)
      setGitLoading(false)
      setGitError('')
      return
    }
    if (message.type === 'session/event') {
      lastEvent.current = Date.now()
      setChecking(false)
      observeRevision(message.revision)
      applySessionEvent(message.event)
    } else if (message.type === 'session/prompt/result') {
      observeRevision(message.revision)
      const pending = awaitingSend.current
      if (!pending || pending.session !== message.sessionId || (protocol.current === 2 &&
          message.inputId && pending.id !== message.inputId)) { return }
      if (message.accepted) { awaitingSend.current = null } else { restoreUnconfirmed() }
      setRunning(message.running ?? message.accepted)
      if (!message.accepted) { setError(message.message || message.code || tRef.current('gatewayPromptRejected')) }
    } else if (message.type === 'session/abort/result') {
      setAborting(false)
      const stopped = message.accepted || message.code === 'no_active_turn'
      if (stopped) {
        awaitingSend.current = null
        setChecking(false)
        setRunning(false)
        activeAssistant.current = ''
        activeMessage.current = ''
        setEntries((current) => current.map((entry) => entry.role === 'tool' && entry.toolState === 'running'
          ? { ...entry, toolState: 'done' } : entry))
        setNotice(tRef.current('gatewayAborted'))
        window.setTimeout(() => promptRef.current?.focus(), 0)
      } else {
        setNotice('')
        setError(message.message || message.code || tRef.current('gatewayAbortRejected'))
      }
    }
  }), [relayOffer])

  useEffect(() => {
    try {
      setError('')
      setNotice(tRef.current('gatewayConnecting'))
      if (relayOffer) { connectGatewayRelay(relayOffer) } else { connectGateway(port, token) }
      sendGatewayCommand({ type: 'agents/list' })
      sendGatewayCommand({ type: 'sessions/active' })
    } catch (cause) {
      setError(nativeError(cause))
      setPhase((current) => current === 'loading' ? 'selection' : current)
    }
  }, [port, token, relayOffer])

  // Check liveness independently of generation speed. Only synchronize state,
  // never replay a prompt, if an acknowledgement or final event was lost.
  useEffect(() => {
    if (phase !== 'chat' || !sessionId) { return }
    probe.current = null
    lastRevision.current = -1
    missedEvents.current = false
    const check = () => {
      if (document.hidden || sessionRef.current !== sessionId) { return }
      const now = Date.now()
      if (probe.current) {
        if (now - probe.current.sent < 15_000) { return }
        probe.current = null
        setNotice(tRef.current('gatewayConnecting'))
        if (!restartRelay()) { connectGateway(port, token) }
        return
      }
      if (protocol.current !== 2 && !runningRef.current && !awaitingSend.current) { return }
      const id = crypto.randomUUID()
      probe.current = { id, sent: now }
      try {
        if (protocol.current === 2) { sendGatewayCommand({ type: 'session/status', sessionId, requestId: id }) }
        else { sendGatewayCommand({ type: 'sessions/active' }) }
      } catch { setChecking(true) }
    }
    const interval = window.setInterval(check, 10_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [phase, sessionId, port, token])

  useEffect(() => {
    if (phase === 'chat' && sessionId && agentId && cwd) {
      savePersistedGatewaySession({
        sessionId,
        nativeSessionId: nativeSessionRef.current,
        agentId,
        cwd,
        model,
        entries,
        updatedAt: Date.now(),
      })
    }
  }, [phase, sessionId, agentId, cwd, model, entries])

  useEffect(() => {
    scrollToBottomIfSticky()
  }, [entries, scrollToBottomIfSticky])

  useEffect(() => {
    const input = promptRef.current
    if (!input) { return }
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 148)}px`
  }, [draft, chatView, phase])

  const showNew = () => {
    historyOperation.current = null
    resumeRef.current = ''
    setSelectionView('new')
    setPhase('selection')
    setError('')
    setNotice('')
  }

  const showHistory = () => {
    if (!agentId) { return }
    resumeRef.current = ''
    historyOperation.current = 'list'
    historyAgent.current = agentId
    setHistoryFilter('')
    setSelectionView('history')
    setPhase('historyLoading')
    setError('')
    setNotice('')
    try {
      sendGatewayCommand({ type: 'sessions/list', agent: agentId })
    } catch (cause) {
      historyOperation.current = null
      setError(nativeError(cause))
      setPhase('history')
    }
  }

  const fetchSessionsForAgent = (targetAgent: string) => {
    if (!targetAgent) { return }
    historyAgent.current = targetAgent
    setHistoryLoading(true)
    try {
      sendGatewayCommand({ type: 'sessions/list', agent: targetAgent })
    } catch {
      setHistoryLoading(false)
    }
  }

  const changeAgent = (nextAgent: string) => {
    if (nextAgent === agentId && nextAgent === browseAgentId) { return }
    agentRef.current = nextAgent
    browseAgentRef.current = nextAgent
    historyOperation.current = null
    resumeRef.current = ''
    setAgentId(nextAgent)
    setBrowseAgentId(nextAgent)
    const nextAgentObj = agents.find((agent) => agent.id === nextAgent)
    setModel(defaultModelForAgent(nextAgentObj))
    setSessions([])
    fetchSessionsForAgent(nextAgent)
  }

  const selectSidebarAgent = (nextAgent: string) => {
    if (!nextAgent) { return }
    browseAgentRef.current = nextAgent
    setBrowseAgentId(nextAgent)
    if (phaseRef.current !== 'chat') {
      agentRef.current = nextAgent
      setAgentId(nextAgent)
      const nextAgentObj = agents.find((agent) => agent.id === nextAgent)
      setModel(defaultModelForAgent(nextAgentObj))
    }
    setSessions([])
    fetchSessionsForAgent(nextAgent)
  }

  const switchSessionModel = (nextModel: string) => {
    setModel(nextModel)
    if (phase !== 'chat' || !agentId || !cwd || running || aborting || composerUploading) { return }
    reattachingCreateRef.current = true
    setError('')
    setNotice(t('gatewayCreating'))
    try {
      sendGatewayCommand({
        type: 'session/create',
        agent: agentId,
        cwd,
        ...(nextModel.trim() ? { model: nextModel.trim() } : {}),
        ...(nativeSessionRef.current ? { resume: nativeSessionRef.current } : {}),
      })
    } catch (cause) {
      reattachingCreateRef.current = false
      setError(nativeError(cause))
    }
  }

  const load = () => {
    if (!agentId || !cwd.trim()) { return }
    historyOperation.current = null
    resumeRef.current = ''
    setPhase('creating')
    setError('')
    setNotice(t('gatewayCreating'))
    try {
      sendGatewayCommand({
        type: 'session/create', agent: agentId, cwd: cwd.trim(),
        ...(model.trim() ? { model: model.trim() } : {}),
      })
    } catch (cause) {
      setError(nativeError(cause))
      setPhase('selection')
    }
  }

  const resume = (session: GatewaySessionSummary, overrideAgent?: string) => {
    const targetAgent = overrideAgent || agentRef.current
    if (!targetAgent || !session.cwd) { return }
    const existingLive = liveSessionsRef.current.find(
      (item) => item.agent === targetAgent && item.nativeSessionId && item.nativeSessionId === session.id,
    )
    if (existingLive) {
      if (existingLive.sessionId === sessionRef.current) {
        setChatView('conversation')
        setPhase('chat')
      } else {
        attachLiveSession(existingLive)
      }
      return
    }
    if (sessionRef.current) {
      snapshotCurrentSession()
      sessionRef.current = ''
      nativeSessionRef.current = ''
      setSessionId('')
    }
    const targetAgentObj = agents.find((agent) => agent.id === targetAgent)
    const nextModel = targetAgent === agentRef.current ? model.trim() : defaultModelForAgent(targetAgentObj)
    agentRef.current = targetAgent
    setAgentId(targetAgent)
    setModel(nextModel)
    resumeRef.current = session.id
    resumeTitleRef.current = session.name || codeTitle(session.preview)
    resumeConfig.current = { agent: targetAgent, cwd: session.cwd, model: nextModel }
    historyOperation.current = 'history'
    setEntries([])
    setCwd(session.cwd)
    setChatView('conversation')
    setPhase('backfilling')
    setError('')
    setNotice(t('gatewayLoading'))
    try {
      const options = resumeConfig.current
      sendGatewayCommand({ type: 'session/history', agent: options.agent, nativeSessionId: session.id })
    } catch (cause) {
      historyOperation.current = null
      setError(nativeError(cause))
      setPhase('historyError')
    }
  }

  const retryResume = (ignoreHistory: boolean) => {
    const nativeSessionId = resumeRef.current
    if (!nativeSessionId) { return }
    const options = resumeConfig.current
    historyOperation.current = 'create'
    activeAssistant.current = ''
    activeMessage.current = ''
    if (ignoreHistory) { setEntries([]) }
    setError('')
    setNotice(t('gatewayCreating'))
    setPhase('creating')
    try {
      sendGatewayCommand({
        type: 'session/create', agent: options.agent, cwd: options.cwd, resume: nativeSessionId,
        ...(options.model ? { model: options.model } : {}),
      })
    } catch (cause) {
      historyOperation.current = null
      setError(nativeError(cause))
      setNotice('')
      setPhase('resumeError')
    }
  }

  const uploadBlocks = async (session: string, path: string, file: File, progress?: (sent: number, total: number) => void) => {
    if (uploadRef.current || sessionRef.current !== session) { throw new Error(t('gatewayClosed')) }
    const controller = new AbortController()
    uploadRef.current = controller
    try {
      await uploadWorkspaceFile(session, path, file, controller.signal, progress)
      controller.signal.throwIfAborted()
      return path
    } catch (error) {
      if (error instanceof DownloadInterrupted) { throw new Error(t('gatewayUploadInterrupted')) }
      throw error
    } finally {
      if (uploadRef.current === controller) { uploadRef.current = null }
    }
  }

  const uploadSingleComposerFile = async (
    activeSession: string,
    rawFile: File,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<string> => {
    const file = modern ? rawFile : await prepareUploadFile(rawFile)
    const cleanName = file.name.replace(/[\\/]/gu, '_').trim() || 'upload.bin'
    if (modern && file.size > 0) {
      try { return await uploadBlocks(activeSession, cleanName, file, onProgress) }
      catch (error) {
        if ((error as { code?: string }).code !== 'workspace_exists') { throw error }
        return uploadBlocks(activeSession, withTimestampSuffix(cleanName), file, onProgress)
      }
    }
    const base64 = await fileToBase64(file)
    if (sessionRef.current !== activeSession) { throw new Error(t('gatewayClosed')) }
    const attempt = (targetPath: string) => new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (composerUploadResolver.current?.path === targetPath) {
          composerUploadResolver.current = null
          reject({ code: 'timeout', message: 'Upload timed out. Please retry.' })
        }
      }, 120_000)
      composerUploadResolver.current = {
        path: targetPath,
        resolve: (value) => {
          window.clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          window.clearTimeout(timer)
          reject(err)
        },
      }
      try {
        sendGatewayCommand(
          { type: 'workspace/write', sessionId: activeSession, path: targetPath, base64 },
          { onChunkProgress: onProgress },
        )
      } catch (cause) {
        window.clearTimeout(timer)
        composerUploadResolver.current = null
        reject({ code: 'send_failed', message: nativeError(cause) })
      }
    })
    try {
      return await attempt(cleanName)
    } catch (cause) {
      const err = cause as { code?: string; message?: string }
      if (err?.code === 'workspace_exists') {
        return await attempt(withTimestampSuffix(cleanName))
      }
      throw new Error(err?.message || nativeError(cause))
    }
  }

  const addComposerFiles = (files: FileList | null) => {
    if (!files || files.length === 0) { return }
    const accepted: File[] = []
    for (const file of Array.from(files)) {
      if (file.size > uploadLimit(modern)) {
        setError(t(modern ? 'gatewayLargeUploadLimit' : 'gatewayWorkspaceUploadTooLarge'))
        continue
      }
      accepted.push(file)
    }
    if (accepted.length > 0) {
      setError('')
      setPendingFiles((current) => [...current, ...accepted])
    }
  }

  const send = async () => {
    const rawText = draft.trim()
    const filesToUpload = pendingFiles
    if (phase !== 'chat' || (!rawText && filesToUpload.length === 0) || !sessionId || running ||
        awaitingSend.current?.session === sessionId || aborting || composerUploading) {
      return
    }
    const activeSession = sessionRef.current || sessionId
    let finalText = rawText
    if (filesToUpload.length > 0) {
      setComposerUploading(true)
      setError('')
      try {
        const uploadedPaths: string[] = []
        for (let idx = 0; idx < filesToUpload.length; idx += 1) {
          const file = filesToUpload[idx]
          const prefix = `${t('gatewayUploadingFiles')} (${idx + 1}/${filesToUpload.length}) ${file.name}`
          setNotice(prefix)
          const savedPath = await uploadSingleComposerFile(
            activeSession,
            file,
            (sent, total) => setNotice(`${prefix} · ${Math.round((sent / total) * 100)}%`),
          )
          uploadedPaths.push(savedPath)
        }
        if (sessionRef.current !== activeSession) {
          setComposerUploading(false)
          setNotice('')
          return
        }
        const pathList = uploadedPaths.map((item) => `- \`${item}\``).join('\n')
        finalText = rawText
          ? t('gatewayUploadedFilesPrompt', { paths: pathList, text: rawText })
          : t('gatewayUploadedFilesOnlyPrompt', { paths: pathList })
        setPendingFiles([])
      } catch (cause) {
        setComposerUploading(false)
        setNotice('')
        setError(nativeError(cause))
        return
      }
      setComposerUploading(false)
    }

    const sendSession = sessionRef.current
    if (!sendSession || sendSession !== activeSession) { return }
    let wireText = finalText
    const targetCwd = cwdRef.current.trim()
    if (workspaceGuidedSessionRef.current !== sendSession && targetCwd && targetCwd !== '.') {
      workspaceGuidedSessionRef.current = sendSession
      wireText = `${finalText}\n\n[Singula Workspace Note: Current project directory is "${targetCwd}". Always save newly created or generated files (HTML, 3D scenes, images, PDFs, documents, scripts) inside this project directory rather than C:\\ default/temp folders, and mention their relative paths in your reply.]`
    }
    stickToBottom.current = true
    setAtBottom(true)
    const row = newId('user')
    const inputId = crypto.randomUUID()
    awaitingSend.current = { session: sendSession, id: inputId, row, text: finalText }
    lastEvent.current = Date.now()
    setChecking(false)
    setEntries((current) => [...current, { id: row, role: 'user', text: finalText }])
    activeAssistant.current = ''
    activeMessage.current = ''
    setDraft('')
    setUnconfirmedDraft(false)
    setError('')
    setNotice('')
    setRunning(true)
    try {
      sendGatewayCommand({ type: 'session/prompt', sessionId: sendSession, text: wireText,
        ...(protocol.current === 2 ? { inputId } : {}) })
    } catch (cause) {
      restoreUnconfirmed()
      if (!(cause instanceof DownloadInterrupted)) { setError(nativeError(cause)) }
    }
  }

  const abort = () => {
    if (!sessionId || aborting) { return }
    setAborting(true)
    setError('')
    try {
      sendGatewayCommand({ type: 'session/abort', sessionId })
    } catch (cause) {
      setAborting(false)
      setError(nativeError(cause))
    }
  }

  const removeLocalSession = (targetId: string) => {
    setLiveSessions((current) => current.filter((item) => item.sessionId !== targetId))
    if (targetId === sessionRef.current) {
      clearPersistedGatewaySession()
      pendingReattachRef.current = null
      reattachingCreateRef.current = false
      sessionRef.current = ''
      nativeSessionRef.current = ''
      resumeRef.current = ''
      historyOperation.current = null
      activeAssistant.current = ''
      activeMessage.current = ''
      setSessionId('')
      setEntries([])
      setRunning(false)
      setAborting(false)
      setSelectionView('new')
      setPhase('selection')
      setNotice(t('gatewayDisposed'))
      setError('')
      resetWorkspace()
    }
  }

  const closeLiveSessionById = (targetId: string) => {
    if (!targetId) { return }
    removeLocalSession(targetId)
    pendingDisposesRef.current += 1
    try {
      sendGatewayCommand({ type: 'session/dispose', sessionId: targetId })
    } catch {
      pendingDisposesRef.current = Math.max(0, pendingDisposesRef.current - 1)
    }
  }

  const closeAllLiveSessions = () => {
    const ids = new Set<string>(liveSessionsRef.current.map((item) => item.sessionId))
    if (sessionRef.current) { ids.add(sessionRef.current) }
    clearPersistedGatewaySession()
    for (const id of ids) {
      removeLocalSession(id)
      pendingDisposesRef.current += 1
      try {
        sendGatewayCommand({ type: 'session/dispose', sessionId: id })
      } catch {
        pendingDisposesRef.current = Math.max(0, pendingDisposesRef.current - 1)
      }
    }
  }

  const loadWorkspace = (path: string) => {
    if (!sessionId) { return }
    workspaceOperation.current = { kind: 'list', path }
    setWorkspacePath(path)
    setUploadPath(path)
    setWorkspaceEntries([])
    setWorkspaceFile(null)
    setWorkspaceError('')
    setWorkspaceLoading(true)
    try {
      sendGatewayCommand({ type: 'workspace/list', sessionId, path })
    } catch (cause) {
      workspaceOperation.current = null
      setWorkspaceLoading(false)
      setWorkspaceError(nativeError(cause))
    }
  }

  loadWorkspaceRef.current = loadWorkspace

  const openWorkspace = () => {
    setChatView('files')
    loadWorkspace('.')
  }

  const loadGitStatus = () => {
    if (!sessionId) { return }
    gitOperation.current = { kind: 'status' }
    setGitLoading(true)
    setGitError('')
    try {
      sendGatewayCommand({ type: 'git/status', sessionId })
    } catch (cause) {
      gitOperation.current = null
      setGitLoading(false)
      setGitError(nativeError(cause))
    }
  }

  const openChanges = () => {
    setChatView('changes')
    setGitDiff('')
    setGitDiffPath('')
    setGitDiffTruncated(false)
    loadGitStatus()
  }

  const loadGitDiff = (path: string) => {
    if (!sessionId) { return }
    gitOperation.current = { kind: 'diff', path }
    setGitLoading(true)
    setGitError('')
    try {
      sendGatewayCommand({ type: 'git/diff', sessionId, path })
    } catch (cause) {
      gitOperation.current = null
      setGitLoading(false)
      setGitError(nativeError(cause))
    }
  }

  const snapshotCurrentSession = () => {
    if (!sessionRef.current) { return }
    const snapshot: LiveSessionRecord = {
      sessionId: sessionRef.current,
      nativeSessionId: nativeSessionRef.current,
      agent: agentRef.current,
      cwd: cwdRef.current,
      title: deriveSessionTitle(entriesRef.current, cwdRef.current),
      entries: entriesRef.current,
      running: runningRef.current,
      notice: noticeRef.current,
    }
    setLiveSessions((current) => [
      ...current.filter((item) => item.sessionId !== snapshot.sessionId),
      snapshot,
    ])
  }

  const parkCurrentSession = (targetCwd?: string, targetAgent?: string) => {
    snapshotCurrentSession()
    sessionRef.current = ''
    nativeSessionRef.current = ''
    activeAssistant.current = ''
    activeMessage.current = ''
    setSessionId('')
    setRunning(false)
    setAborting(false)
    setError('')
    setNotice('')
    resetWorkspace()
    if (targetAgent) {
      agentRef.current = targetAgent
      setAgentId(targetAgent)
      const nextAgentObj = agents.find((agent) => agent.id === targetAgent)
      setModel(defaultModelForAgent(nextAgentObj))
    }
    if (targetCwd) {
      cwdRef.current = targetCwd
      setCwd(targetCwd)
    }
    setSelectionView('new')
    setPhase('selection')
  }

  const attachLiveSession = (record: LiveSessionRecord) => {
    if (sessionRef.current && sessionRef.current !== record.sessionId) {
      snapshotCurrentSession()
    }
    sessionRef.current = record.sessionId
    nativeSessionRef.current = record.nativeSessionId
    agentRef.current = record.agent
    cwdRef.current = record.cwd
    activeAssistant.current = ''
    activeMessage.current = ''
    setSessionId(record.sessionId)
    setAgentId(record.agent)
    setCwd(record.cwd)
    setEntries(record.entries)
    setRunning(record.running)
    setAborting(false)
    setNotice(record.notice)
    setError('')
    resetWorkspace()
    stickToBottom.current = true
    setPhase('chat')
    try {
      sendGatewayCommand({ type: 'session/sync', sessionId: record.sessionId })
    } catch {
      // Cached entries are already displayed.
    }
  }

  const workspaceBridgeRef = useRef<CodeWorkspaceHandlers>({})

  workspaceBridgeRef.current = {
    selectAgent: (nextAgent: string) => {
      selectSidebarAgent(nextAgent)
    },
    refreshSessions: () => {
      try {
        sendGatewayCommand({ type: 'agents/list' })
        sendGatewayCommand({ type: 'sessions/active' })
        const target = browseAgentRef.current || agentRef.current
        if (target) { fetchSessionsForAgent(target) }
      } catch {
        // Ignore transient refresh failure.
      }
    },
    startNewSession: (targetCwd?: string) => {
      const targetAgent = browseAgentRef.current || agentRef.current
      parkCurrentSession(targetCwd, targetAgent || undefined)
    },
    attachLiveSession: (targetSessionId: string) => {
      if (targetSessionId === sessionRef.current) {
        setChatView('conversation')
        setPhase('chat')
        return
      }
      const match = liveSessionsRef.current.find((item) => item.sessionId === targetSessionId)
      if (match) {
        attachLiveSession(match)
      }
    },
    resumeHistorySession: (session: GatewaySessionSummary) => {
      resume(session, browseAgentRef.current || agentRef.current)
    },
    closeLiveSession: (targetSessionId: string) => {
      closeLiveSessionById(targetSessionId)
    },
    closeAllLiveSessions: () => {
      closeAllLiveSessions()
    },
    setChatView: (view: CodeChatView) => {
      if (!sessionRef.current) { return }
      setPhase('chat')
      if (view === 'files') {
        openWorkspace()
      } else if (view === 'changes') {
        openChanges()
      } else {
        setChatView('conversation')
      }
    },
    syncIdleTimeout: (ms: number) => {
      try {
        sendGatewayCommand({ type: 'gateway/config', sessionIdleMs: ms, protocol: 2 })
      } catch {
        // Synced on next gateway/open.
      }
    },
  }

  useEffect(() => {
    registerCodeWorkspaceHandlers({
      selectAgent: (id) => workspaceBridgeRef.current.selectAgent?.(id),
      refreshSessions: () => workspaceBridgeRef.current.refreshSessions?.(),
      startNewSession: (targetCwd) => workspaceBridgeRef.current.startNewSession?.(targetCwd),
      attachLiveSession: (id) => workspaceBridgeRef.current.attachLiveSession?.(id),
      resumeHistorySession: (session) => workspaceBridgeRef.current.resumeHistorySession?.(session),
      closeLiveSession: (id) => workspaceBridgeRef.current.closeLiveSession?.(id),
      closeAllLiveSessions: () => workspaceBridgeRef.current.closeAllLiveSessions?.(),
      setChatView: (view) => workspaceBridgeRef.current.setChatView?.(view),
      syncIdleTimeout: (ms) => workspaceBridgeRef.current.syncIdleTimeout?.(ms),
    })
    return () => {
      clearCodeWorkspaceHandlers([
        'selectAgent',
        'refreshSessions',
        'startNewSession',
        'attachLiveSession',
        'resumeHistorySession',
        'closeLiveSession',
        'closeAllLiveSessions',
        'setChatView',
        'syncIdleTimeout',
      ])
    }
  }, [])

  useEffect(() => {
    const mergedLive = liveSessions.map((item) => (
      item.sessionId === sessionId
        ? {
            sessionId: item.sessionId,
            nativeSessionId: nativeSessionRef.current || item.nativeSessionId,
            agent: agentId || item.agent,
            cwd: cwd || item.cwd,
            title: deriveSessionTitle(entries, cwd || item.cwd, item.title),
            running,
          }
        : {
            sessionId: item.sessionId,
            nativeSessionId: item.nativeSessionId,
            agent: item.agent,
            cwd: item.cwd,
            title: item.title || deriveSessionTitle(item.entries, item.cwd),
            running: item.running,
          }
    ))
    if (sessionId && !mergedLive.some((item) => item.sessionId === sessionId)) {
      mergedLive.push({
        sessionId,
        nativeSessionId: nativeSessionRef.current,
        agent: agentId,
        cwd,
        title: deriveSessionTitle(entries, cwd),
        running,
      })
    }
    patchCodeWorkspace({
      agents,
      selectedAgentId: browseAgentId || agentId,
      activeSessionId: sessionId,
      activeNativeSessionId: nativeSessionRef.current,
      activeCwd: cwd,
      activeChatView: chatView,
      liveSessions: mergedLive,
      historySessions: sessions,
      historyLoading,
      gitChangedCount: gitFiles.length,
    })
  }, [agents, browseAgentId, agentId, sessionId, cwd, chatView, liveSessions, entries, running, sessions, historyLoading, gitFiles.length])

  const readWorkspace = (path: string) => {
    if (!sessionId) { return }
    workspaceOperation.current = { kind: 'read', path }
    setWorkspaceFile(null)
    setWorkspaceError('')
    setWorkspaceLoading(true)
    try {
      sendGatewayCommand({ type: 'workspace/read', sessionId, path })
    } catch (cause) {
      workspaceOperation.current = null
      setWorkspaceLoading(false)
      setWorkspaceError(nativeError(cause))
    }
  }

  const openWorkspaceFile = (path: string) => {
    const parent = parentWorkspacePath(path) || '.'
    setChatView('files')
    setWorkspacePath(parent)
    setUploadPath(parent)
    setWorkspaceEntries([])
    readWorkspace(path)
  }

  const uploadWorkspace = async (file: File | undefined) => {
    const activeSession = sessionRef.current
    if (!file || !activeSession || uploading || workspaceLoading) { return }
    if (file.size > uploadLimit(modern)) {
      setWorkspaceError(t(modern ? 'gatewayLargeUploadLimit' : 'gatewayWorkspaceUploadTooLarge'))
      setWorkspaceNotice('')
      return
    }
    const name = file.name.replace(/[\\/]/g, '_').trim()
    if (!name) { return }
    const directory = uploadPath.trim() || workspacePath || '.'
    const path = workspaceUploadPath(directory, name)
    const operation: WorkspaceOperation = { kind: 'write', path, directory }
    workspaceOperation.current = operation
    setUploading(true)
    setWorkspaceError('')
    setWorkspaceNotice('')
    try {
      if (modern && file.size > 0) {
        await uploadBlocks(activeSession, path, file, (bytes, total) => {
          setWorkspaceNotice(`${name} · ${Math.floor(100 * bytes / total)}%`)
        })
        if (sessionRef.current !== activeSession || workspaceOperation.current !== operation) { return }
        workspaceOperation.current = null
        setUploading(false)
        setWorkspaceNotice(t('gatewayWorkspaceUploaded', { path }))
        loadWorkspaceRef.current(directory)
        return
      }
      const base64 = await fileToBase64(file)
      if (sessionRef.current !== activeSession || workspaceOperation.current !== operation) { return }
      sendGatewayCommand({ type: 'workspace/write', sessionId: activeSession, path, base64 })
    } catch (cause) {
      if (workspaceOperation.current === operation) { workspaceOperation.current = null }
      if (sessionRef.current === activeSession) {
        setUploading(false)
        setWorkspaceError(nativeError(cause))
      }
    }
  }

  const downloadWorkspaceFile = async () => {
    const file = workspaceFile
    const activeSession = sessionRef.current
    if (!file || !activeSession || downloadRef.current ||
      (file.text === undefined && file.base64 === undefined && !file.downloadRevision)) { return }
    const controller = new AbortController()
    downloadRef.current = controller
    setDownloading(true)
    setWorkspaceError('')
    try {
      if (file.downloadRevision) {
        const download = { ...file, downloadRevision: file.downloadRevision }
        const progress = (bytes: number, retry: number) => {
          if (downloadRef.current === controller) { setTransfer({ name: file.name, bytes, total: file.size, retry }) }
        }
        progress(0, 0)
        const source = (offset: number) => streamWorkspaceDownload(activeSession, download, controller.signal, offset, progress, modern)
        await saveLocalFileStream(file.name, file.mime, source, controller.signal, {
          revisionKey: JSON.stringify([activeSession, file.relativePath, file.downloadRevision, file.size]),
          size: file.size,
        })
        return
      }
      let blob: Blob
      if (file.base64 !== undefined) {
        const binary = atob(file.base64)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) { bytes[index] = binary.charCodeAt(index) }
        blob = new Blob([bytes], { type: file.mime || 'application/octet-stream' })
      } else {
        blob = new Blob([file.text ?? ''], { type: file.mime || 'text/plain' })
      }
      await saveLocalFile(file.name, blob)
    } catch (cause) {
      if (!controller.signal.aborted && sessionRef.current === activeSession) {
        setWorkspaceError(cause instanceof DownloadInterrupted ? t('gatewayDownloadInterrupted') : nativeError(cause))
      }
    } finally {
      if (downloadRef.current === controller) {
        downloadRef.current = null
        setDownloading(false)
        setTransfer({ name: '', bytes: 0, total: 0, retry: 0 })
      }
    }
  }

  const liveSessionsBar = liveSessions.length > 0 ? (
    <div className={styles.liveBar} data-testid="gateway-live-sessions">
      <span className={styles.liveBarLabel}>{t('gatewayLiveSessions')}</span>
      <div className={styles.liveChips}>
        {liveSessions.map((item) => (
          <button key={item.sessionId} type="button" className={styles.liveChip}
            onClick={() => attachLiveSession(item)}>
            <span className={clsx(styles.liveDot, item.running && styles.liveDotRunning)} aria-hidden="true" />
            <span>{harnessLabel(item.agent)} · {projectName(item.cwd)}</span>
          </button>
        ))}
      </div>
    </div>
  ) : null

  const viewTabs = (
    <div className={styles.viewSwitch} aria-label={t('gatewaySessionView')}>
      <Button size="s" variant={selectionView === 'new' ? 'primary' : 'outlined'}
        className={clsx(styles.viewTab, selectionView === 'new' && styles.viewTabActive)}
        data-testid="gateway-new-tab"
        disabled={phase === 'loading' || phase === 'creating' || phase === 'historyLoading'}
        onClick={showNew}>{t('gatewayNew')}</Button>
      <Button size="s" variant={selectionView === 'history' ? 'primary' : 'outlined'}
        className={clsx(styles.viewTab, selectionView === 'history' && styles.viewTabActive)}
        data-testid="gateway-history-tab"
        disabled={phase === 'loading' || phase === 'creating' || phase === 'historyLoading'}
        onClick={showHistory}>{t('gatewayHistory')}</Button>
      <CodeQuotaButton agents={subscriptionQuotaAgents}
        preferredAgent={selectionView === 'history' ? browseAgentId || agentId : agentId} />
    </div>
  )

  const renderWorkspacePreviewCard = (file: GatewayWorkspaceFile) => {
    const canLivePreview = isHtmlFile(file) && file.text !== undefined
    return (
      <section className={styles.workspacePreview} aria-label={file.name}
        data-testid="workspace-preview">
        <div className={styles.workspacePreviewHeader}>
          <div className={styles.workspacePreviewMeta}>
            <strong>{file.name}</strong>
            <span className={styles.historyMeta}>
              {file.mime} · {formatFileSize(file.size)}
            </span>
          </div>
          <div className={styles.workspacePreviewActions}>
            {canLivePreview ? (
              <Button variant="outlined" size="s"
                onClick={() => setHtmlPreviewMode((mode) => mode === 'preview' ? 'source' : 'preview')}>
                {htmlPreviewMode === 'preview' ? t('gatewaySourceMode') : t('gatewayPreviewMode')}
              </Button>
            ) : null}
            {file.text !== undefined ? (
              <Button variant="outlined" size="s"
                onClick={() => copyText(`file:${file.relativePath}`, file.text ?? '')}>
                {copiedId === `file:${file.relativePath}` ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
                {copiedId === `file:${file.relativePath}` ? t('gatewayCopied') : t('gatewayCopy')}
              </Button>
            ) : null}
            <Button variant="outlined" size="s" data-testid="workspace-download"
              disabled={downloading || (file.text === undefined && file.base64 === undefined && !file.downloadRevision)}
              onClick={downloadWorkspaceFile}>
              <IconDownloadOutline16 />
              {downloading ? t('gatewayWorkspaceDownloading') : t('gatewayWorkspaceDownload')}
            </Button>
            <button type="button" className={styles.iconActionBtn}
              aria-label={t('gatewayClosePreview')} title={t('gatewayClosePreview')}
              onClick={() => setWorkspaceFile(null)}>
              <IconCloseOutline16 />
            </button>
          </div>
        </div>
        {canLivePreview && htmlPreviewMode === 'preview' ? (
          <WorkspaceHtmlPreview html={file.text ?? ''} name={file.name} />
        ) : file.text !== undefined ? (
          <pre className={styles.workspaceText}>{file.text}</pre>
        ) : file.mime.startsWith('image/') && file.base64 !== undefined ? (
          <img className={styles.workspaceImage} alt={file.name}
            src={`data:${file.mime};base64,${file.base64}`} />
        ) : isPdfFile(file) && file.base64 !== undefined ? (
          <WorkspacePdfViewer base64={file.base64} name={file.name} />
        ) : <p className={styles.workspaceStatus}>{t('gatewayWorkspacePreviewUnavailable')}</p>}
      </section>
    )
  }

  if (phase === 'chat' || phase === 'backfilling' || phase === 'historyError' || phase === 'resumeError' || phase === 'disposing') {
    const currentProject = projectName(cwd)
    return (
      <div className={styles.panel}>
        <div className={styles.toolbar}>
          <div className={styles.sessionStatus} role="status" aria-live="polite">
            <div className={styles.sessionTitleRow}>
              <span className={styles.agentPill}>
                <span className={clsx(styles.liveDot, running && styles.liveDotRunning)} aria-hidden="true" />
                <strong>{harnessLabel(agentId)}</strong>
              </span>
              {currentProject && currentProject !== '.' ? (
                <span className={styles.projectPill} title={cwd}>{currentProject}</span>
              ) : null}
              {enabledModels.length > 0 ? (
                <select
                  className={styles.modelSelect}
                  aria-label={t('gatewaySwitchModel')}
                  title={t('gatewaySwitchModel')}
                  value={model}
                  disabled={running || aborting || composerUploading || phase !== 'chat'}
                  onChange={(event) => switchSessionModel(event.target.value)}
                >
                  {!model ? <option value="">{t('gatewayModel')}</option> : null}
                  {enabledModels.map((item) => (
                    <option key={item.id} value={item.id}>{item.displayName || item.id}</option>
                  ))}
                </select>
              ) : null}
            </div>
            <span className={styles.statusSubtitle}>
              {relayOffer && route !== 'offline' ? <span data-testid="gateway-route" data-route={route}>
                {t(route === 'lan' ? 'gatewayRouteLan' : route === 'p2p' ? 'gatewayRouteP2p' :
                  route === 'relay' ? 'gatewayRouteRelay' : 'gatewayRouteTrying')} ·{' '}
              </span> : null}
              {running ? t(checking ? 'gatewayChecking' : 'gatewayRunning') : phase === 'resumeError' ? t(resumeStatus) : notice || t('gatewayReady')}
            </span>
          </div>
          <div className={styles.controls}>
            <CodeQuotaButton agents={subscriptionQuotaAgents} preferredAgent={agentId} />
            {chatView !== 'conversation' ? (
              <Button variant="outlined" size="s"
                disabled={phase === 'disposing'}
                onClick={() => setChatView('conversation')}>
                {t('gatewayBackToChat')}
              </Button>
            ) : null}
          </div>
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {(phase === 'historyError' || phase === 'resumeError') && resumeRef.current ? (
          <div className={styles.historyRecovery}>
            <Button variant="outlined" size="s" onClick={() => retryResume(phase === 'historyError')}>
              {t(phase === 'historyError' ? 'gatewayIgnoreHistoryResume' : 'gatewayRetryResume')}
            </Button>
            <Button variant="outlined" size="s" onClick={showHistory}>{t('gatewayBackToHistory')}</Button>
          </div>
        ) : null}
        {chatView === 'changes' ? (
          <section className={styles.workspace} aria-label={t('gatewayChanges')} data-testid="git-changes-panel">
            <div className={styles.workspaceHeader}>
              <div className={styles.workspaceLocation}>
                <strong>{t('gatewayChanges')}</strong>
                {gitBranch ? <span className={styles.diffBranch}>{gitBranch}</span> : null}
              </div>
              <Button variant="outlined" size="s" disabled={gitLoading} onClick={loadGitStatus}>
                {t('gatewayRefresh')}
              </Button>
            </div>
            {gitError ? <p className={`${styles.error} ${styles.workspaceError}`} role="alert">{gitError}</p> : null}
            {gitLoading ? <p className={styles.workspaceStatus} role="status">{t('gatewayChangesLoading')}</p> : null}
            {!gitLoading && !gitError && gitFiles.length === 0 ? (
              <p className={styles.workspaceStatus}>{t('gatewayChangesClean')}</p>
            ) : null}
            {gitFiles.length > 0 ? (
              <div className={styles.workspaceList}>
                {gitFiles.map((file) => {
                  const expanded = gitDiffPath === file.path
                  return (
                    <div key={file.path} className={styles.workspaceItemGroup}>
                      <button type="button"
                        className={clsx(styles.workspaceEntry, expanded && styles.workspaceEntryActive)}
                        disabled={gitLoading}
                        onClick={() => {
                          if (expanded) {
                            setGitDiffPath('')
                            setGitDiff('')
                          } else {
                            loadGitDiff(file.path)
                          }
                        }}>
                        <span className={clsx(
                          styles.diffBadge,
                          file.status === 'M' && styles.diffBadgeM,
                          (file.status === 'A' || file.status === '?') && styles.diffBadgeA,
                          file.status === 'D' && styles.diffBadgeD,
                          file.status === 'R' && styles.diffBadgeR,
                        )}>{file.status}</span>
                        <span className={styles.workspaceEntryName}>
                          <strong>{file.path}</strong>
                        </span>
                        <span className={styles.workspaceEntryEnd}><IconChevronRightOutline14 /></span>
                      </button>
                      {expanded ? (
                        <section className={styles.workspacePreview} aria-label={gitDiffPath} data-testid="git-diff-preview">
                          <div className={styles.workspacePreviewHeader}>
                            <div className={styles.workspacePreviewMeta}>
                              <strong>{gitDiffPath}</strong>
                              {gitDiffTruncated ? <span className={styles.historyMeta}>{t('gatewayDiffTruncated')}</span> : null}
                            </div>
                            <div className={styles.workspacePreviewActions}>
                              {gitDiff ? (
                                <Button variant="outlined" size="s" onClick={() => copyText(`diff:${gitDiffPath}`, gitDiff)}>
                                  {copiedId === `diff:${gitDiffPath}` ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
                                  {copiedId === `diff:${gitDiffPath}` ? t('gatewayCopied') : t('gatewayCopy')}
                                </Button>
                              ) : null}
                              <button type="button" className={styles.iconActionBtn}
                                aria-label={t('gatewayClosePreview')} title={t('gatewayClosePreview')}
                                onClick={() => { setGitDiffPath(''); setGitDiff('') }}>
                                <IconCloseOutline16 />
                              </button>
                            </div>
                          </div>
                          {gitDiff.trim() ? (
                            <div className={styles.diffViewer}>
                              {gitDiff.split('\n').map((line, index) => (
                                <div key={index} className={clsx(
                                  styles.diffLine,
                                  line.startsWith('+') && !line.startsWith('+++') && styles.diffAdd,
                                  line.startsWith('-') && !line.startsWith('---') && styles.diffDel,
                                  line.startsWith('@@') && styles.diffHunk,
                                  (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')) && styles.diffMeta,
                                )}>{line || ' '}</div>
                              ))}
                            </div>
                          ) : <p className={styles.workspaceStatus}>{t('gatewayDiffEmpty')}</p>}
                        </section>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
          </section>
        ) : chatView === 'files' ? (
          <section className={styles.workspace} aria-label={t('gatewayProjectFiles')}
            data-testid="workspace-browser">
            <div className={styles.workspaceHeader}>
              <div className={styles.workspaceLocation}>
                <strong>{t('gatewayProjectFiles')}</strong>
                <code className={styles.workspacePathCode}>{workspacePath}</code>
              </div>
              <Button variant="outlined" size="s" data-testid="workspace-parent"
                disabled={workspaceLoading || !parentWorkspacePath(workspacePath)}
                onClick={() => loadWorkspace(parentWorkspacePath(workspacePath) || '.')}>
                {t('gatewayWorkspaceParent')}
              </Button>
            </div>
            <div className={styles.workspaceUpload}>
              <label htmlFor="workspace-upload-path">{t('gatewayWorkspaceUploadPath')}</label>
              <div className={styles.workspaceUploadRow}>
                <input id="workspace-upload-path" value={uploadPath} disabled={uploading || workspaceLoading}
                  placeholder={t('gatewayWorkspaceUploadPathPlaceholder')}
                  onChange={(event) => setUploadPath(event.target.value)} />
                <Button variant="outlined" size="s" data-testid="workspace-upload"
                  disabled={uploading || workspaceLoading || !sessionId}
                  onClick={() => uploadInputRef.current?.click()}>
                  <IconUploadOutline14 />
                  {uploading ? t('gatewayWorkspaceUploading') : t('gatewayWorkspaceUpload')}
                </Button>
                <input ref={uploadInputRef} type="file" hidden data-testid="workspace-upload-input"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    void uploadWorkspace(file)
                  }} />
              </div>
              <span className={styles.historyMeta}>{t(modern ? 'gatewayLargeUploadHint' : 'gatewayWorkspaceUploadHint')}</span>
              {uploading && modern ? <Button size="s" variant="outlined" onClick={() => uploadRef.current?.abort()}>{t('cancel')}</Button> : null}
            </div>
            {workspaceNotice ? <p className={styles.workspaceNotice} role="status"
              data-testid="workspace-notice">{workspaceNotice}</p> : null}
            {downloading && transfer.name ? (
              <div className={styles.workspaceNotice} data-testid="workspace-progress">
                {transfer.name} · {formatFileSize(transfer.bytes)} / {formatFileSize(transfer.total)}
                {transfer.retry ? <span role="status"> · {t('gatewayDownloadRetry', { count: String(transfer.retry) })}</span> : null}
                {' '}<Button variant="outlined" size="s" onClick={() => downloadRef.current?.abort()}>{t('cancel')}</Button>
              </div>
            ) : null}
            {workspaceError ? <p className={`${styles.error} ${styles.workspaceError}`} role="alert"
              data-testid="workspace-error">{workspaceError}</p> : null}
            {workspaceLoading ? <p className={styles.workspaceStatus} role="status">
              {t('gatewayWorkspaceLoading')}
            </p> : null}
            {!workspaceLoading && !workspaceError && workspaceEntries.length === 0 && !workspaceFile ? (
              <p className={styles.workspaceStatus}>{t('gatewayWorkspaceEmpty')}</p>
            ) : null}
            {workspaceFile && !workspaceEntries.some((entry) => entry.path === workspaceFile.relativePath)
              ? renderWorkspacePreviewCard(workspaceFile)
              : null}
            {workspaceEntries.length > 0 ? (
              <div className={styles.workspaceList}>
                {workspaceEntries.map((entry) => {
                  const expanded = entry.type === 'file' && workspaceFile?.relativePath === entry.path
                  return (
                    <div key={entry.path} className={styles.workspaceItemGroup}>
                      <button type="button"
                        className={clsx(styles.workspaceEntry, expanded && styles.workspaceEntryActive)}
                        data-testid={`workspace-entry-${entry.name}`} disabled={workspaceLoading}
                        onClick={() => {
                          if (entry.type === 'directory') {
                            loadWorkspace(entry.path)
                          } else if (expanded) {
                            setWorkspaceFile(null)
                          } else {
                            readWorkspace(entry.path)
                          }
                        }}>
                        <span className={clsx(styles.workspaceEntryIcon, entry.type === 'directory' && styles.workspaceFolderIcon)}>
                          {entry.type === 'directory' ? <IconFolder16 /> : isImageName(entry.name) ? <IconImage16 /> : <IconFile16 />}
                        </span>
                        <span className={styles.workspaceEntryName}>
                          <strong>{entry.name}</strong>
                          <span className={styles.historyMeta}>
                            {t(entry.type === 'directory' ? 'gatewayWorkspaceDirectory' : 'gatewayWorkspaceFile')}
                          </span>
                        </span>
                        <span className={styles.workspaceEntryEnd}>
                          {entry.type === 'file' ? formatFileSize(entry.size) : <IconChevronRightOutline14 />}
                        </span>
                      </button>
                      {expanded && workspaceFile ? renderWorkspacePreviewCard(workspaceFile) : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
          </section>
        ) : (
          <ScrollToBottomContext.Provider value={scrollToBottomIfSticky}>
            <div className={styles.conversationArea}>
              <div ref={scrollRef} className={styles.conversation} role="log" aria-live="polite"
                aria-label={t('gatewayConversation')} onScroll={handleConversationScroll}>
                {entries.length === 0 ? (
                  <div className={styles.emptyState}>
                    <span className={styles.emptyBadge} aria-hidden="true">{'>_'}</span>
                    <p className={styles.empty}>
                      {phase === 'backfilling' ? t('gatewayLoading') : t('gatewayEmpty')}
                    </p>
                  </div>
                ) : entries.map((entry) => {
                  const isStreamingEntry = running && entry.role === 'assistant' && entry.id === activeAssistant.current
                  return (
                    <div key={entry.id} className={clsx(styles.entry, styles[entry.role])}>
                      {entry.role === 'tool' ? (
                        <div className={clsx(
                          styles.toolPill,
                          entry.toolState === 'running' && styles.toolRunning,
                          entry.toolState === 'done' && styles.toolDone,
                          entry.toolState === 'failed' && styles.toolFailed,
                        )}>
                          <span className={styles.toolDot} aria-hidden="true" />
                          <span>{entry.text}</span>
                        </div>
                      ) : (
                        <>
                          <div className={styles.bubble}>
                            {entry.role === 'assistant'
                              ? renderAssistantContent(entry, cwd, isStreamingEntry, openWorkspaceFile,
                                t('gatewayOpenWorkspaceImage'), t('gatewayWorkspaceDownload'))
                              : entry.text}
                          </div>
                          {entry.role === 'assistant' && !isStreamingEntry && entry.text.trim() ? (
                            <div className={styles.entryActions}>
                              <button type="button" className={styles.copyBtn}
                                aria-label={t('gatewayCopy')} title={t('gatewayCopy')}
                                onClick={() => copyText(entry.id, entry.text)}>
                                {copiedId === entry.id ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
                                <span>{copiedId === entry.id ? t('gatewayCopied') : t('gatewayCopy')}</span>
                              </button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
              {entries.length > 0 ? <Button variant="outlined" size="s"
                className={clsx(styles.scrollBottom, atBottom && styles.scrollBottomQuiet)}
                data-testid="gateway-scroll-bottom"
                aria-label={t('gatewayScrollBottom')} title={t('gatewayScrollBottom')}
                onClick={() => {
                  stickToBottom.current = true
                  setAtBottom(true)
                  const scroll = scrollRef.current
                  if (scroll) { scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' }) }
                }}>↓</Button> : null}
            </div>
            {phase === 'chat' && !running && !draft.trim() && pendingFiles.length === 0 ? (
              <div className={styles.quickChips}>
                {(['gatewayQuickStatus', 'gatewayQuickSummary', 'gatewayQuickTests', 'gatewayQuickFix'] as const).map((key) => (
                  <button key={key} type="button" className={styles.quickChip}
                    onClick={() => {
                      setUnconfirmedDraft(false)
                      setDraft(t(key))
                      promptRef.current?.focus()
                    }}>
                    {t(key)}
                  </button>
                ))}
              </div>
            ) : null}
            {unconfirmedDraft ? <p className={styles.error} role="alert">{t('gatewayNotConfirmed')}</p> : null}
            {pendingFiles.length > 0 ? (
              <div className={styles.pendingFiles} data-testid="gateway-pending-files">
                {pendingFiles.map((file, index) => (
                  <span key={`${file.name}-${index}`} className={styles.pendingFileChip}>
                    <span title={file.name}>{file.name}</span>
                    <button
                      type="button"
                      className={styles.pendingFileRemove}
                      aria-label={t('gatewayRemoveFile')}
                      disabled={composerUploading}
                      onClick={() => setPendingFiles((current) => current.filter((_, i) => i !== index))}
                    >
                      <IconCloseOutline16 />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <form className={styles.composer} onSubmit={(event) => {
              event.preventDefault()
              void send()
            }}>
              <button
                type="button"
                className={styles.attachBtn}
                data-testid="gateway-attach-btn"
                aria-label={t('gatewayAttachFile')}
                title={t('gatewayAttachFile')}
                disabled={phase !== 'chat' || running || aborting || composerUploading}
                onClick={() => composerUploadInputRef.current?.click()}
              >
                <IconPaperclip16 />
              </button>
              <input
                ref={composerUploadInputRef}
                type="file"
                multiple
                hidden
                data-testid="gateway-attach-input"
                onChange={(event) => {
                  addComposerFiles(event.currentTarget.files)
                  event.currentTarget.value = ''
                }}
              />
              <textarea ref={promptRef} id="gateway-prompt" aria-label={t('gatewayPrompt')} rows={1} value={draft}
                disabled={phase !== 'chat' || composerUploading}
                placeholder={running ? t('gatewayPromptRunningPlaceholder') : t('gatewayPromptPlaceholder')}
                onChange={(event) => { setUnconfirmedDraft(false); setDraft(event.target.value) }} onKeyDown={(event) => {
                  if (event.key === 'Escape' && running && !aborting) {
                    event.preventDefault()
                    abort()
                    return
                  }
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void send()
                  }
                }} />
              {running ? (
                <button
                  type="button"
                  className={clsx(styles.stopBtn, aborting && styles.stopBtnBusy)}
                  data-testid="gateway-stop-btn"
                  aria-label={aborting ? t('gatewayAborting') : t('gatewayAbort')}
                  title={aborting ? t('gatewayAborting') : t('gatewayAbort')}
                  disabled={aborting || phase !== 'chat'}
                  onClick={abort}
                >
                  <IconStopSquare14 />
                  <span>{aborting ? t('gatewayAborting') : t('gatewayAbort')}</span>
                </button>
              ) : (
                <Button type="submit" size="m" className={styles.sendBtn}
                  disabled={(!draft.trim() && pendingFiles.length === 0) || aborting || composerUploading || phase !== 'chat'}>
                  {composerUploading ? t('gatewayWorkspaceUploading') : t('send')}
                </Button>
              )}
            </form>
          </ScrollToBottomContext.Provider>
        )}
      </div>
    )
  }

  if (selectionView === 'history') {
    return (
      <div className={styles.selectionShell}>
        <div className={styles.selection}>
          {liveSessionsBar}
          {viewTabs}
          <div className={styles.selectionHeader}>
            <h3>{t('gatewayHistory')}</h3>
            {agentId ? <span className={styles.agentBadge}>{harnessLabel(agentId)}</span> : null}
          </div>
          {agentId === 'codex' && sessions.length > 0 ? <p className={styles.notice}>{t('gatewayCodexHistoryHint')}</p> : null}
          {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          {enabledModels.length > 0 ? (
            <div className={styles.historyModelRow}>
              <label htmlFor="gateway-history-model">{t('gatewayModel')}</label>
              <select
                id="gateway-history-model"
                value={model}
                disabled={phase !== 'history'}
                onChange={(event) => setModel(event.target.value)}
              >
                {enabledModels.map((item) => (
                  <option key={item.id} value={item.id}>{item.displayName || item.id}</option>
                ))}
              </select>
            </div>
          ) : null}
          {sessions.length > 0 ? (
            <div className={styles.historySearch}>
              <input type="search" value={historyFilter} placeholder={t('gatewayHistoryFilterPlaceholder')}
                aria-label={t('gatewayHistoryFilterPlaceholder')}
                onChange={(event) => setHistoryFilter(event.target.value)} />
            </div>
          ) : null}
          {phase === 'historyLoading' ? <p className={styles.empty}>{t('gatewayLoading')}</p> : null}
          {phase !== 'historyLoading' && sessions.length === 0
            ? <p className={styles.empty}>{t('gatewayNoSessions')}</p> : null}
          {phase !== 'historyLoading' && sessions.length > 0 && filteredGroups.length === 0
            ? <p className={styles.empty}>{t('gatewayHistoryNoMatches')}</p> : null}
          <div className={styles.historyList}>
            {filteredGroups.map((group) => (
              <section key={group.cwd} className={styles.historyProject} data-project-cwd={group.cwd}>
                <h4 className={styles.historyProjectHeading}>
                  <span className={styles.projectIcon}><IconFolder16 /></span>
                  <strong>{projectName(group.cwd)}</strong>
                  {projectName(group.cwd) !== group.cwd
                    ? <span className={styles.historyMeta}>{group.cwd}</span> : null}
                </h4>
                <div className={styles.historyProjectItems}>
                  {group.sessions.map((session) => (
                    <button key={session.id} type="button" className={styles.historyItem}
                      data-testid={`gateway-history-${session.id}`} disabled={phase !== 'history'}
                      onClick={() => resume(session)}>
                      <div className={styles.historyItemTop}>
                        <strong className={styles.historyTitle}>{session.name || codeTitle(session.preview) || projectName(session.cwd) + ' · ' + session.id.slice(-6)}</strong>
                        <time className={styles.historyMeta}>{formatUpdatedAt(session.updatedAt)}</time>
                      </div>
                      {session.preview ? <span className={styles.historyPreview}>{session.preview}</span> : null}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.selectionShell}>
      <form className={styles.selection} onSubmit={(event) => {
        event.preventDefault()
        if (phase === 'selection') { load() }
      }}>
        {liveSessionsBar}
        {viewTabs}
        <div className={styles.selectionHeader}>
          <h3>{t('gatewayHarnessTitle')}</h3>
        </div>
        {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <div className={styles.fields}>
          <div className={styles.field}>
            <label htmlFor="gateway-agent">{t('gatewayHarness')}</label>
            <select id="gateway-agent" value={agentId} disabled={phase !== 'selection' || agents.length === 0}
              onChange={(event) => changeAgent(event.target.value)}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>{harnessLabel(agent.id)}</option>
              ))}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="gateway-cwd">{t('gatewayCwd')}</label>
            {projectDirectories.length > 0 ? (
              <select id="gateway-cwd" className={styles.monoField} value={cwd} disabled={phase !== 'selection'} required
                onChange={(event) => setCwd(event.target.value)}>
                {projectDirectories.map((directory) => (
                  <option key={directory} value={directory}>{directory}</option>
                ))}
              </select>
            ) : (
              <input id="gateway-cwd" className={styles.monoField} value={cwd} disabled={phase !== 'selection'} required
                onChange={(event) => setCwd(event.target.value)} />
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="gateway-model">{t('gatewayModel')}</label>
            <input id="gateway-model" className={styles.monoField} value={model} disabled={phase !== 'selection'}
              list="gateway-models" onChange={(event) => setModel(event.target.value)} />
            <datalist id="gateway-models">
              {enabledModels.map((item) => (
                <option key={item.id} value={item.id}>{item.displayName || item.id}</option>
              ))}
            </datalist>
            {enabledModels.length > 0 ? (
              <div className={styles.modelChips}>
                {enabledModels.slice(0, 6).map((item) => (
                  <button key={item.id} type="button"
                    className={clsx(styles.modelChip, model === item.id && styles.modelChipActive)}
                    disabled={phase !== 'selection'}
                    onClick={() => setModel(model === item.id ? '' : item.id)}>
                    {item.displayName || item.id}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        {selectedAgent?.error ? <p className={styles.notice} role="status">{selectedAgent.error.message}</p> : null}
        <Button type="submit" size="m" className={styles.loadBtn} disabled={phase !== 'selection' || !agentId || !cwd.trim()}>
          {phase === 'creating' || phase === 'loading' ? t('gatewayLoading') : t('gatewayLoad')}
        </Button>
      </form>
    </div>
  )
}
