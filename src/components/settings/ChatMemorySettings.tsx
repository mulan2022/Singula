import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useDreamState } from '../../services/chat/dream.js'
import {
  mentionedEntities, type MemoryEntity, isObservationActive, observationWeight, saveChatMemory,
  SECTION_KEYS, SECTION_LIMIT, useChatMemory, type MemorySection,
} from '../../services/chat/memory.js'
import { buildRecentRecall, loadRecallSessions } from '../../services/chat/recall.js'
import { loadFile } from '../../services/chat/db.js'
import { removeLibrary, scheduleIndex, semanticSearch, useSemanticStatus, type SemanticHit } from '../../services/chat/semanticRecall.js'
import { embeddingPeer } from '../../services/code/gatewayClient.js'
import { useModelGateway } from '../../services/api/modelGateway.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { DiaryCalendar } from './DiaryCalendar.js'
import { DreamSessionPicker } from './DreamSessionPicker.js'
import { closeSettings } from './settingsDialogState.js'
import { SettingsList, SettingsRow } from './SettingsList.js'
import styles from './ChatMemorySettings.module.css'
const layers = {
  pinned: 'memoryPinned',
  sections: 'memorySections',
  observations: 'memoryObservations',
  entities: 'memoryEntities',
  recall: 'memoryRecall',
  semantic: 'semanticRecall',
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

const EntityCard = ({ entity }: { entity: MemoryEntity }) => (
  <details className={styles.entityCard}>
    <summary>
      <span>{entity.name}</span>
      {entity.aliases.map((alias) => (
        <span key={alias} className={styles.aliasChip}>{alias}</span>
      ))}
    </summary>
    <div className={styles.entityBody}>
      <p>{entity.text}</p>
      <div className={styles.sourceRow}>
        {[...new Set((entity.sources ?? [entity.source]).map(source => source.split(':', 1)[0]))]
          .map(id => <MemorySource key={id} source={id} />)}
      </div>
    </div>
  </details>
)

const EditMemory = ({ value, limit, save }: {
  value: string; limit?: number; save: (value: string) => void
}) => {
  const t = useTranslate()
  const [edited, setEdited] = useState<string>()
  const draft = edited ?? value
  const [status, setStatus] = useState('')
  const overLimit = limit !== undefined && draft.length > limit

  return (
    <div className={styles.card}>
      <textarea
        className={styles.editorArea}
        rows={7}
        value={draft}
        maxLength={limit === undefined ? undefined : Math.max(limit, value.length)}
        aria-label={t('memoryEdit')}
        onChange={(event) => {
          setEdited(event.target.value)
          if (status) { setStatus('') }
        }}
      />
      <div className={styles.editorFooter}>
        <div className={clsx(styles.charMeta, overLimit && styles.charOver)}>
          {limit === undefined ? (
            <span>{t('memoryPinnedCount', { count: draft.length })}</span>
          ) : (
            <>
              <div className={styles.progressTrack} aria-hidden="true">
                <div
                  className={clsx(styles.progressFill, overLimit && styles.progressFillOver)}
                  style={{ width: `${Math.min(100, Math.round(draft.length / limit * 100))}%` }}
                />
              </div>
              <span>{t('memoryCharCount', { count: draft.length, limit })}</span>
            </>
          )}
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

const MatchImage = ({ folder, file }: { folder: string; file: string }) => {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    let src = ''
    void loadFile(folder, file).then(blob => {
      if (active && blob) { src = URL.createObjectURL(blob); setUrl(src) }
    }).catch(() => {})
    return () => { active = false; if (src) { URL.revokeObjectURL(src) } }
  }, [folder, file])
  return url ? <img width="96" height="80" style={{ objectFit: 'contain' }} src={url} alt="" /> : null
}

const SemanticRecall = ({ folder }: { folder: string }) => {
  const t = useTranslate()
  const memory = useChatMemory()
  const { enabled, semanticPeer, semanticLibrary, recallMode } = memory
  const { status, done, total, part, parts, skipped } = useSemanticStatus()
  const route = useModelGateway(state => state.route)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<SemanticHit[]>()
  const [error, setError] = useState<TranslationKey>()
  const [pending, setPending] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const rag = recallMode === 'rag' && !!semanticLibrary
  const selected = rag || pending
  const peer = route === 'offline' ? undefined : embeddingPeer()
  const sameComputer = !!peer && (!semanticLibrary || semanticPeer === peer)
  const progress = status === 'ready' ? 100
    : total ? Math.min(99, Math.floor(100 * (done + (parts ? part / parts : 0)) / total)) : 0
  const canSearch = enabled && rag && status === 'ready'
  const save = (mode: 'bm25' | 'rag') => {
    if (mode === 'rag' && (!sameComputer || !enabled)) { return }
    try {
      saveChatMemory({
        recallMode: mode,
        ...(mode === 'rag' ? { semanticPeer: peer, semanticLibrary: semanticLibrary ?? crypto.randomUUID() } : {}),
      }, folder)
      setPending(false)
      setConfirmClear(false)
      setResults(undefined)
      setError(undefined)
    } catch { setError('memorySaveFailed') }
  }
  const clear = async () => {
    setBusy(true)
    try {
      await removeLibrary(memory)
      saveChatMemory({ semanticPeer: undefined, semanticLibrary: undefined, recallMode: 'bm25' }, folder)
      setConfirmClear(false)
      setError(undefined)
    } catch { setError('semanticClearFailed') }
    finally { setBusy(false) }
  }
  return <div className={styles.card}>
    <h3 className={styles.heroTitle}>{t('semanticMethod')}</h3>
    <div role="radiogroup" className={styles.methods} aria-label={t('semanticMethod')}>
      {(['bm25', 'rag'] as const).map(mode => {
        const checked = (mode === 'rag') === selected
        return <label key={mode} className={clsx(styles.method, checked && styles.methodSelected)}>
          <input type="radio" name="recall-method" value={mode} checked={checked}
            disabled={busy && !rag} onChange={() => {
              if (mode === 'bm25') { save('bm25') }
              else { setPending(true); setConfirmClear(false); setError(undefined) }
            }} />
          <span>
            <strong>{t(mode === 'bm25' ? 'semanticLocal' : 'semanticRemote')}</strong>
            <span className={styles.heroDesc}>{t(mode === 'bm25' ? 'semanticLocalHelp' : 'semanticRemoteHelp')}</span>
          </span>
        </label>
      })}
    </div>
    {pending && !rag && <>
      <p className={styles.heroDesc}>{t('semanticHelp')}</p>
      {(!enabled || !sameComputer) && <p role="status" className={styles.heroDesc}>
        {t(!enabled ? 'semanticEnable' : semanticLibrary ? 'semanticReconnect' : 'semanticConnect')}
      </p>}
      <Button size="m" block disabled={!enabled || !sameComputer} onClick={() => save('rag')}>
        {t(semanticLibrary ? 'semanticResume' : 'semanticStart')}
      </Button>
    </>}
    {!selected && semanticLibrary && <>
      <p className={styles.heroDesc}>{t('semanticRetained')}</p>
      {confirmClear && <p className={styles.alert}>{t('semanticClearNote')}</p>}
      <div className={styles.editorActions}>
        {confirmClear && <Button size="s" variant="outlined" onClick={() => setConfirmClear(false)}>{t('semanticCancel')}</Button>}
        <Button size="s" variant="dangerOutlined" disabled={!sameComputer || busy}
          onClick={() => confirmClear ? void clear() : setConfirmClear(true)}>
          {t(confirmClear ? 'semanticClearConfirm' : 'semanticClear')}
        </Button>
      </div>
      {!sameComputer && <p className={styles.heroDesc}>{t('semanticReconnect')}</p>}
    </>}
    {rag && <div className={styles.syncBox}>
      <div className={styles.heroTop} role="status">
        <strong>{status === 'working' ? t('semanticProgress', { done, total })
          : status === 'ready' ? t('semanticReady', { total })
          : t(status === 'failed' ? 'semanticFailed' : status === 'offline' ? 'semanticOffline'
            : status === 'preparing' ? 'semanticPreparing' : 'semanticEnable')}</strong>
        {(status === 'working' || status === 'ready') && <span>{progress}%</span>}
      </div>
      {(status === 'preparing' || status === 'working' || status === 'ready') &&
        <progress aria-label={t('semanticMethod')} max={100} value={status === 'preparing' ? undefined : progress} />}
      {(status === 'preparing' || status === 'working') && <>
        <span className={styles.heroDesc}>{parts ? t('semanticPart', { part, parts }) : t('semanticWait')}</span>
      </>}
      {!!skipped && <span className={styles.heroDesc}>{t('semanticSkipped', { skipped })}</span>}
      {status === 'failed' && <Button size="s" variant="outlined" onClick={() => scheduleIndex()}>{t('semanticRetry')}</Button>}
    </div>}
    {error && <p className={styles.alert} role="alert">{t(error)}</p>}
    {canSearch && <>
      <input className={styles.editorArea} style={{ minHeight: 40, width: '100%' }} type="search"
        value={query} maxLength={800} placeholder={t('semanticQuery')} aria-label={t('semanticQuery')}
        onChange={event => { setQuery(event.target.value); setResults(undefined) }} disabled={busy} />
      <Button size="s" disabled={busy || !query.trim()} onClick={async () => {
        setBusy(true)
        setError(undefined)
        const hits = await semanticSearch(folder, query)
        setResults(hits)
        if (!hits) { setError('semanticSearchError') }
        setBusy(false)
      }}>{t('semanticSearch')}</Button>
      {results?.length === 0 && <p className={styles.heroDesc}>{t('semanticNone')}</p>}
      {results?.map(hit => <div className={styles.entityCard}
        key={JSON.stringify([hit.session_id, hit.message_id, hit.file_id, hit.text_offset])}>
        {hit.file_id && <MatchImage folder={folder} file={hit.file_id} />}
        <p className={styles.heroDesc} style={{ overflowWrap: 'anywhere' }}>{hit.text || hit.name}</p>
        <Button size="s" variant="outlined" onClick={() => {
          selectSession(hit.session_id, hit.message_id)
          closeSettings()
        }}>{hit.title.slice(0, 24) || t('memorySource')}</Button>
      </div>)}
    </>}
  </div>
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

export type MemoryPage = Layer | MemorySection

export const ChatMemorySettings = ({ page, open }: {
  page?: MemoryPage
  open: (page: MemoryPage, title: TranslationKey) => void
}) => {
  const t = useTranslate()
  const memory = useChatMemory()
  const dream = useDreamState()
  const folderId = useChatStore((state) => state.activeFolderId)
  const layer = page
  const section = SECTION_KEYS.find(id => id === page)
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(30)
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase()
  const matches = (text: string) => text.normalize('NFKC').toLocaleLowerCase().includes(needle)
  const entities = layer === 'entities' && needle
    ? memory.entities.filter(item => [item.name, ...item.aliases, item.text].some(matches)) : memory.entities
  const observations = layer === 'observations' && needle
    ? memory.observations.filter(item => matches(item.text)) : memory.observations
  const total = layer === 'entities' ? entities.length : layer === 'observations' ? observations.length : 0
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
  const row = (id: Layer, value?: string | number) => (
    <SettingsRow title={t(layers[id])} value={value} onClick={() => open(id, layers[id])} />
  )

  return (
    <section className={styles.root}>
      {!page ? <>
        <div className={styles.heroCard}>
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
        </div>
        <SettingsList>
          {row('pinned', t('memoryPinnedCount', { count: memory.pinned.length }))}
          {row('sections', `${filledSections} / ${SECTION_KEYS.length}`)}
          {row('observations', memory.observations.length)}
          {row('entities', memory.entities.length)}
        </SettingsList>
        <SettingsList>
          {row('recall')}
          {row('semantic', memory.recallMode === 'rag' ? 'RAG' : 'BM25')}
        </SettingsList>
        <SettingsList>
          {row('dream', t(memory.autoDream ? 'settingsDreamAuto' : 'settingsDreamManual'))}
          {row('diary')}
        </SettingsList>
      </> : null}
      {layer === 'pinned' ? (
        <EditMemory key="pinned" value={memory.pinned}
          save={(pinned) => saveChatMemory({ pinned })} />
      ) : null}

      {layer === 'sections' && <SettingsList>
        {SECTION_KEYS.map(id => <SettingsRow key={id} title={t(sectionLabels[id])}
          value={t('memoryPinnedCount', { count: memory.sections[id].length })}
          onClick={() => open(id, sectionLabels[id])} />)}
      </SettingsList>}

      {section ? (
        <>
          <EditMemory key={section} value={memory.sections[section]} limit={Math.max(SECTION_LIMIT, memory.sections[section].length)}
            save={(value) => saveChatMemory({ sections: { ...useChatMemory.getState().sections, [section]: value } })} />
          {mentionedEntities(memory.entities, memory.sections[section]).map(entity =>
            <EntityCard key={entity.name} entity={entity} />
          )}
        </>
      ) : null}

      {(layer === 'entities' || layer === 'observations') && (
        <input className={styles.editorArea} style={{ minHeight: 40, width: '100%' }} type="search"
          placeholder={t('memoryLibrarySearch')} aria-label={t('memoryLibrarySearch')} value={query}
          onChange={event => { setQuery(event.target.value); setVisible(30) }} />
      )}

      {layer === 'observations' ? (
        observations.length ? (
          <div className={styles.itemList}>
            {observations.slice(0, visible).map((item, index) => {
              const weight = observationWeight(item)
              const active = isObservationActive(item, Date.now(), memory.lastDream || Date.now())
              return (
                <article key={index} className={clsx(styles.obsCard, !active && styles.obsDormant)}>
                  <div className={styles.obsTop}>
                    <p className={styles.obsText}>{item.text}</p>
                    <div className={styles.obsBadges}>
                      {weight > 1 ? (
                        <span className={styles.weightBadge} title={t('memoryObsWeight', { count: weight })}>
                          ×{weight}
                        </span>
                      ) : null}
                      {!active ? (
                        <span className={styles.dormantBadge}>{t('memoryObsDormant')}</span>
                      ) : null}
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
                  </div>
                  <div className={styles.sourceRow}>
                    <MemorySource source={item.source} />
                  </div>
                </article>
              )
            })}
          </div>
        ) : <div className={styles.emptyBox}>{t('memoryEmpty')}</div>
      ) : null}

      {layer === 'entities' ? (
        <div className={styles.itemList}>
          {entities.slice(0, visible).map(entity => <EntityCard key={entity.name} entity={entity} />)}
          {!entities.length && <div className={styles.emptyBox}>{t('memoryEmpty')}</div>}
        </div>
      ) : null}

      {total > visible && <Button variant="outlined" size="s" onClick={() => setVisible(visible + 30)}>
        {t('memoryShowMore', { count: total - visible })}
      </Button>}

      {layer === 'recall' ? <RecallPreview /> : null}
      {layer === 'semantic' ? <SemanticRecall key={folderId} folder={folderId} /> : null}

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
            <p className={styles.heroDesc}>{t('memoryDreamAccess')}</p>
            <DreamSessionPicker />
            {dream.running && dream.progress && (
              <p role="status" className={styles.heroDesc}>
                {t(dream.progress.stage === 'extract' ? 'memoryDreamExtract' : 'memoryDreamMerge', {
                  batch: dream.progress.batch, total: dream.progress.total,
                  round: dream.progress.round, cards: dream.progress.cards,
                })}
              </p>
            )}
            {dream.result ? (
              <p className={styles.saveStatus} role="status">
                {t({
                  saved: 'memoryDreamSaved', unchanged: 'memoryDreamUnchanged', empty: 'memoryNoHistory', busy: 'memoryDreamBusy',
                  failed: 'memoryConsolidationFailed', unconfigured: 'memoryDreamPickHint',
                  selectionRequired: 'memoryDreamSelectionRequired',
                }[dream.result] as TranslationKey)}
                {dream.result === 'failed' && dream.detail ? ` (${dream.detail})` : ''}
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
