import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { diaryDate, type DiaryEntry } from '../../services/chat/diaryTypes.js'
import { useSettings } from '../../services/settings.js'
import { Modal } from '../base/Modal.js'
import styles from './DiaryCard.module.css'

export const DiaryCard = ({ entry, showConversation = false }: {
  entry: DiaryEntry
  showConversation?: boolean
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [open, setOpen] = useState(false)
  const date = diaryDate(entry.day).toLocaleDateString(locale, { dateStyle: 'long' })
  return (
    <>
      <button type="button" className={styles.card} onClick={() => setOpen(true)}>
        <span className={styles.moon} aria-hidden="true">☾</span>
        <span className={styles.cardContent}>
          <span className={styles.heading}>{showConversation ? entry.title || t('untitledChat') : t('diaryCardTitle')}</span>
          <time className={styles.date} dateTime={entry.day}>{date}</time>
          <span className={styles.preview}>{entry.text}</span>
        </span>
      </button>
      {open ? (
        <Modal title={t('diary')} className={styles.dialog} closable onClose={() => setOpen(false)}>
          <div className={styles.byline}>
            <time dateTime={entry.day}>{date}</time>
            <span>{entry.model.model}</span>
          </div>
          <div className={styles.prose}>{entry.text}</div>
        </Modal>
      ) : null}
    </>
  )
}
