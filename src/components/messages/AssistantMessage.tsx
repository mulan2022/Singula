import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useState } from 'react'
import { IconEditOutline16, IconRefreshOutline16, IconWarningOutline16, IconStar16 } from '../base/icons.js'
import { favoriteId } from '../../services/chat/favoriteTypes.js'
import { toggleFavorite, useFavorites } from '../../services/chat/favorites.js'
import { showToast } from '../base/toastState.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply, getEditableReplyText } from '../../services/chat/reply.js'
import { continueReply, editAssistantReply, regenerateReply, useChatStore, useReplyStages } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { MessageFile } from './MessageFile.js'
import { ReplyArea } from './ReplyArea.js'
import { ToolActivityTray } from './ToolActivityTray.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

const SlowReply = ({ message }: { message: AssistantMessageType }) => {
  const t = useTranslate()
  const stage = useReplyStages(state => state[message.id])
  const [delayed, setDelayed] = useState<AssistantMessageType>()
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(message), message.blocks.length ? 15_000 : 3_000)
    return () => window.clearTimeout(timer)
  }, [message])
  if (stage !== 'replyReconnecting' && (delayed !== message || message.toolActivities?.some(tool => tool.status === 'running'))) {
    return null
  }
  return <div className={styles.slowReply} role="status">
    {t(stage === 'replyWaiting' && message.blocks.length ? 'replyPaused' : stage ?? 'replyWaiting')}
  </div>
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  hasQuestion,
  streaming,
  busy,
  compact = false,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  hasQuestion: boolean
  streaming: boolean
  busy: boolean
  compact?: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const folderId = useChatStore((state) => state.activeFolderId)
  const favoriteKey = favoriteId(folderId, sessionId, message.id)
  const saved = useFavorites(state => state.items.some(item => item.id === favoriteKey))
  const favoritePending = useFavorites(state => !!state.pending[favoriteKey])
  const favoritesReady = useFavorites(state => state.status === 'ready')
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  const refused = message.stopReason === 'refusal'
  // 即使上游中途截断（refusal），也始终保留并展示已下发的思考、工具调用、正文和附件。
  const answer = view.answer
  const documents = message.files?.filter(file => !file.isImage)
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const canFavorite = Boolean(answer?.text) || (Boolean(responseText) && !refused)
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking && !message.toolActivities?.length
  const summaryEntry = `${message.id}-summary`
  const [draft, setDraft] = useState<string | null>(null)
  const editableText = hasQuestion && !compact ? getEditableReplyText(message) : null
  const closeEditor = () => setDraft(null)
  return (
    <div className={styles.message} data-chat-message-id={message.id}>
      {message.manualEdit && !compact ? <div className={styles.manualEdit}>{t('replyManuallyEdited')}</div> : null}
      {compact ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {!compact && message.toolActivities?.length ? (
        <ToolActivityTray items={message.toolActivities} streaming={streaming} />
      ) : null}
      {view.parts.map((part, index) => 'file' in part ? (
        <div key={part.key} className={styles.artifacts}>
          <MessageFile file={part.file} folderId={folderId} onRetry={null} generated />
        </div>
      ) : (
        <Markdown
          key={part.key}
          className="ds-assistant-message-main-content"
          content={part.markdown}
          loading={streaming && index === view.parts.length - 1}
          cacheKey={message.id + '-' + part.key}
          disableLink={false}
          sources={view.sources}
        />
      ))}
      {documents?.length ? (
        <div className={styles.artifacts}>
          {documents.map((file) => (
            <MessageFile key={file.id} file={file} folderId={folderId} onRetry={null} generated />
          ))}
        </div>
      ) : null}
      {waiting || (compact && streaming && !answer) ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {streaming ? <SlowReply message={message} /> : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings(message.provider ? 'models' : 'data')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!compact && !streaming && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming || compact ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, (isLast || saved) && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {editableText !== null ? (
              <IconButton
                icon={<IconEditOutline16 />}
                tooltip={t('editReply')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => setDraft(editableText)}
              />
            ) : null}
            {canFavorite ? <IconButton
              icon={<IconStar16 filled={saved} />}
              tooltip={t(saved ? 'favoriteRemove' : 'favoriteAdd')}
              tooltipPlacement="bottom"
              aria-pressed={saved}
              className={saved ? styles.favorite : undefined}
              disabled={busy || favoritePending || !favoritesReady}
              onClick={async () => {
                if (!(await toggleFavorite(sessionId, message.id, responseText))) {
                  showToast({ key: 'favoriteSaveFailed', type: 'error' })
                }
              }}
            /> : null}
            {responseText ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
      {draft !== null ? (
        <Modal
          title={t('editReply')}
          onClose={closeEditor}
          className={styles.editDialog}
          footer={
            <>
              <Button size="s" variant="outlined" onClick={closeEditor}>{t('cancel')}</Button>
              <Button
                size="s"
                disabled={busy || !draft.trim() || draft === editableText}
                onClick={() => {
                  if (editAssistantReply(sessionId, message.id, draft)) {
                    stopReadAloud()
                    closeEditor()
                  }
                }}
              >
                {t('saveReplyVersion')}
              </Button>
            </>
          }
        >
          <p className={styles.editHint}>{t(isLast ? 'editReplyContext' : 'editReplyBranch')}</p>
          <textarea
            className={styles.editTextarea}
            aria-label={t('editReply')}
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Modal>
      ) : null}
    </div>
  )
})
