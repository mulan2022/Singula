import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  harnessLabel,
  useCodeWorkspace,
} from '../../services/code/codeWorkspaceStore.js'
import type { GatewaySessionSummary } from '../../services/code/gatewayClient.js'
import { Button } from '../base/Button.js'
import {
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { Select } from '../base/Select.js'
import { openSettings } from '../settings/settingsDialogState.js'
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

export const CodeSiderBody = () => {
  const t = useTranslate()
  const connected = useCodeWorkspace((state) => state.connected)
  const agents = useCodeWorkspace((state) => state.agents)
  const selectedAgentId = useCodeWorkspace((state) => state.selectedAgentId)
  const activeSessionId = useCodeWorkspace((state) => state.activeSessionId)
  const activeNativeSessionId = useCodeWorkspace((state) => state.activeNativeSessionId)
  const activeChatView = useCodeWorkspace((state) => state.activeChatView)
  const liveSessions = useCodeWorkspace((state) => state.liveSessions)
  const historySessions = useCodeWorkspace((state) => state.historySessions)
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
                      return (
                        <div
                          key={item.sessionId}
                          className={clsx(styles.sessionRow, isActive && styles.sessionRowActive)}
                        >
                          <button
                            type="button"
                            className={styles.sessionMain}
                            onClick={() => {
                              handlers.attachLiveSession?.(item.sessionId)
                              closeMobileSider()
                            }}
                          >
                            <span
                              className={clsx(styles.liveDot, item.running && styles.liveDotRunning)}
                              aria-hidden="true"
                            />
                            <span className={styles.sessionText}>
                              <span className={styles.sessionTitle}>{item.title || projectName(item.cwd)}</span>
                              <span className={styles.sessionMeta}>
                                {harnessLabel(item.agent)} · {projectName(item.cwd)}
                              </span>
                            </span>
                          </button>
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
                          const openInfo = liveByNativeKey.get(`${selectedAgentId}:${session.id}`)
                          const isActive = Boolean(
                            (openInfo && openInfo.sessionId === activeSessionId) ||
                            (activeNativeSessionId && session.id === activeNativeSessionId),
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
            openSettings('code')
          }}
        >
          <span className={siderStyles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={siderStyles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
    </>
  )
}
