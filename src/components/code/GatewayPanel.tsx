import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  connectGateway,
  connectGatewayRelay,
  sendGatewayCommand,
  subscribeGatewayMessages,
  type GatewayAgent,
  type GatewayGitFile,
  type GatewaySessionEvent,
  type GatewaySessionSummary,
  type GatewayWorkspaceEntry,
  type GatewayWorkspaceFile,
} from '../../services/code/gatewayClient.js'
import { saveLocalFile } from '../../services/download.js'
import { notifyAndroidCodeDone } from '../../services/code/androidCode.js'
import { useAppSection } from '../../services/code/appSection.js'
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
import styles from './GatewayPanel.module.css'

type PanelPhase = 'loading' | 'selection' | 'historyLoading' | 'history' | 'creating' |
  'backfilling' | 'historyError' | 'chat' | 'disposing'
type HistoryOperation = 'list' | 'create' | 'history'
type WorkspaceOperation = { kind: 'list' | 'read' | 'write'; path: string; directory?: string }
type GitOperation = { kind: 'status' } | { kind: 'diff'; path: string }
type LiveSessionRecord = {
  sessionId: string
  agent: string
  cwd: string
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
const MAX_WORKSPACE_UPLOAD_BYTES = 16 * 1024 * 1024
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
  const pattern = /!\[[^\]]*\]\(([^)]+)\)|`?((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/])?[\p{L}\p{N}_@#%+=,.()-]+(?:[\\/][\p{L}\p{N}_@#%+=,.()-]+)*\.(?:avif|bmp|gif|jpe?g|png|svg|webp))`?/giu
  const parts: MessageSegment[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const markdown = match[1]?.trim() ?? ''
    const reference = markdown
      ? markdown.startsWith('<') ? markdown.slice(1, markdown.indexOf('>') > 0 ? markdown.indexOf('>') : undefined)
        : markdown.split(/\s+/u)[0]
      : match[2] ?? ''
    const path = workspaceRelativePath(reference, cwd)
    if (!path) { continue }
    if (match.index > cursor) { parts.push({ kind: 'text', value: text.slice(cursor, match.index) }) }
    parts.push({ kind: 'file', path })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) { parts.push({ kind: 'text', value: text.slice(cursor) }) }
  return parts
}
const fileToBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

const isImageName = (name: string) => /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/iu.test(name)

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

const IconFilesTab14 = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2 4.3A1.3 1.3 0 0 1 3.3 3h2.9l1.3 1.4h5.2A1.3 1.3 0 0 1 14 5.7v6a1.3 1.3 0 0 1-1.3 1.3H3.3A1.3 1.3 0 0 1 2 11.7V4.3Z"
      stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round" />
  </svg>
)

const renderAssistantContent = (
  entry: ChatEntry,
  cwd: string,
  streaming: boolean,
  openFile: (path: string) => void,
  openLabel: string,
): ReactNode => {
  const segments = splitMessageSegments(entry.text, cwd)
  if (segments.length === 0) { return null }
  return segments.map((segment, index) => {
    if (segment.kind === 'file') {
      return (
        <button key={`${index}-${segment.path}`} type="button" className={styles.messageFile}
          data-workspace-path={segment.path} title={openLabel} onClick={() => openFile(segment.path)}>
          <IconImage16 />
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
  const [phase, setPhase] = useState<PanelPhase>('loading')
  const [selectionView, setSelectionView] = useState<'new' | 'history'>('new')
  const [historyFilter, setHistoryFilter] = useState('')
  const [agents, setAgents] = useState<GatewayAgent[]>([])
  const [sessions, setSessions] = useState<GatewaySessionSummary[]>([])
  const [agentId, setAgentId] = useState('')
  const [cwd, setCwd] = useState('.')
  const [model, setModel] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const [draft, setDraft] = useState('')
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
  const [workspaceLoading, setWorkspaceLoading] = useState(false)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceNotice, setWorkspaceNotice] = useState('')
  const [uploadPath, setUploadPath] = useState('.')
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const sessionRef = useRef('')
  const agentRef = useRef('')
  agentRef.current = agentId
  const cwdRef = useRef(cwd)
  cwdRef.current = cwd
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const runningRef = useRef(running)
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
  const copyTimerRef = useRef<number | null>(null)
  const selectedAgent = agents.find((agent) => agent.id === agentId)
  const enabledModels = selectedAgent?.models.filter((item) => !item.disabled) ?? []
  const projectGroups = groupHistory(sessions)
  const projectDirectories = projectGroups.map((group) => group.cwd).filter(Boolean)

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
        const agentLabel = agentRef.current || 'Code'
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
    if (message.type === 'agents/list/result') {
      setAgents(message.agents)
      setAgentId((current) => message.agents.some((agent) => agent.id === current)
        ? current : message.agents[0]?.id ?? '')
      setPhase((current) => current === 'loading' ? 'selection' : current)
      setNotice('')
      return
    }
    if (message.type === 'sessions/list/result') {
      if (historyOperation.current !== 'list' || message.agent !== historyAgent.current ||
        message.agent !== agentRef.current) { return }
      historyOperation.current = null
      const directories = groupHistory(message.sessions).map((group) => group.cwd).filter(Boolean)
      setSessions(message.sessions)
      setCwd((current) => directories.includes(current) ? current : directories[0] || current)
      setError('')
      setPhase('history')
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
        resumeRef.current = ''
        setError(nativeError(cause))
        setPhase('historyError')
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
      })
      setWorkspaceLoading(false)
      setWorkspaceError('')
      return
    }
    if (message.type === 'workspace/write/result') {
      const operation = workspaceOperation.current
      if (operation?.kind !== 'write' || operation.path !== message.relativePath) { return }
      workspaceOperation.current = null
      setUploading(false)
      setWorkspaceNotice(tRef.current('gatewayWorkspaceUploaded', { path: message.relativePath }))
      loadWorkspaceRef.current(operation.directory || '.')
      return
    }
    if (message.type === 'error') {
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
      const operation = historyOperation.current
      historyOperation.current = null
      setError(message.message)
      setRunning(false)
      setAborting(false)
      if (operation === 'list' || operation === 'create') {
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
      const operation = historyOperation.current
      historyOperation.current = null
      workspaceOperation.current = null
      setWorkspaceLoading(false)
      setUploading(false)
      setError(message.message || message.reason || tRef.current('gatewayClosed'))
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
      sessionRef.current = message.sessionId
      setSessionId(message.sessionId)
      resetWorkspace()
      setError('')
      stickToBottom.current = true
      const nativeSessionId = message.nativeSessionId || resumeRef.current
      const restoredEntries = historyOperation.current === 'create' && nativeSessionId ? entriesRef.current : []
      setLiveSessions((current) => [
        ...current.filter((item) => item.sessionId !== message.sessionId),
        {
          sessionId: message.sessionId,
          agent: agentRef.current,
          cwd: cwdRef.current,
          entries: restoredEntries,
          running: false,
          notice: tRef.current('gatewaySessionReady'),
        },
      ])
      if (historyOperation.current === 'create' && nativeSessionId) {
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
      setLiveSessions((current) => current.filter((item) => item.sessionId !== message.sessionId))
      if (!sessionRef.current || message.sessionId !== sessionRef.current) { return }
      sessionRef.current = ''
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
      setLiveSessions((current) => {
        const byId = new Map(current.map((item) => [item.sessionId, item]))
        return message.sessions.map((item) => byId.get(item.sessionId) ?? {
          sessionId: item.sessionId,
          agent: item.agent,
          cwd: item.cwd,
          entries: [],
          running: false,
          notice: tRef.current('gatewaySessionReady'),
        })
      })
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
            const title = tRef.current(titleKey, { agent: match.agent })
            const body = tRef.current('gatewayNotifyDoneBody', { project: projectName(match.cwd) })
            notifyAndroidCodeDone(title, body)
            if (!document.hidden) {
              showToast({
                key: titleKey,
                params: { agent: match.agent },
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
      applySessionEvent(message.event)
    } else if (message.type === 'session/prompt/result') {
      setRunning(message.accepted)
      if (!message.accepted) { setError(message.message || message.code || tRef.current('gatewayPromptRejected')) }
    } else if (message.type === 'session/abort/result') {
      setAborting(false)
      setRunning(false)
      setNotice(message.accepted ? tRef.current('gatewayAborted') : '')
      if (!message.accepted) { setError(message.message || message.code || tRef.current('gatewayAbortRejected')) }
    }
  }), [])

  useEffect(() => {
    try {
      setError('')
      setNotice(tRef.current('gatewayConnecting'))
      if (relayOffer) { connectGatewayRelay(relayOffer) } else { connectGateway(port, token) }
      sendGatewayCommand({ type: 'agents/list' })
    } catch (cause) {
      setError(nativeError(cause))
      setPhase('selection')
    }
  }, [port, token, relayOffer])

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

  const changeAgent = (nextAgent: string) => {
    if (nextAgent === agentId) { return }
    agentRef.current = nextAgent
    historyAgent.current = ''
    historyOperation.current = null
    resumeRef.current = ''
    setAgentId(nextAgent)
    setModel('')
    setSessions([])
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

  const resume = (session: GatewaySessionSummary) => {
    if (!agentId || !session.cwd) { return }
    resumeRef.current = session.id
    resumeConfig.current = { agent: agentId, cwd: session.cwd, model: model.trim() }
    historyOperation.current = 'history'
    setCwd(session.cwd)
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

  const resumeWithoutHistory = () => {
    const nativeSessionId = resumeRef.current
    if (!nativeSessionId) { return }
    const options = resumeConfig.current
    historyOperation.current = 'create'
    activeAssistant.current = ''
    activeMessage.current = ''
    setEntries([])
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
      setPhase('historyError')
    }
  }

  const send = () => {
    const text = draft.trim()
    if (phase !== 'chat' || !text || !sessionId || running || aborting) { return }
    stickToBottom.current = true
    setAtBottom(true)
    setEntries((current) => [...current, { id: newId('user'), role: 'user', text }])
    activeAssistant.current = ''
    activeMessage.current = ''
    setDraft('')
    setError('')
    setNotice('')
    setRunning(true)
    try {
      sendGatewayCommand({ type: 'session/prompt', sessionId, text })
    } catch (cause) {
      setRunning(false)
      setError(nativeError(cause))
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

  const dispose = () => {
    if (!sessionId) {
      showNew()
      return
    }
    setPhase('disposing')
    setError('')
    try {
      sendGatewayCommand({ type: 'session/dispose', sessionId })
    } catch (cause) {
      setPhase(phase === 'backfilling' || phase === 'historyError' ? phase : 'chat')
      setError(nativeError(cause))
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

  const parkCurrentSession = () => {
    if (sessionRef.current) {
      const snapshot: LiveSessionRecord = {
        sessionId: sessionRef.current,
        agent: agentRef.current,
        cwd: cwdRef.current,
        entries: entriesRef.current,
        running: runningRef.current,
        notice: noticeRef.current,
      }
      setLiveSessions((current) => [
        ...current.filter((item) => item.sessionId !== snapshot.sessionId),
        snapshot,
      ])
    }
    sessionRef.current = ''
    activeAssistant.current = ''
    activeMessage.current = ''
    setSessionId('')
    setRunning(false)
    setAborting(false)
    setError('')
    setNotice('')
    resetWorkspace()
    setSelectionView('new')
    setPhase('selection')
  }

  const attachLiveSession = (record: LiveSessionRecord) => {
    sessionRef.current = record.sessionId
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
  }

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
    if (file.size > MAX_WORKSPACE_UPLOAD_BYTES) {
      setWorkspaceError(t('gatewayWorkspaceUploadTooLarge'))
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
    if (!file || downloading || (file.text === undefined && file.base64 === undefined)) { return }
    setDownloading(true)
    setWorkspaceError('')
    try {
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
      if (sessionRef.current === activeSession) { setWorkspaceError(nativeError(cause)) }
    } finally {
      if (sessionRef.current === activeSession) { setDownloading(false) }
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
            <span>{item.agent} · {projectName(item.cwd)}</span>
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
    </div>
  )

  if (phase === 'chat' || phase === 'backfilling' || phase === 'historyError' || phase === 'disposing') {
    const currentProject = projectName(cwd)
    return (
      <div className={styles.panel}>
        <div className={styles.toolbar}>
          <div className={styles.sessionStatus} role="status" aria-live="polite">
            <div className={styles.sessionTitleRow}>
              <span className={styles.agentPill}>
                <span className={clsx(styles.liveDot, running && styles.liveDotRunning)} aria-hidden="true" />
                <strong>{agentId}</strong>
              </span>
              {currentProject && currentProject !== '.' ? (
                <span className={styles.projectPill} title={cwd}>{currentProject}</span>
              ) : null}
            </div>
            <span className={styles.statusSubtitle}>
              {running ? t('gatewayRunning') : notice || t('gatewayReady')}
            </span>
          </div>
          <div className={styles.controls}>
            {running ? <Button variant="dangerOutlined" size="s" disabled={aborting || phase === 'disposing'}
              onClick={abort}>{aborting ? t('gatewayAborting') : t('gatewayAbort')}</Button> : null}
            <Button variant={chatView === 'changes' ? 'primary' : 'outlined'} size="s"
              data-testid="gateway-changes-btn"
              disabled={!sessionId || phase === 'disposing'}
              onClick={chatView === 'changes' ? () => setChatView('conversation') : openChanges}>
              {chatView === 'changes' ? t('gatewayBackToChat') : t('gatewayChanges')}
            </Button>
            <Button variant={chatView === 'files' ? 'primary' : 'outlined'} size="s"
              disabled={!sessionId || phase === 'disposing'}
              onClick={chatView === 'files' ? () => setChatView('conversation') : openWorkspace}>
              <IconFilesTab14 />
              {chatView === 'files' ? t('gatewayBackToChat') : t('gatewayProjectFiles')}
            </Button>
            {sessionId ? (
              <Button variant="outlined" size="s" data-testid="gateway-switch-session"
                disabled={phase === 'disposing'} onClick={parkCurrentSession}>
                {t('gatewaySwitchSession')}
              </Button>
            ) : null}
            <Button variant="outlined" size="s" disabled={phase === 'disposing'}
              onClick={sessionId ? dispose : showNew}>
              {!sessionId ? t('gatewayBackToNew') : phase === 'disposing'
                ? t('gatewayDisposing') : t('gatewayDisposeBack')}
            </Button>
          </div>
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {phase === 'historyError' && resumeRef.current ? (
          <div className={styles.historyRecovery}>
            <Button variant="outlined" size="s" onClick={resumeWithoutHistory}>
              {t('gatewayIgnoreHistoryResume')}
            </Button>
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
                {gitFiles.map((file) => (
                  <button key={file.path} type="button" className={styles.workspaceEntry}
                    disabled={gitLoading} onClick={() => loadGitDiff(file.path)}>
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
                ))}
              </div>
            ) : null}
            {gitDiffPath ? (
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
              <span className={styles.historyMeta}>{t('gatewayWorkspaceUploadHint')}</span>
            </div>
            {workspaceNotice ? <p className={styles.workspaceNotice} role="status"
              data-testid="workspace-notice">{workspaceNotice}</p> : null}
            {workspaceError ? <p className={`${styles.error} ${styles.workspaceError}`} role="alert"
              data-testid="workspace-error">{workspaceError}</p> : null}
            {workspaceLoading ? <p className={styles.workspaceStatus} role="status">
              {t('gatewayWorkspaceLoading')}
            </p> : null}
            {!workspaceLoading && !workspaceError && workspaceEntries.length === 0 && !workspaceFile ? (
              <p className={styles.workspaceStatus}>{t('gatewayWorkspaceEmpty')}</p>
            ) : null}
            {workspaceEntries.length > 0 ? (
              <div className={styles.workspaceList}>
                {workspaceEntries.map((entry) => (
                  <button key={entry.path} type="button" className={styles.workspaceEntry}
                    data-testid={`workspace-entry-${entry.name}`} disabled={workspaceLoading}
                    onClick={() => entry.type === 'directory' ? loadWorkspace(entry.path) : readWorkspace(entry.path)}>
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
                ))}
              </div>
            ) : null}
            {workspaceFile ? (
              <section className={styles.workspacePreview} aria-label={workspaceFile.name}
                data-testid="workspace-preview">
                <div className={styles.workspacePreviewHeader}>
                  <div className={styles.workspacePreviewMeta}>
                    <strong>{workspaceFile.name}</strong>
                    <span className={styles.historyMeta}>
                      {workspaceFile.mime} · {formatFileSize(workspaceFile.size)}
                    </span>
                  </div>
                  <div className={styles.workspacePreviewActions}>
                    {workspaceFile.text !== undefined ? (
                      <Button variant="outlined" size="s"
                        onClick={() => copyText(`file:${workspaceFile.relativePath}`, workspaceFile.text ?? '')}>
                        {copiedId === `file:${workspaceFile.relativePath}` ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
                        {copiedId === `file:${workspaceFile.relativePath}` ? t('gatewayCopied') : t('gatewayCopy')}
                      </Button>
                    ) : null}
                    <Button variant="outlined" size="s" data-testid="workspace-download"
                      disabled={downloading || (workspaceFile.text === undefined && workspaceFile.base64 === undefined)}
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
                {workspaceFile.text !== undefined ? (
                  <pre className={styles.workspaceText}>{workspaceFile.text}</pre>
                ) : workspaceFile.mime.startsWith('image/') && workspaceFile.base64 !== undefined ? (
                  <img className={styles.workspaceImage} alt={workspaceFile.name}
                    src={`data:${workspaceFile.mime};base64,${workspaceFile.base64}`} />
                ) : <p className={styles.workspaceStatus}>{t('gatewayWorkspacePreviewUnavailable')}</p>}
              </section>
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
                              ? renderAssistantContent(entry, cwd, isStreamingEntry, openWorkspaceFile, t('gatewayOpenWorkspaceImage'))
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
            {phase === 'chat' && !running && !draft.trim() ? (
              <div className={styles.quickChips}>
                {(['gatewayQuickStatus', 'gatewayQuickSummary', 'gatewayQuickTests', 'gatewayQuickFix'] as const).map((key) => (
                  <button key={key} type="button" className={styles.quickChip}
                    onClick={() => {
                      setDraft(t(key))
                      promptRef.current?.focus()
                    }}>
                    {t(key)}
                  </button>
                ))}
              </div>
            ) : null}
            <form className={styles.composer} onSubmit={(event) => {
              event.preventDefault()
              send()
            }}>
              <textarea ref={promptRef} id="gateway-prompt" aria-label={t('gatewayPrompt')} rows={1} value={draft}
                disabled={phase !== 'chat'} placeholder={t('gatewayPromptPlaceholder')}
                onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    send()
                  }
                }} />
              <Button type="submit" size="m" className={styles.sendBtn}
                disabled={!draft.trim() || running || aborting || phase !== 'chat'}>
                {t('send')}
              </Button>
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
            {agentId ? <span className={styles.agentBadge}>{agentId}</span> : null}
          </div>
          {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
          {error ? <p className={styles.error} role="alert">{error}</p> : null}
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
                        <strong className={styles.historyTitle}>{session.name || session.id}</strong>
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
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.id}</option>)}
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
