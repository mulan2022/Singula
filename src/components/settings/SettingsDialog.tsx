import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { hasNativeHistory, lastSnapshot, historyState } from '../../services/chat/historyNative.js'
import { snapshotHistory } from '../../services/chat/historyStorage.js'
import {
  IconCheckOutline16,
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import { useChatMemory } from '../../services/chat/memory.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { saveLocalFile } from '../../services/download.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  getProviderKey,
  isChineseBrowser,
  setLocale,
  setCompactSettings,
  setLocation,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { CosmosCustomizer } from '../session/CosmosCustomizer.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { ChatMemorySettings, type MemoryPage } from './ChatMemorySettings.js'
import { ModelSettings, type ModelPage } from './ModelSettings.js'
import { SettingsList, SettingsRow } from './SettingsList.js'
import { PhoneToolsSettings } from './PhoneToolsSettings.js'
import { PhoneTransfer } from './PhoneTransfer.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/** Settings opens at the list. Chat shortcuts can open a detail directly. */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const folderId = useChatStore((state) => state.activeFolderId)
  return open ? <SettingsContent key={folderId} /> : null
}

const IconModels16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.8 9.6 6.4 14.2 8 9.6 9.6 8 14.2 6.4 9.6 1.8 8 6.4 6.4 8 1.8Z"
      stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
  </svg>
)

const IconMemory16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 2.2 13.8 5.4 8 8.6 2.2 5.4 8 2.2Z" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
    <path d="m2.2 8.2 5.8 3.2 5.8-3.2M2.2 10.9l5.8 3.2 5.8-3.2" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const IconPhone16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x={4.2} y={1.6} width={7.6} height={12.8} rx={1.8} stroke="currentColor" strokeWidth={1.35} />
    <path d="M7 12.1h2" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" />
  </svg>
)

const IconPalette16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M8 1.8a6.2 6.2 0 1 0 0 12.4h1.1a1.7 1.7 0 0 0 1.2-2.9 1.3 1.3 0 0 1 .9-2.2h1.2A1.8 1.8 0 0 0 14.2 7.3 6.2 6.2 0 0 0 8 1.8Z"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
    />
    <circle cx={5.3} cy={6.2} r={0.9} fill="currentColor" />
    <circle cx={8} cy={4.6} r={0.9} fill="currentColor" />
    <circle cx={10.7} cy={6.2} r={0.9} fill="currentColor" />
  </svg>
)

const sections = {
  models: { label: 'modelSettings', icon: <IconModels16 /> },
  memory: { label: 'chatMemory', icon: <IconMemory16 /> },
  phone: { label: 'phoneTools', icon: <IconPhone16 /> },
  general: { label: 'settingDialogAsideGeneralOptionLabel', icon: <IconSettingsOutline16 /> },
  ui: { label: 'uiSettings', icon: <IconPalette16 /> },
  data: { label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
} as const

type Page = { section: SettingsSection; title: TranslationKey; model?: ModelPage; memory?: MemoryPage }
const sectionPage = (section: SettingsSection): Page => ({ section, title: sections[section].label })

type HomeProps = {
  open: (section: SettingsSection) => void
  expanded: boolean
  toggleGuide: () => void
}
const SettingsHome = (props: HomeProps) => {
  const t = useTranslate()
  const selected = useSettings(state => state.selectedModel)
  const configured = useSettings(state => !!getProviderKey(state, selected.provider))
  const enabled = useChatMemory(state => state.enabled)
  const descriptions = {
    models: configured ? selected.model : t('settingsKeyHint'),
    memory: t(enabled ? 'memoryStatusOn' : 'memoryStatusOff'),
    phone: t('settingsPhoneHint'),
    general: t('settingsGeneralHint'),
    ui: t('settingsUiHint'),
    data: t('settingsDataHint'),
  }
  const row = (id: SettingsSection) => {
    const { icon, label } = sections[id]
    return <SettingsRow title={t(label)} icon={icon} subtitle={descriptions[id]} onClick={() => props.open(id)} />
  }
  return (
    <div className={styles.sectionStack}>
      <SettingsList>{row('models')}{row('memory')}{row('phone')}</SettingsList>
      <SettingsList>{row('general')}{row('ui')}{row('data')}</SettingsList>
      <SettingsGuide {...props} />
    </div>
  )
}

const SettingsGuide = ({ open, expanded, toggleGuide }: HomeProps) => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const providerProfiles = useSettings((state) => state.providerProfiles)
  const memoryEnabled = useChatMemory((state) => state.enabled)
  const hasModelKey = Boolean(
    apiKey?.trim() || Object.values(providerProfiles).some((profile) => Boolean(profile?.apiKey?.trim()))
  )
  const allCoreDone = hasModelKey && memoryEnabled
  const steps: {
    key: string
    title: TranslationKey
    desc: TranslationKey
    done: boolean
    target: SettingsSection
  }[] = [
    {
      key: 'model',
      title: 'settingsGuideStepModel',
      desc: 'settingsGuideStepModelDesc',
      done: hasModelKey,
      target: 'models',
    },
    {
      key: 'memory',
      title: 'settingsGuideStepMemory',
      desc: 'settingsGuideStepMemoryDesc',
      done: memoryEnabled,
      target: 'memory',
    },
    {
      key: 'phone',
      title: 'settingsGuideStepPhone',
      desc: 'settingsGuideStepPhoneDesc',
      done: false,
      target: 'phone',
    },
  ]

  return (
    <section className={styles.guideCard} aria-label={t('settingsGuideTitle')}>
      <div className={styles.guideHeader}>
        <div className={styles.guideHeading}>
          <strong>{t('settingsGuideTitle')}</strong>
          <span className={styles.guideSub}>
            {allCoreDone ? t('settingsGuideReady') : t('settingsGuideSubtitle')}
          </span>
        </div>
        <button
          type="button"
          className={styles.guideToggle}
          aria-expanded={expanded}
          onClick={toggleGuide}
        >
          {t(expanded ? 'settingsGuideCollapse' : 'settingsGuideExpand')}
        </button>
      </div>
      {expanded ? (
        <div className={styles.guideSteps}>
          {steps.map((step) => (
            <div key={step.key} className={clsx(styles.guideStep, step.done && styles.guideStepDone)}>
              <div className={styles.guideStepText}>
                <div className={styles.guideStepTitleRow}>
                  <strong>{t(step.title)}</strong>
                  {step.done ? (
                    <span className={styles.guideDonePill}>
                      <IconCheckOutline16 />
                      {t('settingsGuideDone')}
                    </span>
                  ) : null}
                </div>
                <p>{t(step.desc)}</p>
              </div>
              <Button variant={step.done ? 'outlined' : 'primary'} size="s" onClick={() => open(step.target)}>
                {t('settingsGuideAction')}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

const SettingsContent = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [pages, setPages] = useState<Page[]>(() => {
    const initial = useSettingsDialog.getState().section
    if (!initial) { return [] }
    const path = [sectionPage(initial)]
    if (initial === 'models') {
      path.push({ section: 'models', model: 'chat', title: 'settingsChatModel' })
    }
    return path
  })
  const page = pages.at(-1)
  const section = page?.section
  const content = useRef<HTMLDivElement>(null)
  const scroll = useRef<number[]>([])
  const [guideExpanded, setGuideExpanded] = useState(false)
  const push = (target: Page) => {
    scroll.current[pages.length] = content.current?.scrollTop ?? 0
    scroll.current.length = pages.length + 1
    setPages([...pages, target])
  }
  useLayoutEffect(() => {
    if (content.current) { content.current.scrollTop = scroll.current[pages.length] ?? 0 }
  }, [pages])
  // 切换分组不丢失正在输入的 API Key 与导入状态
  const apiKeyEditor = useApiKeyEditor()
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyWarning = useChatStore((state) => state.historyWarning)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  const [moving, setMoving] = useState(false)
  const close = () => { if (!historyDelete.busy) { closeSettings() } }
  const back = () => {
    if (historyDelete.busy) { return }
    if (page) { setPages(pages.slice(0, -1)) } else { close() }
  }
  return (
    <>
      <Modal
        title={<div className={styles.pageHeading}>
          {page && <button type="button" className={styles.pageBack} aria-label={t('settingsBack')} onClick={back}>
            <IconChevronRightOutline14 />
          </button>}
          <span>{t(page?.title ?? 'settings')}</span>
        </div>}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={close}
        onBack={back}
      >
        <div ref={content} data-settings-page={page?.memory ?? page?.model ?? section ?? 'home'} className={styles.content}>
          {!section ? (
            <SettingsHome open={id => push(sectionPage(id))} expanded={guideExpanded}
              toggleGuide={() => setGuideExpanded(value => !value)} />
          ) : section === 'general' ? (
            <div className={styles.sectionStack}>
              <div className={styles.groupCard}>
                <div className={styles.groupLabel}>{t('settingsGroupAppearance')}</div>
                <ThemeSetting />
                <LocaleSetting />
              </div>
              <div className={styles.groupCard}>
                <div className={styles.groupLabel}>{t('settingsGroupAssistant')}</div>
                <TtsVoiceSetting />
                <LocationSetting />
              </div>
              <div className={styles.groupCard}>
                <div className={styles.groupLabel}>{t('settingsGroupContext')}</div>
                <CompactSetting />
              </div>
            </div>
          ) : section === 'ui' ? (
            <CosmosCustomizer />
          ) : section === 'models' ? (
            <ModelSettings page={page?.model} open={(model, title) => push({ section, title, model })} />
          ) : section === 'memory' ? (
            <ChatMemorySettings key={page?.memory ?? 'list'} page={page?.memory}
              open={(memory, title) => push({ section, title, memory })} />
          ) : section === 'phone' ? (
            <PhoneToolsSettings />
          ) : (
            <div className={styles.groupCard}>
              <ApiKeyField editor={apiKeyEditor} />
              {window.AndroidChatTransfer && hasNativeHistory() ? (
                <SettingCell label={t('moveTitle')} status={null} description={t('moveHint')}
                  action={<Button variant="outlined" size="s" disabled={historyBusy || !!historyWarning}
                    onClick={() => setMoving(true)}>{t('moveStart')}</Button>} />
              ) : null}
              {hasNativeHistory() ? <HistoryBackup disabled={historyBusy} /> : null}
              {historyWarning ? (
                <SettingCell label={t('historyProtect')} status={null} action={
                  <Button variant="outlined" size="s" onClick={() => useChatStore.setState({ historyWarning: null })}>
                    {t('historyUnlock')}
                  </Button>
                } />
              ) : null}
              <ImportHistory historyImport={historyImport} disabled={historyBusy || !!historyWarning} mode="replace" />
              <ImportHistory historyImport={historyImport} disabled={historyBusy} mode="append" />
              <ImportKimiVault disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy || !!historyWarning}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </div>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {moving && <PhoneTransfer onClose={() => setMoving(false)} />}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

const CompactSetting = () => {
  const t = useTranslate()
  const settings = useSettings((state) => state.compact)
  const [custom, setCustom] = useState(String(settings.custom))
  const value = Number(custom)
  const valid = Number.isSafeInteger(value) && value > 0
  return (
    <div className={styles.compactCard}>
      <label className={styles.compactToggleRow}>
        <span>{t('compactAuto')}</span>
        <input type="checkbox" className={styles.compactSwitch} checked={settings.enabled}
          onChange={(event) => setCompactSettings({ enabled: event.target.checked })} />
      </label>
      <div className={styles.compactControls}>
        <label className={styles.compactField}>
          <span>{t('compactThreshold')}</span>
          <select value={settings.preset} onChange={(event) => {
            const preset = event.target.value
            if (preset === '200000' || preset === '967000' || preset === 'custom') {
              setCompactSettings({ preset })
            }
          }}>
            <option value="200000">200K</option>
            <option value="967000">967K</option>
            <option value="custom">{t('compactCustom')}</option>
          </select>
        </label>
        {settings.preset === 'custom' ? (
          <label className={styles.compactField}>
            <span>{t('compactCustomTokens')}</span>
            <input type="number" min={1} step={1} value={custom} aria-invalid={!valid}
              onChange={(event) => {
                const raw = event.target.value
                setCustom(raw)
                const next = Number(raw)
                if (Number.isSafeInteger(next) && next > 0) {
                  setCompactSettings({ custom: next })
                }
              }} />
          </label>
        ) : null}
      </div>
      <p className={styles.description}>{t('compactThresholdHelp')}</p>
    </div>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 导入确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const append = historyImport.file?.mode === 'append'
  return (
    <Modal
      title={t(append ? 'historyExternalConfirmTitle' : 'historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant={append ? 'primary' : 'dangerOutlined'} size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>
        {t(append ? 'historyExternalConfirmDescription' : 'historyImportConfirmDescription')}
      </div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const HistoryBackup = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [latest, setLatest] = useState(lastSnapshot)
  const [error, setError] = useState(historyState.stage === 'backupFailed')
  useEffect(() => {
    const refresh = () => {
      setLatest(lastSnapshot())
      setError(historyState.stage === 'backupFailed')
    }
    window.addEventListener('singula-history-state', refresh)
    return () => window.removeEventListener('singula-history-state', refresh)
  }, [])
  return (
    <SettingCell label={t('historyNative')} status={null}
      description={error ? t('historyBackupFailed') : t('historySnapshot', {
        time: latest ? new Date(latest).toLocaleString() : t('historyPending'),
      })}
      action={<Button variant="outlined" size="s" disabled={busy || disabled} onClick={() => {
        setBusy(true)
        window.setTimeout(() => { void snapshotHistory().finally(() => setBusy(false)) }, 50)
      }}>{t(busy ? 'historyBackingUp' : 'historyBackupNow')}</Button>}
    />
  )
}

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 确认后才读取文件并开始导入。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<{ file: File; mode: 'replace' | 'append' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setBusy(true)
    setStatus({ key: 'historyImportChecking' })
    try {
      const count = await importHistory(file.file, (entries) => {
        setStatus(entries === 'saving'
          ? { key: 'historyImportSaving' }
          : { key: file.mode === 'append' ? 'historyExternalProgress' : 'historyImportProgress',
              params: { count: entries } })
      }, file.mode)
      setStatus({ key: count === 0 && file.mode === 'append' ? 'historyExternalNoNew'
        : count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch (error) {
      const key = error instanceof BackupError
        ? error.key
        : error instanceof Error && error.name === 'QuotaExceededError'
          ? 'historyImportStorageFull'
          : 'historyImportFailed'
      setStatus({ key, error: true })
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  const [statusMode, setStatusMode] = useState<'replace' | 'append'>('replace')
  const select = (file: File, mode: 'replace' | 'append') => {
    setStatus(null)
    setStatusMode(mode)
    setFile({ file, mode })
  }
  return { file, busy, status, statusMode, select, cancel: () => setFile(null), confirm }
}

const ImportHistory = ({
  historyImport,
  disabled,
  mode,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
  mode: 'replace' | 'append'
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const append = mode === 'append'

  return (
    <SettingCell
      label={t(append ? 'historyExternalImport' : 'historyImport')}
      description={t(append ? 'historyExternalDescription' : 'historyImportDescription')}
      status={historyImport.statusMode === mode ? historyImport.status : null}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            data-testid={append ? 'history-external-file' : 'history-backup-file'}
            accept={append ? '.zip,.json,application/zip,application/json'
              : '.zip,application/zip,application/x-zip-compressed'}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file, mode)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 导入 Kimi 记忆库 ZIP 并合并到当前文件夹记忆 */
const ImportKimiVault = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const folderId = useChatStore((state) => state.activeFolderId)
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const importFile = async (file: File) => {
    setBusy(true)
    setStatus({ key: 'memoryKimiImportLoading' })
    try {
      const { importKimiVault } = await import('../../services/chat/importKimiVault.js')
      const counts = await importKimiVault(file, folderId)
      setStatus(Object.values(counts).some(Boolean)
        ? { key: 'memoryKimiImportDone', params: counts }
        : { key: 'memoryKimiImportNoNew' })
    } catch (error) {
      setStatus({ key: error instanceof BackupError ? error.key : 'memorySaveFailed', error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('memoryKimiImport')}
      description={t('memoryKimiImportDescription')}
      status={status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled || busy}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            data-testid="kimi-vault-file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file && !busy) {
                void importFile(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      await saveLocalFile(name, blob)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
