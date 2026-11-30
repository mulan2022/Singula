import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { loadFile, loadSession, loadSessionsWithFiles } from '../../services/chat/db.js'
import type { FileAttachment, SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { MessageFile } from '../messages/MessageFile.js'
import styles from './ChatFilesDialog.module.css'

type Entry = { file: FileAttachment; role: 'user' | 'assistant' }

export const ChatFilesDialog = ({ folderId, sessionId, onAttach, onClose }: {
  folderId: string
  sessionId: string | null
  onAttach: (file: File) => boolean
  onClose: () => void
}) => {
  const t = useTranslate()
  const [sessions, setSessions] = useState<SessionSummary[]>()
  const [source, setSource] = useState<string | null>(null)
  const [files, setFiles] = useState<Entry[]>()
  const [error, setError] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const open = useRef(true)

  useEffect(() => {
    open.current = true
    let cancelled = false
    void loadSessionsWithFiles(folderId).then((items) => {
      if (cancelled) { return }
      items.sort((a, b) => b.updatedAt - a.updatedAt)
      setSessions(items)
      setSource(items.find((item) => item.id === sessionId)?.id ?? items[0]?.id ?? null)
    }).catch(() => { if (!cancelled) { setError(true) } })
    return () => { cancelled = true; open.current = false }
  }, [folderId, sessionId])

  useEffect(() => {
    if (!source) { return }
    let cancelled = false
    void loadSession(folderId, source).then((session) => {
      if (cancelled) { return }
      const entries = new Map<string, Entry>()
      for (const message of session?.messages.slice().reverse() ?? []) {
        if (message.role === 'assistant' && message.stopReason === 'refusal') { continue }
        for (const file of message.files ?? []) {
          if (!entries.has(file.id)) { entries.set(file.id, { file, role: message.role }) }
        }
      }
      setFiles([...entries.values()])
    }).catch(() => { if (!cancelled) { setError(true) } })
    return () => { cancelled = true }
  }, [folderId, source])

  const attach = async (file: FileAttachment) => {
    setAdding(file.id)
    try {
      const blob = await loadFile(folderId, file.id)
      if (!open.current) { return }
      if (!blob) {
        showToast({ key: 'chatFilesMissing', type: 'error' })
        return
      }
      if (onAttach(new File([blob], file.name, { type: blob.type || file.mimeType }))) { onClose() }
    } catch {
      if (open.current) { showToast({ key: 'chatFilesLoadError', type: 'error' }) }
    } finally {
      if (open.current) { setAdding(null) }
    }
  }

  const filtered = files?.filter(({ file }) => file.name.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <Modal title={t('chatFiles')} onClose={onClose} closable className={styles.dialog} mainClassName={styles.main}>
      {error ? <p role="status">{t('chatFilesLoadError')}</p> : !sessions ? <p role="status">{t('chatFilesLoading')}</p>
        : !sessions.length ? <p>{t('chatFilesEmpty')}</p> : <>
          <label className={styles.field}>
            {t('chatFilesSource')}
            <select value={source ?? ''} disabled={adding !== null} onChange={({ target }) => {
              setFilter('')
              setFiles(undefined)
              setSource(target.value)
            }}>
              {sessions.map((item) => <option key={item.id} value={item.id}>
                {item.id === sessionId ? t('chatFilesCurrent', { title: item.title || t('untitledChat') }) : item.title || t('untitledChat')}
              </option>)}
            </select>
          </label>
          <input className={styles.filter} type="search" value={filter} placeholder={t('chatFilesFilter')}
            aria-label={t('chatFilesFilter')} onChange={({ target }) => setFilter(target.value)} />
          {!filtered ? <p role="status">{t('chatFilesLoading')}</p>
            : !filtered.length ? <p>{t(filter.trim() ? 'chatFilesNoMatch' : 'chatFilesEmpty')}</p>
              : <ul className={styles.list}>
                {filtered.map(({ file, role }) => <li className={styles.card} key={file.id}>
                  <MessageFile file={file} folderId={folderId} onRetry={null} download />
                  {file.isImage ? <span className={styles.label} title={file.name}>{file.name}</span> : null}
                  <span className={styles.origin}>{t(role === 'user' ? 'chatFilesUser' : 'chatFilesAssistant')}</span>
                  <Button size="s" variant="outlined" disabled={adding !== null} onClick={() => void attach(file)}>
                    {t('chatFilesAttach')}
                  </Button>
                </li>)}
              </ul>}
        </>}
    </Modal>
  )
}
