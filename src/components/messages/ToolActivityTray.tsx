import clsx from 'clsx'
import { memo, useEffect, useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { ToolActivityItem } from '../../services/chat/types.js'
import { IconChevronDownOutline14, IconChevronRightOutline14 } from '../base/icons.js'
import styles from './ToolActivityTray.module.css'

type ToolCategory = 'search' | 'web' | 'memoryRead' | 'memoryWrite' | 'diary' | 'image' | 'file' | 'camera' | 'phone'

type ToolDisplayMeta = {
  category: ToolCategory
  activeKey: TranslationKey
  doneKey: TranslationKey
}

const TOOL_META: Record<string, ToolDisplayMeta> = {
  code_mode: { category: 'phone', activeKey: 'toolActiveCodeMode', doneKey: 'toolDoneCodeMode' },
  tool_search: { category: 'search', activeKey: 'toolActiveDiscovery', doneKey: 'toolDoneDiscovery' },
  linux_run: { category: 'phone', activeKey: 'toolActiveSandbox', doneKey: 'toolDoneSandbox' },
  web_search: { category: 'search', activeKey: 'toolActiveWebSearch', doneKey: 'toolDoneWebSearch' },
  web_fetch: { category: 'web', activeKey: 'toolActiveWebFetch', doneKey: 'toolDoneWebFetch' },
  mem_search: { category: 'memoryRead', activeKey: 'toolActiveMemSearch', doneKey: 'toolDoneMemSearch' },
  mem_fetch: { category: 'memoryRead', activeKey: 'toolActiveMemFetch', doneKey: 'toolDoneMemFetch' },
  mem_entity: { category: 'memoryRead', activeKey: 'toolActiveMemEntity', doneKey: 'toolDoneMemEntity' },
  mem_entity_upsert: { category: 'memoryWrite', activeKey: 'toolActiveMemEntityUpsert', doneKey: 'toolDoneMemEntityUpsert' },
  mem_section: { category: 'memoryWrite', activeKey: 'toolActiveMemSection', doneKey: 'toolDoneMemSection' },
  mem_remember: { category: 'memoryWrite', activeKey: 'toolActiveMemRemember', doneKey: 'toolDoneMemRemember' },
  mem_forget: { category: 'memoryWrite', activeKey: 'toolActiveMemForget', doneKey: 'toolDoneMemForget' },
  mem_observe: { category: 'memoryWrite', activeKey: 'toolActiveMemObserve', doneKey: 'toolDoneMemObserve' },
  mem_dream: { category: 'memoryWrite', activeKey: 'toolActiveMemDream', doneKey: 'toolDoneMemDream' },
  diary_search: { category: 'diary', activeKey: 'toolActiveDiarySearch', doneKey: 'toolDoneDiarySearch' },
  generate_image: { category: 'image', activeKey: 'toolActiveGenerateImage', doneKey: 'toolDoneGenerateImage' },
  create_chart: { category: 'image', activeKey: 'toolActiveCreateChart', doneKey: 'toolDoneCreateChart' },
  create_spreadsheet: { category: 'file', activeKey: 'toolActiveCreateSpreadsheet', doneKey: 'toolDoneCreateSpreadsheet' },
  create_document: { category: 'file', activeKey: 'toolActiveCreateDocument', doneKey: 'toolDoneCreateDocument' },
  pdf_read_page: { category: 'file', activeKey: 'toolActivePdfReadPage', doneKey: 'toolDonePdfReadPage' },
  chat_files_list: { category: 'file', activeKey: 'toolActiveChatFilesList', doneKey: 'toolDoneChatFilesList' },
  chat_file_read: { category: 'image', activeKey: 'toolActiveChatFileRead', doneKey: 'toolDoneChatFileRead' },
  phone_camera_photo: { category: 'camera', activeKey: 'toolActivePhoneCamera', doneKey: 'toolDonePhoneCamera' },
  phone_capture: { category: 'phone', activeKey: 'toolActivePhoneCapture', doneKey: 'toolDonePhoneCapture' },
  screen_get_images: { category: 'phone', activeKey: 'toolActiveScreenImages', doneKey: 'toolDoneScreenImages' },
  phone_screen_observe: { category: 'phone', activeKey: 'toolActiveScreenObserve', doneKey: 'toolDoneScreenObserve' },
  phone_heartbeat: { category: 'phone', activeKey: 'toolActiveHeartbeat', doneKey: 'toolDoneHeartbeat' },
  phone_open_url: { category: 'web', activeKey: 'toolActivePhoneIntent', doneKey: 'toolDonePhoneIntent' },
  phone_map: { category: 'phone', activeKey: 'toolActivePhoneMap', doneKey: 'toolDonePhoneMap' },
  phone_dial: { category: 'phone', activeKey: 'toolActivePhoneIntent', doneKey: 'toolDonePhoneIntent' },
  phone_sms: { category: 'phone', activeKey: 'toolActivePhoneIntent', doneKey: 'toolDonePhoneIntent' },
  phone_email: { category: 'phone', activeKey: 'toolActivePhoneIntent', doneKey: 'toolDonePhoneIntent' },
  phone_alarm: { category: 'phone', activeKey: 'toolActivePhoneAlarm', doneKey: 'toolDonePhoneAlarm' },
  phone_calendar: { category: 'phone', activeKey: 'toolActivePhoneCalendar', doneKey: 'toolDonePhoneCalendar' },
  phone_share: { category: 'phone', activeKey: 'toolActivePhoneIntent', doneKey: 'toolDonePhoneIntent' },
}

const DEFAULT_META: ToolDisplayMeta = {
  category: 'phone',
  activeKey: 'toolActiveGeneric',
  doneKey: 'toolDoneGeneric',
}

const CategoryIcon = ({ category }: { category: ToolCategory }): ReactNode => {
  switch (category) {
    case 'search':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx={7.2} cy={7.2} r={4.6} stroke="currentColor" strokeWidth={1.45} />
          <path d="m10.8 10.8 3 3" stroke="currentColor" strokeWidth={1.45} strokeLinecap="round" />
        </svg>
      )
    case 'web':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx={8} cy={8} r={5.6} stroke="currentColor" strokeWidth={1.35} />
          <ellipse cx={8} cy={8} rx={2.5} ry={5.6} stroke="currentColor" strokeWidth={1.25} />
          <path d="M2.6 8h10.8" stroke="currentColor" strokeWidth={1.25} />
        </svg>
      )
    case 'memoryRead':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.3 13.6 5.4 8 8.5 2.4 5.4 8 2.3Z" stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
          <path d="m2.4 8.2 5.6 3.1 5.6-3.1M2.4 10.9 8 14l5.6-3.1" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'memoryWrite':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M10.8 2.7a1.5 1.5 0 0 1 2.1 2.1l-7.2 7.2-2.9.8.8-2.9 7.2-7.2Z" stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
        </svg>
      )
    case 'diary':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x={3} y={2.2} width={10} height={11.6} rx={1.6} stroke="currentColor" strokeWidth={1.35} />
          <path d="M5.6 5.6h4.8M5.6 8.3h4.8M5.6 11h3" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" />
        </svg>
      )
    case 'image':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x={2.2} y={2.8} width={11.6} height={10.4} rx={1.7} stroke="currentColor" strokeWidth={1.35} />
          <circle cx={5.7} cy={6.2} r={1.1} fill="currentColor" />
          <path d="m3.5 11.4 3-3 2.1 2 1.9-1.8 2 2.8" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
        </svg>
      )
    case 'file':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 2.2h5.2L12.8 5.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
          <path d="M9 2.4V6h3.6" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
        </svg>
      )
    case 'camera':
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.2 5.4a1.4 1.4 0 0 1 1.4-1.4h1.6l.9-1.3h3.8l.9 1.3h1.6a1.4 1.4 0 0 1 1.4 1.4v6.4a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V5.4Z" stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
          <circle cx={8} cy={8.6} r={2.2} stroke="currentColor" strokeWidth={1.35} />
        </svg>
      )
    case 'phone':
    default:
      return (
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x={4.3} y={1.8} width={7.4} height={12.4} rx={1.7} stroke="currentColor" strokeWidth={1.35} />
          <path d="M7 11.8h2" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" />
        </svg>
      )
  }
}

export const ToolActivityTray = memo(function ToolActivityTray({
  items,
  streaming,
}: {
  items: ToolActivityItem[]
  streaming: boolean
}) {
  const t = useTranslate()
  const activeItem = streaming
    ? [...items].reverse().find((item) => item.status === 'running')
    : undefined
  const isRunning = Boolean(activeItem)
  const [expanded, setExpanded] = useState(false)

  // Auto-collapse once all tool calls settle so completed replies stay compact.
  useEffect(() => {
    if (!isRunning) {
      setExpanded(false)
    }
  }, [isRunning])

  if (items.length === 0) {
    return null
  }

  const headItem = activeItem ?? items[items.length - 1]
  const headMeta = TOOL_META[headItem.name] ?? DEFAULT_META

  let summaryText: string
  if (activeItem) {
    const label = t(headMeta.activeKey)
    summaryText = activeItem.detail ? `${label} · ${activeItem.detail}` : label
  } else if (items.length === 1) {
    const label = t(headItem.status === 'failed' && headItem.name === 'generate_image' ? 'toolFailedGenerateImage'
      : headItem.status === 'failed' && headItem.name === 'linux_run' ? 'toolFailedSandbox' : headMeta.doneKey)
    summaryText = headItem.detail ? `${label} · ${headItem.detail}` : label
  } else {
    summaryText = t('toolActivitySummary', { count: items.length })
  }

  return (
    <div className={styles.tray} data-testid="chat-tool-activity">
      <button
        type="button"
        className={clsx(styles.trigger, isRunning && styles.triggerRunning)}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={clsx(styles.icon, isRunning && styles.iconRunning)}>
          <CategoryIcon category={headMeta.category} />
        </span>
        <span className={clsx(styles.summary, isRunning && styles.shimmer)}>
          {summaryText}
        </span>
        <span className={styles.chevron} aria-hidden="true">
          {expanded ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
        </span>
      </button>
      {expanded ? (
        <div className={styles.list}>
          {items.map((item) => {
            const meta = TOOL_META[item.name] ?? DEFAULT_META
            const running = streaming && item.status === 'running'
            const failed = item.status === 'failed'
            const label = t(failed && item.name === 'generate_image' ? 'toolFailedGenerateImage'
              : failed && item.name === 'linux_run' ? 'toolFailedSandbox' : running ? meta.activeKey : meta.doneKey)
            return (
              <div key={item.id} className={clsx(styles.row, failed && styles.rowFailed)}>
                <span className={clsx(styles.rowIcon, running && styles.iconRunning)}>
                  <CategoryIcon category={meta.category} />
                </span>
                <span className={clsx(styles.rowLabel, running && styles.shimmer)}>{label}</span>
                {item.detail ? <span className={styles.rowDetail}>{item.detail}</span> : null}
                <span className={styles.rowState} aria-hidden="true">
                  {running ? '…' : failed ? '✕' : '✓'}
                </span>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
})
