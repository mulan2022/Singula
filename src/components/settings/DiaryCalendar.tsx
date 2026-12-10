import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  diaryChangedEvent, diaryEnabledAt, loadDiaryCalendar, setDiaryEnabled, writeDiaryForDay,
} from '../../services/chat/diary.js'
import { diaryDate, diaryDay } from '../../services/chat/diaryTypes.js'
import { useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { DiaryCard } from '../messages/DiaryCard.js'
import styles from './DiaryCalendar.module.css'

const daysInYear = (year: number) => {
  const first = new Date(year, 0, 1)
  const offset = (first.getDay() + 6) % 7
  const dates: { date: Date; key: string; column: number; row: number }[] = []
  for (const date = new Date(first); date.getFullYear() === year; date.setDate(date.getDate() + 1)) {
    const index = offset + dates.length
    dates.push({ date: new Date(date), key: diaryDay(date), column: Math.floor(index / 7) + 1, row: index % 7 + 2 })
  }
  return dates
}

const intensity = (count: number) =>
  count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 12 ? 3 : 4

export const DiaryCalendar = ({ folderId }: { folderId: string }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const sessions = useChatStore((state) => state.sessions)
  const today = new Date()
  const todayKey = diaryDay(today)
  const [selected, setSelected] = useState(() =>
    diaryDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)))
  const [enabled, setEnabled] = useState(() => !!diaryEnabledAt(folderId))
  const [data, setData] = useState<Awaited<ReturnType<typeof loadDiaryCalendar>>>()
  const [error, setError] = useState(false)
  const [catchingUp, setCatchingUp] = useState(false)
  const [catchUpNote, setCatchUpNote] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const year = diaryDate(selected).getFullYear()
  const dates = useMemo(() => daysInYear(year), [year])

  useEffect(() => {
    let controller: AbortController
    const read = () => {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      setEnabled(!!diaryEnabledAt(folderId))
      void loadDiaryCalendar(folderId, year, signal).then((calendar) => {
        if (!signal.aborted) {
          setData(calendar)
          setError(false)
        }
      }).catch(() => {
        if (!signal.aborted) {
          setError(true)
        }
      })
    }
    read()
    window.addEventListener(diaryChangedEvent, read)
    window.addEventListener('storage', read)
    return () => {
      controller.abort()
      window.removeEventListener(diaryChangedEvent, read)
      window.removeEventListener('storage', read)
    }
  }, [folderId, sessions, year])

  useEffect(() => {
    setCatchUpNote('')
  }, [selected])

  useEffect(() => {
    const container = scroll.current
    if (!container) {
      return
    }
    const revealDay = () => {
      const cell = container.querySelector<HTMLElement>('[aria-pressed="true"]')
      if (!cell) {
        return
      }
      const { left, right } = cell.getBoundingClientRect()
      const viewport = container.getBoundingClientRect()
      if (left < viewport.left || right > viewport.right) {
        container.scrollLeft += left - viewport.left - container.clientWidth / 2
      }
    }
    revealDay()
    const observer = new ResizeObserver(revealDay)
    observer.observe(container)
    return () => observer.disconnect()
  }, [selected])

  const moveDay = (event: KeyboardEvent<HTMLButtonElement>, day: Date) => {
    const offset = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key]
    if (offset === undefined) {
      return
    }
    event.preventDefault()
    const next = new Date(day)
    next.setDate(next.getDate() + offset)
    const key = diaryDay(next)
    if (key <= todayKey && next.getFullYear() === year) {
      setSelected(key)
      scroll.current?.querySelector<HTMLButtonElement>(`[data-diary-day="${key}"]`)?.focus({ preventScroll: true })
    }
  }

  const activity = dates.map(({ key }) => data?.counts.get(key) ?? 0)
  const days = activity.filter(Boolean).length
  const turns = activity.reduce((sum, count) => sum + count, 0)
  const entries = data?.entries.filter((entry) => entry.day === selected) ?? []
  const formatDay = new Intl.DateTimeFormat(locale, { dateStyle: 'long' })
  const formatMonth = new Intl.DateTimeFormat(locale, { month: 'short' })
  const selectedTurns = data?.counts.get(selected) ?? 0
  const canCatchUp = selected < todayKey && selectedTurns > 0 && !entries.length
  const catchUp = async () => {
    setCatchingUp(true)
    setCatchUpNote('')
    try {
      const outcome = await writeDiaryForDay(folderId, selected)
      if (outcome === 'failed') {
        setCatchUpNote(t('diaryCatchUpFailed'))
      } else if (outcome === 'busy') {
        setCatchUpNote(t('diaryCatchUpBusy'))
      } else if (outcome === 'empty') {
        setCatchUpNote(t('diaryCatchUpEmpty'))
      }
    } catch {
      setCatchUpNote(t('diaryCatchUpFailed'))
    } finally {
      setCatchingUp(false)
    }
  }
  return (
    <div className={styles.root}>
      <div className={styles.heading}>
        <div>
          <h4>{t('diaryAffinity')}</h4>
          <p>{t('diaryActivity', { days, turns })}</p>
        </div>
        <label className={styles.toggle}>
          <input type="checkbox" checked={enabled}
            onChange={(event) => setDiaryEnabled(folderId, event.target.checked)} />
          {t('diaryEnable')}
        </label>
      </div>
      {enabled ? <p className={styles.hint}>{t('diarySchedule')}</p> : null}
      <div className={styles.calendarHead}>
        <IconButton aria-label={t('diaryPreviousYear')} className={styles.previous}
          icon={<IconChevronRightOutline14 />} onClick={() => setSelected(diaryDay(new Date(year - 1, 11, 31)))} />
        <strong>{t('diaryCalendarYear', { year })}</strong>
        <IconButton aria-label={t('diaryNextYear')} icon={<IconChevronRightOutline14 />}
          disabled={year >= today.getFullYear()}
          onClick={() => setSelected(year + 1 === today.getFullYear() ? todayKey : diaryDay(new Date(year + 1, 11, 31)))} />
      </div>
      <div className={styles.scroll} ref={scroll}>
        <div className={styles.grid} role="group" aria-label={t('diaryAffinity')}
          style={{ gridTemplateColumns: `repeat(${dates.at(-1)?.column ?? 53}, minmax(10px, 1fr))` }}>
          {dates.filter(({ date }) => date.getDate() === 1).map(({ date, key, column }) => (
            <span key={key} className={styles.month} aria-hidden="true" style={{ gridColumn: column, gridRow: 1 }}>
              {formatMonth.format(date)}
            </span>
          ))}
          {dates.map(({ key, date, column, row }, index) => {
            const count = activity[index]
            const label = t('diaryCalendarDay', { date: formatDay.format(date), count })
            return (
              <button key={key} type="button" className={styles.day} data-diary-day={key}
                data-level={intensity(count)} aria-pressed={key === selected} aria-label={label} title={label}
                disabled={key > todayKey} tabIndex={key === selected ? 0 : -1}
                style={{ gridColumn: column, gridRow: row }} onClick={() => setSelected(key)}
                onKeyDown={(event) => moveDay(event, date)} />
            )
          })}
        </div>
      </div>
      <div className={styles.entries}>
        <div className={styles.dayHeading}>
          <h4>{formatDay.format(diaryDate(selected))}</h4>
          <span>{t('diaryTurns', { count: selectedTurns })}</span>
        </div>
        {error ? <p role="alert">{t('diaryLoadFailed')}</p> :
          !data ? <p role="status">{t('diaryLoading')}</p> :
          !entries.length ? (
            <div>
              <p>{t('diaryEmpty')}</p>
              {canCatchUp ? (
                <div style={{ marginTop: 8 }}>
                  <Button size="s" variant="outlined" disabled={catchingUp} onClick={() => { void catchUp() }}>
                    {t(catchingUp ? 'diaryCatchingUp' : 'diaryCatchUp')}
                  </Button>
                </div>
              ) : null}
              {catchUpNote ? <p role="status" style={{ marginTop: 6 }}>{catchUpNote}</p> : null}
            </div>
          ) :
          entries.map((entry) => <DiaryCard key={entry.sessionId} entry={entry} showConversation />)}
      </div>
    </div>
  )
}
