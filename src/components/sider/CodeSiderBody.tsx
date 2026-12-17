import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  harnessLabel,
  useCodeWorkspace,
} from '../../services/code/codeWorkspaceStore.js'
import { codeTitle, type GatewaySessionSummary } from '../../services/code/gatewayClient.js'
import { Button } from '../base/Button.js'
import {
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { Select } from '../base/Select.js'

import { closeMobileSider } from './mobileSiderState.js'
import siderStyles from './Sider.module.css'
import styles from './CodeSiderBody.module.css'

const IconFolder14 = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M1.8 4.2A1.4 1.4 0 0 1 3.2 2.8h3.1l1.4 1.5h5.1a1.4 1.4 0 0 1 1.4 1.4v6.1a1.4 1.4 0 0 1-1.4 1.4H3.2a1.4 1.4 0 0 1-1.4-1.4V4.2Z"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinejoin="round"
    />
  </svg>
)

const IconGitDiff16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx={4.2} cy={3.5} r={1.6} stroke="currentColor" strokeWidth={1.35} />
    <circle cx={11.8} cy={12.5} r={1.6} stroke="currentColor" strokeWidth={1.35} />
    <path d="M4.2 5.1v7.4M11.8 10.9V7.5a2 2 0 0 0-2-2H7.2" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" />
    <path d="M8.7 4 7 5.5 8.7 7" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const IconFiles16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2 4.3A1.3 1.3 0 0 1 3.3 3h2.9l1.3 1.4h5.2A1.3 1.3 0 0 1 14 5.7v6a1.3 1.3 0 0 1-1.3 1.3H3.3A1.3 1.3 0 0 1 2 11.7V4.3Z"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinejoin="round"
    />
  </svg>
)

const projectName = (cwd: string) => {
  const normalized = cwd.replace(/[\\/]+$/u, '')
  return normalized.split(/[\\/]/u).at(-1) || cwd
}

const updatedTimestamp = (value: string | number) => {
  if (typeof value === 'number') {
    return value > 1e12 ? value : value * 1000
  }
  const parsed = new Date(value).getTime()
  return Number.isNaN(parsed) ? 0 : parsed
}

const groupByFolder = (sessions: GatewaySessionSummary[]) => {
  const sorted = [...sessions].sort((a, b) => updatedTimestamp(b.updatedAt) - updatedTimestamp(a.updatedAt))
  const groups = new Map<string, GatewaySessionSummary[]>()
  for (const session of sorted) {
    const key = session.cwd || '.'
    const existing = groups.get(key)
    if (existing) { existing.push(session) } else { groups.set(key, [session]) }
  }
  return [...groups].map(([cwd, items]) => ({ cwd, items }))
}

const aliasKey = (agent: string, cwd: string, id: string) => JSON.stringify([agent, cwd, id])
const aliasStorage = 'singula:code:aliases:v1'
const loadAliases = (): Record<string, string> => {
  try {
    const stored = JSON.parse(localStorage.getItem(aliasStorage) || '{}')
    return Object.fromEntries(Object.entries(stored).filter((item): item is [string, string] => typeof item[1] === 'string'))
  } catch { return {} }
}

export const CodeSiderBody = () => {

  const t = useTranslate()
  const connected = useCodeWorkspace((state) => state.connected)
  const agents = useCodeWorkspace((state) => state.agents)
  const selectedAgentId = useCodeWorkspace((state) => state.selectedAgentId)
  const activeSessionId = useCodeWorkspace((state) => state.activeSessionId)
  const activeNativeSessionId = useCodeWorkspace((state) => state.activeNativeSessionId)
  const activeChatView = useCodeWorkspace((state) => state.activeChatView)
  const live = useCodeWorkspace((state) => state.liveSessions)
  const history = useCodeWorkspace((state) => state.historySessions)
  const [aliases, setAliases] = useState(loadAliases)
  const [editing, setEditing] = useState<{ key: string; row: string; text: string } | null>(null)
  const [renameFailed, setRenameFailed] = useState(false)
  const liveSessions = useMemo(() => live.map(item => ({
    ...item, title: aliases[aliasKey(item.agent, item.cwd, item.nativeSessionId || item.sessionId)] || item.title,
  })), [aliases, live])
  const historySessions = useMemo(() => history.map(item => ({
    ...item, name: aliases[aliasKey(selectedAgentId, item.cwd, item.id)] || item.name || codeTitle(item.preview)
      || projectName(item.cwd) + ' · ' + item.id.slice(-6),
  })), [aliases, history, selectedAgentId])
  const rename = (key: string, row: string, text: string) => (
    <button type="button" className={styles.rename} title={t('codeRename')} aria-label={t('codeRename')}
      onClick={() => { setRenameFailed(false); setEditing({ key, row, text }) }}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2 14l3.4-.8L14 4.6 11.4 2 2.8 10.6 2 14ZM9.5 4l2.6 2.6" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    </button>
  )
  const editor = (row: string) => editing?.row === row && (
    <form key={row} className={styles.renameForm} onSubmit={event => {
      event.preventDefault()
      const next = Object.fromEntries(Object.entries(aliases).filter(([key]) => key !== editing.key))
      if (editing.text.trim()) { next[editing.key] = editing.text.trim() }
      try { localStorage.setItem(aliasStorage, JSON.stringify(next)) } catch { setRenameFailed(true); return }
      setAliases(next)
      setEditing(null)
    }}>
      <input autoFocus maxLength={80} value={editing.text} aria-label={t('codeRename')}
        onFocus={event => event.target.select()} onKeyDown={event => { if (event.key === 'Escape') { setEditing(null) } }}
        onChange={event => setEditing({ ...editing, text: event.target.value })} />
      <small>{t(renameFailed ? 'codeRenameFailed' : 'codeRenameHint')}</small>
      <button type="button" onClick={() => setEditing(null)}>{t('cancel')}</button>
      <button type="submit">{t('confirm')}</button>
    </form>
  )
  const historyLoading = useCodeWorkspace((state) => state.historyLoading)
  const gitChangedCount = useCodeWorkspace((state) => state.gitChangedCount)
  const handlers = useCodeWorkspace((state) => state.handlers)

  const [search, setSearch] = useState('')
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({})

  const query = search.trim().toLowerCase()

  const filteredLive = useMemo(() => {
    if (!query) { return liveSessions }
    return liveSessions.filter((item) =>
      `${item.title} ${item.cwd} ${harnessLabel(item.agent)}`.toLowerCase().includes(query),
    )
  }, [liveSessions, query])

  const folderGroups = useMemo(() => {
    const groups = groupByFolder(historySessions)
    if (!query) { return groups }
    return groups
      .map((group) => {
        if (group.cwd.toLowerCase().includes(query) || projectName(group.cwd).toLowerCase().includes(query)) {
          return group
        }
        return {
          ...group,
          items: group.items.filter((item) =>
            `${item.name} ${item.preview} ${item.id}`.toLowerCase().includes(query),
          ),
        }
      })
      .filter((group) => group.items.length > 0)
  }, [historySessions, query])

  const harnessOptions = useMemo(() => (
    agents.map((agent) => ({
      value: agent.id,
      label: agent.error ? `${harnessLabel(agent.id)} (!)` : harnessLabel(agent.id),
    }))
  ), [agents])

  const liveByNativeKey = useMemo(() => {
    const map = new Map<string, { sessionId: string; running: boolean }>()
    for (const item of liveSessions) {
      if (item.nativeSessionId) {
        map.set(`${item.agent}:${item.nativeSessionId}`, { sessionId: item.sessionId, running: item.running })
      }
    }
    return map
  }, [liveSessions])

  const toggleFolder = (cwd: string) => {
    setCollapsedFolders((current) => ({ ...current, [cwd]: !current[cwd] }))
  }

  return (
    <>
      <div className={styles.harnessRow}>
        <Select
          aria-label={t('gatewayHarness')}
          className={styles.harnessSelect}
          value={selectedAgentId}
          disabled={!connected || harnessOptions.length === 0}
          options={harnessOptions.length > 0 ? harnessOptions : [{ value: '', label: t('gatewayHarness') }]}
          onChange={(next) => {
            if (next) { handlers.selectAgent?.(next) }
          }}
        />
        <Button
          variant="outlined"
          size="s"
          disabled={!connected}
          onClick={() => handlers.refreshSessions?.()}
        >
          {t('codeSiderRefresh')}
        </Button>
      </div>

      <button
        type="button"
        className={siderStyles.newChat}
        disabled={!connected}
        onClick={() => {
          handlers.startNewSession?.()
          closeMobileSider()
        }}
      >
        <span className={siderStyles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('codeSiderNewSession')}
      </button>

      <div className={siderStyles.chatSearch}>
        <span aria-hidden="true"><IconSearchOutline16 /></span>
        <input
          type="search"
          aria-label={t('codeSiderSearch')}
          placeholder={t('codeSiderSearch')}
          value={search}
          disabled={!connected}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              setSearch('')
            }
          }}
        />
      </div>

      <div className={siderStyles.listWrap}>
        <div className={siderStyles.list}>
          {!connected ? (
            <div className={siderStyles.searchStatus} role="status">
              {t('codeSiderConnectHint')}
            </div>
          ) : (
            <>
              {filteredLive.length > 0 ? (
                <div className={siderStyles.section}>
                  <div className={siderStyles.sectionHeader}>
                    {t('codeSiderOpenSessions')} · {filteredLive.length}
                  </div>
                  <div className={styles.sessionGroup}>
                    {filteredLive.map((item) => {
                      const isActive = item.sessionId === activeSessionId
                      const row = 'live:' + item.sessionId
                      if (editing?.row === row) { return editor(row) }
                      return (
                        <div
                          key={item.sessionId}
                          className={clsx(styles.sessionRow, isActive && styles.sessionRowActive)}
                        >
                          <button
                            type="button"
                            className={styles.sessionMain}
                            data-live-session={item.sessionId}
                            data-composer-state={item.composer}
                            onClick={() => {
                              handlers.attachLiveSession?.(item.sessionId)
                              closeMobileSider()
                            }}
                          >
                            <span
                              className={clsx(styles.liveDot, (item.running || item.composer === 'uploading') && styles.liveDotRunning)}
                              aria-hidden="true"
                            />
                            <span className={styles.sessionText}>
                              <span className={styles.sessionTitle}>{item.title || projectName(item.cwd)}</span>
                              <span className={styles.sessionMeta}>
                                {item.composer ? <strong>{t(item.composer === 'uploading' ? 'codeUploadActive'
                                  : item.composer === 'attention' ? 'codeDraftReview'
                                    : item.composer === 'confirming' ? 'codeSending' : 'codeDraft')} · </strong> : null}
                                {harnessLabel(item.agent)} · {projectName(item.cwd)}
                              </span>
                            </span>
                          </button>
                          {rename(aliasKey(item.agent, item.cwd, item.nativeSessionId || item.sessionId), row, item.title)}
                          <button
                            type="button"
                            className={styles.closeBtn}
                            aria-label={t('codeSiderCloseSession')}
                            title={t('codeSiderCloseSession')}
                            onClick={(event) => {
                              event.stopPropagation()
                              handlers.closeLiveSession?.(item.sessionId)
                            }}
                          >
                            <IconCloseOutline16 />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              {selectedAgentId === 'codex' && folderGroups.length > 0 ? (
                <div className={siderStyles.searchStatus}>{t('gatewayCodexHistoryHint')}</div>
              ) : null}
              {historyLoading && folderGroups.length === 0 ? (
                <div className={siderStyles.searchStatus} role="status">{t('gatewayLoading')}</div>
              ) : folderGroups.length === 0 ? (
                <div className={siderStyles.searchStatus} role="status">
                  {query ? t('gatewayHistoryNoMatches') : t('gatewayNoSessions')}
                </div>
              ) : folderGroups.map((group) => {
                const collapsed = Boolean(collapsedFolders[group.cwd]) && !query
                return (
                  <div key={group.cwd} className={siderStyles.section}>
                    <div className={styles.folderHeader}>
                      <button
                        type="button"
                        className={styles.folderToggle}
                        aria-expanded={!collapsed}
                        onClick={() => toggleFolder(group.cwd)}
                      >
                        <span className={clsx(styles.folderChevron, !collapsed && styles.folderChevronOpen)}>
                          <IconChevronRightOutline14 />
                        </span>
                        <span className={styles.folderIcon}><IconFolder14 /></span>
                        <span className={styles.folderName} title={group.cwd}>{projectName(group.cwd)}</span>
                        <span className={styles.folderCount}>{group.items.length}</span>
                      </button>
                      <button
                        type="button"
                        className={styles.folderAddBtn}
                        aria-label={t('codeSiderNewInFolder')}
                        title={t('codeSiderNewInFolder')}
                        onClick={() => {
                          handlers.startNewSession?.(group.cwd)
                          closeMobileSider()
                        }}
                      >
                        +
                      </button>
                    </div>
                    {!collapsed ? (
                      <div className={styles.sessionGroup}>
                        {group.items.map((session) => {
                          const row = 'history:' + selectedAgentId + ':' + session.id
                          if (editing?.row === row) { return editor(row) }
                          const openInfo = liveByNativeKey.get(`${selectedAgentId}:${session.id}`)
                          const isActive = Boolean(
                            (openInfo && openInfo.sessionId === activeSessionId) ||
                            (activeNativeSessionId && session.id === activeNativeSessionId &&
                              liveSessions.some(item => item.sessionId === activeSessionId && item.agent === selectedAgentId)),
                          )
                          return (
                            <div
                              key={session.id}
                              className={clsx(styles.sessionRow, isActive && styles.sessionRowActive)}
                            >
                              <button
                                type="button"
                                className={styles.sessionMain}
                                onClick={() => {
                                  handlers.resumeHistorySession?.(session)
                                  closeMobileSider()
                                }}
                              >
                                {openInfo ? (
                                  <span
                                    className={clsx(styles.liveDot, openInfo.running && styles.liveDotRunning)}
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span className={styles.sessionText}>
                                  <span className={styles.sessionTitle}>
                                    {session.name || session.preview || session.id}
                                  </span>
                                </span>
                              </button>
                              {rename(aliasKey(selectedAgentId, session.cwd, session.id), row, session.name)}
                              {openInfo ? (
                                <button
                                  type="button"
                                  className={styles.closeBtn}
                                  aria-label={t('codeSiderCloseSession')}
                                  title={t('codeSiderCloseSession')}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    handlers.closeLiveSession?.(openInfo.sessionId)
                                  }}
                                >
                                  <IconCloseOutline16 />
                                </button>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </>
          )}
        </div>
      </div>

      <div className={siderStyles.bottom}>
        <button
          type="button"
          className={clsx(siderStyles.settings, activeChatView === 'changes' && styles.footerActive)}
          disabled={!connected || !activeSessionId}
          onClick={() => {
            handlers.setChatView?.(activeChatView === 'changes' ? 'conversation' : 'changes')
            closeMobileSider()
          }}
        >
          <span className={siderStyles.settingsIcon}><IconGitDiff16 /></span>
          <span className={siderStyles.settingsLabel}>
            {t('gatewayChanges')}{gitChangedCount > 0 ? ` · ${gitChangedCount}` : ''}
          </span>
        </button>
        <button
          type="button"
          className={clsx(siderStyles.settings, activeChatView === 'files' && styles.footerActive)}
          disabled={!connected || !activeSessionId}
          onClick={() => {
            handlers.setChatView?.(activeChatView === 'files' ? 'conversation' : 'files')
            closeMobileSider()
          }}
        >
          <span className={siderStyles.settingsIcon}><IconFiles16 /></span>
          <span className={siderStyles.settingsLabel}>{t('gatewayProjectFiles')}</span>
        </button>
        <button
          type="button"
          className={siderStyles.settings}
          onClick={() => {
            closeMobileSider()
            handlers.disconnectRelay?.()
          }}
        >
          <span className={siderStyles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={siderStyles.settingsLabel}>{t('codeDisconnect')}</span>
        </button>
      </div>
    </>
  )
}
