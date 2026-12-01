import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { useDreamState } from '../../services/chat/dream.js'
import { BackupError } from '../../services/chat/history/errors.js'
import {
  PINNED_LIMIT, saveChatMemory, SECTION_KEYS, SECTION_LIMIT, useChatMemory, type MemorySection,
} from '../../services/chat/memory.js'
import { buildRecentRecall, loadRecallSessions } from '../../services/chat/recall.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { DiaryCalendar } from './DiaryCalendar.js'
import { DreamSessionPicker } from './DreamSessionPicker.js'
import { closeSettings } from './settingsDialogState.js'
import styles from './ChatMemorySettings.module.css'

const layers = {
  pinned: 'memoryPinned',
  sections: 'memorySections',
  observations: 'memoryObservations',
  entities: 'memoryEntities',
  recall: 'memoryRecall',
  dream: 'memoryDream',
  diary: 'diary',
} as const satisfies Record<string, TranslationKey>
type Layer = keyof typeof layers

const sectionLabels: Record<MemorySection, TranslationKey> = {
  personal: 'memoryPersonal', work: 'memoryWork', thisMonth: 'memoryThisMonth',
  earlierMonths: 'memoryEarlier', taste: 'memoryTaste', tips: 'memoryTips',
}

const MemorySource = ({ source }: { source: string }) => {
  const t = useTranslate()
  const [id] = source.split(':', 1)
  const title = useChatStore((state) => state.sessions.find((session) => session.id === id)?.title)
  if (title === undefined) {
    return null
  }
  return (
    <Button variant="outlined" size="s" onClick={() => {
      selectSession(id)
      closeSettings()
    }}>{title || t('memorySource')}</Button>
  )
}

const EditMemory = ({ value, limit, save }: {
  value: string; limit: number; save: (value: string) => void
}) => {
  const t = useTranslate()
  const [edited, setEdited] = useState<string>()
  const draft = edited ?? value
  const [status, setStatus] = useState('')
  const overLimit = draft.length > limit
  const ratio = Math.min(100, Math.round((draft.length / Math.max(limit, 1)) * 100))

  return (
    <div className={styles.card}>
      <textarea
        className={styles.editorArea}
        rows={7}
        value={draft}
        maxLength={Math.max(limit, value.length)}
        aria-label={t('memoryEdit')}
        onChange={(event) => {
          setEdited(event.target.value)
          if (status) { setStatus('') }
        }}
      />
      <div className={styles.editorFooter}>
        <div className={clsx(styles.charMeta, overLimit && styles.charOver)}>
          <div className={styles.progressTrack} aria-hidden="true">
            <div
              className={clsx(styles.progressFill, overLimit && styles.progressFillOver)}
              style={{ width: `${ratio}%` }}
            />
          </div>
          <span>{t('memoryCharCount', { count: draft.length, limit })}</span>
        </div>
        <div className={styles.editorActions}>
          {status ? <span className={styles.saveStatus} role="status">{status}</span> : null}
          <Button
            variant="primary"
            size="s"
            disabled={value === draft || overLimit}
            onClick={() => {
              try {
                save(draft)
                setEdited(undefined)
                setStatus(t('memorySaved'))
              } catch {
                setStatus(t('memorySaveFailed'))
              }
            }}
          >
            {t('memorySave')}
          </Button>
        </div>
      </div>
    </div>
  )
}

const RecallPreview = () => {
  const t = useTranslate()
  const folderId = useChatStore((state) => state.activeFolderId)
  const [recent, setRecent] = useState<ReturnType<typeof buildRecentRecall>>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    void loadRecallSessions(folderId).then((sessions) => {
      if (active) {
        setRecent(buildRecentRecall(sessions).reverse())
      }
    }).catch(() => {
      if (active) {
        setError(true)
      }
    })
    return () => { active = false }
  }, [folderId])
  return (
    <div className={styles.card}>
      <p className={styles.heroDesc}>{t('memoryRecallDescription')}</p>
      {error ? <p className={styles.alert} role="alert">{t('memoryRecallFailed')}</p> : null}
      {recent?.length === 0 ? <div className={styles.emptyBox}>{t('memoryEmpty')}</div> : null}
      {recent?.length ? (
        <div className={styles.itemList}>
          {recent.map(({ date, title, quotes }, index) => (
            <details key={index} className={styles.entityCard}>
              <summary>
                <span className={styles.dateChip}>{date}</span>
                <span>{title}</span>
              </summary>
              <div className={styles.entityBody}>
                <ul className={styles.recallQuotes}>
                  {quotes.map((quote, quoteIndex) => <li key={quoteIndex}>{quote}</li>)}
                </ul>
              </div>
            </details>
          ))}
        </div>
      ) : null}
    </div>
  )
}

const ImportKimiVault = ({ folderId }: { folderId: string }) => {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<TranslationMessage>()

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
      setStatus({ key: error instanceof BackupError ? error.key : 'memorySaveFailed' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.card}>
      <div className={styles.heroTop}>
        <p className={styles.heroDesc}>{t('memoryKimiImportDescription')}</p>
        <Button size="s" variant="outlined" disabled={busy} onClick={() => input.current?.click()}>
          {t('memoryKimiImport')}
        </Button>
      </div>
      <input ref={input} hidden type="file" data-testid="kimi-vault-file"
        accept=".zip,application/zip,application/x-zip-compressed"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file && !busy) { void importFile(file) }
        }} />
      {status ? <p className={styles.heroDesc} role="status">{t(status.key, status.params)}</p> : null}
    </div>
  )
}

export const ChatMemorySettings = () => {
  const t = useTranslate()
  const memory = useChatMemory()
  const dream = useDreamState()
  const folderId = useChatStore((state) => state.activeFolderId)
  const [layer, setLayer] = useState<Layer>('pinned')
  const [section, setSection] = useState<MemorySection>('personal')
  const [settingsError, setSettingsError] = useState(false)

  const toggle = (key: 'enabled' | 'autoDream', value: boolean) => {
    try {
      saveChatMemory({ [key]: value })
      setSettingsError(false)
    } catch {
      setSettingsError(true)
    }
  }

  const filledSections = SECTION_KEYS.filter((key) => Boolean(memory.sections[key]?.trim())).length
  const layerCounts: Partial<Record<Layer, number>> = {
    observations: memory.observations.length,
    entities: memory.entities.length,
  }

  return (
    <section className={styles.root}>
      {layer !== 'diary' ? <div className={styles.heroCard}>
        <div className={styles.heroTop}>
          <div className={styles.heroTitleGroup}>
            <h3 className={styles.heroTitle}>{t('chatMemoryEnable')}</h3>
            <span className={clsx(styles.statusPill, memory.enabled && styles.statusPillOn)}>
              <span className={styles.statusDot} aria-hidden="true" />
              {t(memory.enabled ? 'memoryStatusOn' : 'memoryStatusOff')}
            </span>
          </div>
          <label className={styles.switchLabel}>
            <input
              type="checkbox"
              className={styles.switchInput}
              checked={memory.enabled}
              aria-label={t('chatMemoryEnable')}
              onChange={(event) => toggle('enabled', event.target.checked)}
            />
          </label>
        </div>
        <p className={styles.heroDesc}>{t('chatMemoryDescription')}</p>
        {settingsError ? <p className={styles.alert} role="alert">{t('memorySaveFailed')}</p> : null}
        <div className={styles.statsRow}>
          <div className={styles.statItem}>
            <span className={styles.statValue}>{memory.pinned.length}</span>
            <span className={styles.statLabel}>{t('memoryStatPinned')}</span>
          </div>
          <div className={styles.statItem}>
            <span className={styles.statValue}>{filledSections}/{SECTION_KEYS.length}</span>
            <span className={styles.statLabel}>{t('memoryStatSections')}</span>
          </div>
          <div className={styles.statItem}>
            <span className={styles.statValue}>{memory.observations.length}</span>
            <span className={styles.statLabel}>{t('memoryStatObservations')}</span>
          </div>
          <div className={styles.statItem}>
            <span className={styles.statValue}>{memory.entities.length}</span>
            <span className={styles.statLabel}>{t('memoryStatEntities')}</span>
          </div>
        </div>
      </div> : null}

      {layer !== 'diary' ? <ImportKimiVault key={folderId} folderId={folderId} /> : null}

      <div className={styles.layerTabs} role="group" aria-label={t('chatMemory')}>
        {(Object.keys(layers) as Layer[]).map((id) => {
          const count = layerCounts[id]
          return (
            <button
              key={id}
              type="button"
              className={clsx(styles.layerTab, layer === id && styles.layerTabActive)}
              aria-pressed={layer === id}
              onClick={() => setLayer(id)}
            >
              <span>{t(layers[id])}</span>
              {count ? <span className={styles.tabBadge}>{count}</span> : null}
            </button>
          )
        })}
      </div>

      {layer === 'pinned' ? (
        <EditMemory key="pinned" value={memory.pinned} limit={PINNED_LIMIT}
          save={(pinned) => saveChatMemory({ pinned })} />
      ) : null}

      {layer === 'sections' ? (
        <>
          <div className={styles.sectionPills} role="group" aria-label={t('memorySections')}>
            {SECTION_KEYS.map((id) => {
              const hasContent = Boolean(memory.sections[id]?.trim())
              return (
                <button
                  key={id}
                  type="button"
                  className={clsx(styles.sectionPill, section === id && styles.sectionPillActive)}
                  aria-pressed={section === id}
                  onClick={() => setSection(id)}
                >
                  {hasContent ? <span className={styles.filledDot} aria-hidden="true" /> : null}
                  <span>{t(sectionLabels[id])}</span>
                </button>
              )
            })}
          </div>
          <EditMemory key={section} value={memory.sections[section]} limit={Math.max(SECTION_LIMIT, memory.sections[section].length)}
            save={(value) => saveChatMemory({ sections: { ...useChatMemory.getState().sections, [section]: value } })} />
        </>
      ) : null}

      {layer === 'observations' ? (
        memory.observations.length ? (
          <div className={styles.itemList}>
            {memory.observations.map((item, index) => (
              <article key={index} className={styles.obsCard}>
                <div className={styles.obsTop}>
                  <p className={styles.obsText}>{item.text}</p>
                  <span
                    className={clsx(
                      styles.confBadge,
                      item.confidence === 'confirmed' && styles.confConfirmed,
                      item.confidence === 'observed' && styles.confObserved,
                    )}
                  >
                    {t(item.confidence === 'confirmed' ? 'memoryConfirmed' :
                      item.confidence === 'observed' ? 'memoryObserved' : 'memoryTentative')}
                  </span>
                </div>
                <div className={styles.sourceRow}>
                  <MemorySource source={item.source} />
                </div>
              </article>
            ))}
          </div>
        ) : <div className={styles.emptyBox}>{t('memoryEmpty')}</div>
      ) : null}

      {layer === 'entities' ? (
        memory.entities.length ? (
          <div className={styles.itemList}>
            {memory.entities.map((entity, index) => (
              <details key={entity.name + index} className={styles.entityCard}>
                <summary>
                  <span>{entity.name}</span>
                  {entity.aliases.map((alias) => (
                    <span key={alias} className={styles.aliasChip}>{alias}</span>
                  ))}
                </summary>
                <div className={styles.entityBody}>
                  <p>{entity.text}</p>
                  <div className={styles.sourceRow}>
                    <MemorySource source={entity.source} />
                  </div>
                </div>
              </details>
            ))}
          </div>
        ) : <div className={styles.emptyBox}>{t('memoryEmpty')}</div>
      ) : null}

      {layer === 'recall' ? <RecallPreview /> : null}

      {layer === 'diary' ? <DiaryCalendar key={folderId} folderId={folderId} /> : null}

      {layer === 'dream' ? (
        <>
          <div className={styles.card}>
            <div className={styles.heroTop}>
              <h4 className={styles.sectionHeading}>{t('memoryNightDream')}</h4>
              <label className={styles.switchLabel}>
                <input
                  type="checkbox"
                  className={styles.switchInput}
                  checked={memory.autoDream}
                  aria-label={t('memoryNightDream')}
                  onChange={(event) => toggle('autoDream', event.target.checked)}
                />
              </label>
            </div>
            <p className={styles.heroDesc}>{t('memoryScheduleDescription')}</p>
          </div>
          <div className={styles.card}>
            <DreamSessionPicker />
            {dream.result ? (
              <p className={styles.saveStatus} role="status">
                {t({
                  saved: 'memoryDreamSaved', empty: 'memoryNoHistory', busy: 'memoryDreamBusy',
                  failed: 'memoryConsolidationFailed',
                  selectionRequired: 'memoryDreamSelectionRequired',
                }[dream.result] as TranslationKey)}
              </p>
            ) : null}
          </div>
          <div className={styles.card}>
            <h4 className={styles.sectionHeading}>{t('memoryDreamLog')}</h4>
            {memory.log.length ? (
              <ul className={styles.dreamLogList}>
                {memory.log.map(({ at, sessions }) => (
                  <li key={at} className={styles.dreamLogItem}>
                    <span>{new Date(at).toLocaleString()}</span>
                    <span>{t('memoryDreamCount', { count: sessions })}</span>
                  </li>
                ))}
              </ul>
            ) : <div className={styles.emptyBox}>{t('memoryEmpty')}</div>}
          </div>
        </>
      ) : null}
    </section>
  )
}
