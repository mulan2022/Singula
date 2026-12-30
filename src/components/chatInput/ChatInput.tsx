import clsx from 'clsx'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconFolderOutline16,
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconPhotoOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import { getProviderKey, setProviderProfile, setSearch, setThinking, useSettings } from '../../services/settings.js'
import {
  chatReasoning, reasoningOptions, supportsLocalAttachments, supportsProviderTools, supportsThinkingToggle,
  usesDeepSeekWebTools, type ModelSelection, type ProviderProfile, type ReasoningSettings,
} from '../../services/api/providers.js'
import { useIsMobile } from '../../app/viewport.js'
import { isChatInputBusy, sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { IconButton } from '../base/IconButton.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, acceptsChatAttachment, localAttachmentAccept, useUploads } from '../../services/attachments.js'
import { ChatFilesDialog } from './ChatFilesDialog.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { useFloatingVoice } from './useFloatingVoice.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

const ReasoningMenu = ({ model, profile }: { model: ModelSelection; profile: ProviderProfile }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(
    open, { side: 'top', align: 'center', offset: 8, maxHeight: 360, minSpace: 300 }
  )
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false), { captureEscape: true })
  const { effort, showSummary } = chatReasoning(model, profile.base, profile.reasoning) ?? {}
  const available = reasoningOptions(model)
  const options = ([
    [undefined, t('modelReasoningDefault')],
    ['enabled', t('modelReasoningEnabled')],
    ['disabled', t('modelReasoningDisabled')],
    ['low', t('modelReasoningLow')],
    ['medium', t('modelReasoningMedium')],
    ['high', t('modelReasoningHigh')],
    ['xhigh', t('modelReasoningXHigh')],
    ['max', t('modelReasoningMax')],
  ] as const).filter(([value]) => !value || available?.includes(value))
  const label = effort ? options.find(([value]) => value === effort)?.[1] : t('gatewayEffortAuto')
  const save = (reasoning: ReasoningSettings) => {
    setProviderProfile(model.provider, { ...profile, reasoning })
  }
  return (
    <>
      <button type="button" ref={anchorRef} aria-label={t('modelReasoningEffort')}
        aria-expanded={open} aria-haspopup="dialog" title={t('modelReasoningEffort')}
        className={clsx(styles.toggle, styles.effort, (effort || showSummary) && styles.selected)}
        onClick={() => setOpen(!open)}>
        <IconThinkOutline14 />
        <span>{label}</span>
        <IconChevronDownOutline14 />
      </button>
      {open && createPortal(
        <div ref={floatingRef} className={styles.reasoningMenu} style={position ?? undefined}
          role="dialog" aria-label={t('modelReasoningEffort')}>
          <strong>{t('modelReasoningEffort')}</strong>
          {options.map(([value, name]) => (
            <button key={value ?? 'default'} type="button" aria-pressed={effort === value}
              onClick={() => {
                save({ ...profile.reasoning, effort: value })
                setOpen(false)
              }}>
              {name}
              {effort === value && <IconCheckOutline16 />}
            </button>
          ))}
          <button type="button" role="switch" aria-checked={!!showSummary}
            onClick={() => save({ effort, showSummary: !showSummary })}>
            {t(model.provider === 'custom' ? 'modelReasoningSummary' : 'modelReasoningVisible')}
            <span className={styles.summarySwitch} />
          </button>
        </div>, document.body
      )}
    </>
  )
}

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 语音输入 + 发送 / 停止 */
export const ChatInput = memo(function ChatInput({ sessionId, compact = false }: { sessionId: string | null; compact?: boolean }) {
  const folderId = useChatStore((state) => state.activeFolderId)
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务按文件夹保留。
  return <Input key={`${folderId}:${sessionId ?? 'new'}`} folderId={folderId} sessionId={sessionId} compact={compact} />
})

const Input = ({ folderId, sessionId, compact }: { folderId: string; sessionId: string | null; compact: boolean }) => {
  const t = useTranslate()
  const draft = useDrafts(() => getDraft(sessionId, folderId))
  const { text, attachments } = draft
  const [filesOpen, setFilesOpen] = useState(false)
  const setText = (value: string) => setDraftText(sessionId, value)
  const streaming = useChatStore(
    (state) => sessionId !== null && isChatInputBusy(state, sessionId)
  )
  const thinking = useSettings((state) => state.thinking)
  const model = useSettings((state) => state.selectedModel)
  const profile = useSettings((state) => state.providerProfiles[model.provider])
  const reasoning = reasoningOptions(model) && profile
  const deepseekTools = usesDeepSeekWebTools(model)
  const attachmentsAvailable = deepseekTools || supportsLocalAttachments(model)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks, deepseekTools) !== null)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t, model, compact, reasoning])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory) {
      return false
    }
    const settings = useSettings.getState()
    const selection = settings.selectedModel
    const cloudFiles = usesDeepSeekWebTools(selection)
    if (!cloudFiles && !supportsLocalAttachments(selection)) {
      showToast({ key: 'modelAttachmentsUnavailable', type: 'error' })
      return false
    }
    if (files.some(({ name }) => !acceptsChatAttachment(selection, name))) {
      showToast({ key: 'localAttachmentUnsupported', type: 'error' })
      return false
    }
    if (!ensureApiKey()) {
      return false
    }
    const error = addDraftFiles(sessionId, files, cloudFiles ? getProviderKey(settings, 'deepseek') : undefined)
    if (error) {
      showToast(error)
      return false
    }
    return true
  }
  const onFilesPicked = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    acceptFiles(files)
  }
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory &&
          usesDeepSeekWebTools(useSettings.getState().selectedModel) && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      if (!compact) { textarea?.focus({ preventScroll: true }) }
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  useEffect(() => { if (compact) { cancelVoice() } }, [compact, cancelVoice])
  useFloatingVoice(compact, (transcript) => {
    const state = useChatStore.getState()
    if (state.activeFolderId !== folderId || state.activeId !== sessionId) { return }
    const settings = useSettings.getState()
    const busy = sessionId !== null && isChatInputBusy(state, sessionId)
    if (!busy && getProviderKey(settings, settings.selectedModel.provider) && sendMessage(sessionId, transcript)) {
      stopReadAloud()
      return
    }
    const previous = getDraft(sessionId, folderId).text
    setText(previous ? `${previous}\n${transcript}` : transcript)
    showToast({ key: 'voiceInputSavedToDraft' })
  })

  // 浏览器录音时用频谱替代移动端输入框内容。
  const showSpectrum = voice.status === 'recording' && isMobile && !voice.native

  // DeepSeek 草稿提前上传，其他线路在发送时读取本地文件。
  const canSend = !importingHistory && !streaming && voice.status === 'idle' && draftReady

  const ensureSearchKey = () => {
    const settings = useSettings.getState()
    if (usesDeepSeekWebTools(settings.selectedModel) || getProviderKey(settings, 'deepseek')) {
      return true
    }
    showToast({ key: 'webSearchMissingKey', type: 'error' })
    openSettings('data')
    return false
  }

  const send = () => {
    const selection = useSettings.getState().selectedModel
    if (getDraft(sessionId).attachments.some(({ file }) => !acceptsChatAttachment(selection, file.name))) {
      showToast({
        key: supportsLocalAttachments(selection) ? 'localAttachmentUnsupported' : 'modelAttachmentsUnavailable',
        type: 'error',
      })
      return
    }
    if (
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks, usesDeepSeekWebTools(selection))
    ) {
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile || compact) {
      textareaRef.current?.blur()
      if (compact) {window.AndroidFloatingChat?.focusInput(false)}
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session, compact && styles.compact)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} useCloudFiles={deepseekTools} onRetry={retryFile} onRemove={removeFile} />
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea, showSpectrum && styles.textareaHidden)}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile && !compact}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={() => { if (compact) {window.AndroidFloatingChat?.focusInput(true)} }}
          onBlur={() => { if (compact) {window.AndroidFloatingChat?.focusInput(false)} }}
          onClick={() => { if (compact) {window.AndroidFloatingChat?.focusInput(true)} }}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        {showSpectrum ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 深度思考 / 智能搜索开关，tooltip 在按钮上方 */}
        {compact ? null : <div ref={togglesRef} className={clsx(styles.toggles, reasoning && styles.gateway)}>
          <button
            type="button"
            className={clsx(styles.toggle, styles.model)}
            aria-label={t('modelSwitch')}
            title={model.model}
            onClick={() => openSettings('models')}
          >
            {model.model}
          </button>
          {reasoning && <ReasoningMenu key={model.provider} model={model} profile={reasoning} />}
          {supportsThinkingToggle(model.provider) ? <Tooltip content={t('deactivatedThinkTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, thinking && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={thinking}
              onClick={() => setThinking(!thinking)}
            >
              <IconThinkOutline14 />
              <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
            </button>
          </Tooltip> : null}
          {supportsProviderTools(model) ? <Tooltip content={t(deepseekTools ? 'deactivatedSearchTooltip' : 'webSearchTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, search && styles.selected)}
              aria-label={t('search')}
              aria-pressed={search}
              onClick={() => {
                if (search || ensureSearchKey()) {
                  setSearch(!search)
                }
              }}
            >
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          </Tooltip> : null}
        </div>}
        <div className={styles.right}>
          {!compact ? <VoiceButton
            status={voice.status}
            disabled={!voice.available}
            seconds={voice.seconds}
            onClick={() => {
              if (voice.status === 'idle') {
                if (useChatStore.getState().importingHistory) { return }
                if (!voice.native && !getProviderKey(useSettings.getState(), 'deepseek')) {
                  showToast({ key: 'voiceInputMissingKey', type: 'error' })
                  openSettings('data')
                  return
                }
              }
              void voice.toggle()
            }}
          /> : null}
          {attachmentsAvailable && !compact ? <IconButton
            size="m"
            tone="primary"
            icon={<IconPhotoOutline16 />}
            tooltip={t('pickPhotos')}
            disabled={importingHistory}
            onClick={() => ensureApiKey() && photoInputRef.current?.click()}
          /> : null}
          {attachmentsAvailable && !compact ? <IconButton
            size="m"
            tone="primary"
            icon={<IconPaperclipOutline16 />}
            tooltip={t('uploadFile')}
            disabled={importingHistory}
            onClick={() => ensureApiKey() && fileInputRef.current?.click()}
          /> : null}
          {!compact ? <IconButton
            size="m"
            tone="primary"
            icon={<IconFolderOutline16 />}
            aria-label={t('chatFiles')}
            tooltip={t('chatFiles')}
            disabled={importingHistory}
            onClick={() => setFilesOpen(true)}
          /> : null}
          {filesOpen && !importingHistory && !compact ? (
            <ChatFilesDialog folderId={folderId} sessionId={sessionId} onClose={() => setFilesOpen(false)} onAttach={(file) => {
              const current = useChatStore.getState()
              return current.activeFolderId === folderId && current.activeId === sessionId && acceptFiles([file])
            }} />
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={deepseekTools ? ACCEPT : localAttachmentAccept(model)}
            onChange={(event) => onFilesPicked(event.currentTarget)}
          />
          <input
            ref={photoInputRef}
            type="file"
            multiple
            hidden
            accept="image/*"
            onChange={(event) => onFilesPicked(event.currentTarget)}
          />
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}
