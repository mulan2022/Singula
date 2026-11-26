import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconCheckOutline16, IconDataOutline16, IconPanelLeftOutline16, IconSearchOutline16,
  IconSettingsOutline16, NewChatIcon, IconStar16,
} from '../base/icons.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { searchConversations, type ConversationMatch } from '../../services/chat/searchConversations.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import {
  moveSessionToFolder, newChat, removeSession, selectSession, useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { BrandMark } from '../base/BrandMark.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openFavorites, useFavorites } from '../../services/chat/favorites.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import { FolderSwitcher } from './FolderSwitcher.js'
import { AppSectionToggle } from '../code/AppSectionToggle.js'
import { setAppSection } from '../../services/code/appSection.js'
import styles from './Sider.module.css'

const MOVE_MEMORY_WARNED_KEY = 'chat-demo:move-folder-memory-warned'

const hasSeenMoveMemoryWarning = () => {
  try {
    return localStorage.getItem(MOVE_MEMORY_WARNED_KEY) === '1'
  } catch {
    return false
  }
}

const markMoveMemoryWarningSeen = () => {
  try {
    localStorage.setItem(MOVE_MEMORY_WARNED_KEY, '1')
  } catch {
    // 隐私模式或存储不可用时忽略。
  }
}

/** 展开的侧边栏：名称与收起按钮、开启新对话、按时间分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const favoriteCount = useFavorites(state => state.items.length)
  const sessions = useChatStore((state) => state.sessions)
  const folders = useChatStore((state) => state.folders)
  const activeFolderId = useChatStore((state) => state.activeFolderId)
  const activeId = useChatStore((state) => state.activeId)
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const [now, setNow] = useState(Date.now)
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const otherFolders = useMemo(
    () => folders.filter((folder) => folder.id !== activeFolderId),
    [folders, activeFolderId]
  )
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [moving, setMoving] = useState<SessionSummary | null>(null)
  const [targetFolderId, setTargetFolderId] = useState('')
  const [movePending, setMovePending] = useState(false)
  const [showMoveMemoryWarning, setShowMoveMemoryWarning] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim()
  const [matches, setMatches] = useState<ConversationMatch[] | 'error' | null>(null)

  useEffect(() => {
    if (!query || replacingHistory) {
      return
    }
    const controller = new AbortController()
    setMatches(null)
    const timer = window.setTimeout(() => {
      void searchConversations(sessions, query, controller.signal).then((results) => {
        if (!controller.signal.aborted) {
          setMatches(results)
        }
      }).catch(() => {
        if (!controller.signal.aborted) {
          setMatches('error')
        }
      })
    }, 220)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, replacingHistory, sessions])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.brandArea} data-testid="sider-brand">
        <div className={styles.top}>
          <div className={styles.brand}>
            <BrandMark className={styles.brandMark} />
            <div className={styles.appName}>{t('appName')}</div>
          </div>
          <IconButton
            size="m"
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
          />
        </div>
        <AppSectionToggle
          idPrefix={mobile ? 'mobile-sider-' : ''}
          className={styles.sectionToggle}
          onChange={mobile ? closeMobileSider : undefined}
        />
      </div>
      <FolderSwitcher />
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          setAppSection('chat')
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <div className={styles.chatSearch}>
        <span aria-hidden="true"><IconSearchOutline16 /></span>
        <input
          type="search"
          aria-label={t('localChatSearch')}
          placeholder={t('localChatSearch')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              setSearch('')
            }
          }}
        />
      </div>
      <div className={styles.listWrap}>
        <div className={styles.list}>
          {query ? (
            replacingHistory || matches === null || matches === 'error' || !matches.length ? (
              <div className={styles.searchStatus} role="status">
                {t(replacingHistory || matches === null
                  ? 'localChatSearching'
                  : matches === 'error'
                    ? 'localChatSearchError'
                    : 'localChatSearchEmpty')}
              </div>
            ) : matches.map(({ session, snippet }) => (
              <button
                type="button"
                key={session.id}
                className={styles.searchMatch}
                onClick={() => {
                  selectSession(session.id, snippet?.messageId)
                  closeMobileSider()
                }}
              >
                <span className={styles.searchTitle}>{session.title || t('untitledChat')}</span>
                {snippet ? (
                  <span className={styles.searchSnippet}>
                    {snippet.before}<mark>{snippet.hit}</mark>{snippet.after}
                  </span>
                ) : null}
              </button>
            ))
          ) : groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  active={session.id === activeId}
                  onMoveFolder={
                    otherFolders.length > 0
                      ? () => {
                          setMoving(session)
                          setTargetFolderId(otherFolders[0]?.id ?? '')
                          setShowMoveMemoryWarning(!hasSeenMoveMemoryWarning())
                        }
                      : undefined
                  }
                  onDelete={() => setDeleting(session)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className={styles.bottom}>
        <button type="button" className={styles.settings} onClick={() => {
          closeMobileSider()
          openFavorites()
        }}>
          <span className={styles.settingsIcon}><IconStar16 /></span>
          <span className={styles.settingsLabel}>{t('favorites')}{favoriteCount ? ' · ' + favoriteCount : ''}</span>
        </button>
        <button type="button" className={styles.settings} onClick={() => {
          closeMobileSider()
          openSettings('memory')
        }}>
          <span className={styles.settingsIcon}><IconDataOutline16 /></span>
          <span className={styles.settingsLabel}>{t('chatMemory')}</span>
        </button>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
      {moving ? (
        <Modal
          title={t('moveSessionModalTitle')}
          onClose={() => {
            if (!movePending) {
              setMoving(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={movePending} onClick={() => setMoving(null)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={movePending || !targetFolderId}
                onClick={async () => {
                  const target = otherFolders.find((folder) => folder.id === targetFolderId)
                  if (!target) {
                    return
                  }
                  setMovePending(true)
                  try {
                    if (await moveSessionToFolder(moving.id, target.id)) {
                      if (showMoveMemoryWarning) {
                        markMoveMemoryWarningSeen()
                      }
                      setMoving(null)
                      showToast({
                        key: 'sessionMovedToFolder',
                        params: { folder: target.name },
                      })
                    } else {
                      showToast({ key: 'sessionMoveFailed', type: 'error' })
                    }
                  } finally {
                    setMovePending(false)
                  }
                }}
              >
                {t('moveSessionConfirm')}
              </Button>
            </>
          }
        >
          {showMoveMemoryWarning ? (
            <div className={styles.moveWarning} role="note" data-testid="move-folder-memory-warning">
              <strong className={styles.moveWarningTitle}>{t('moveSessionMemoryWarningTitle')}</strong>
              <p>{t('moveSessionMemoryWarningBody')}</p>
            </div>
          ) : null}
          <div className={styles.moveFolderList} role="radiogroup" aria-label={t('moveSessionSelectFolder')}>
            {otherFolders.map((folder) => {
              const selected = folder.id === targetFolderId
              return (
                <button
                  key={folder.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={movePending}
                  className={clsx(styles.moveFolderOption, selected && styles.moveFolderOptionActive)}
                  onClick={() => setTargetFolderId(folder.id)}
                >
                  <span className={styles.moveFolderName}>{folder.name}</span>
                  {selected ? (
                    <span className={styles.moveFolderCheck} aria-hidden="true">
                      <IconCheckOutline16 />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
