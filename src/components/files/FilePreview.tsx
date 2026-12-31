import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getFileExt, XLSX_MIME } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import { playHtml, isHtmlFile } from '../../services/chat/htmlPlayer.js'
import { saveLocalFile } from '../../services/download.js'
import { renderPdfPage, withPdf } from '../../services/chat/pdfAttachments.js'
import { readTextAttachment } from '../../services/chat/textAttachments.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { downloadOriginal, fileSource, isVideo, readVideo } from '../../services/chat/workspaceFiles.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { wordView } from './WordView.js'
import styles from './FilePreview.module.css'

const staticPage = (html: string) => {
  const template = document.createElement('template')
  template.innerHTML = html
  template.content.querySelectorAll('meta,base,link,script,iframe,frame,object,embed,portal,template').forEach(node => node.remove())
  for (const el of template.content.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      if (/^(on|href$|action$|formaction$|ping$|srcdoc$)/i.test(a.localName)) { el.removeAttributeNode(a) }
    }
  }
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{overflow-wrap:anywhere}img{max-width:100%}</style>` + template.innerHTML
}

type Preview = { content?: ReactNode; image?: string; text?: string; html?: string; partial?: boolean; failed?: boolean }

export function FilePreview({ folder, file, draftHtml, onClose }: {
  folder: string; file: FileAttachment; draftHtml?: File; onClose: () => void
}) {
  const t = useTranslate()
  const ext = getFileExt(file.name)
  const pdf = ext === 'pdf' || file.mimeType === 'application/pdf'
  const md = ext === 'md' || ext === 'markdown'
  const html = isHtmlFile(file.name)
  const playable = html && !!window.AndroidHtmlPlayer
  const [starting, setStarting] = useState(false)
  const opening = useRef<AbortController | null>(null)
  useEffect(() => () => opening.current?.abort(), [folder, file.id])
  const run = async () => {
    if (starting) { return }
    const controller = new AbortController()
    opening.current = controller
    setStarting(true)
    try {
      const read = draftHtml
        ? async (start: number, end: number) => new Uint8Array(await draftHtml.slice(start, end).arrayBuffer())
        : fileSource(folder, file, controller.signal).read
      await playHtml(folder, file, read, controller.signal)
    } catch {
      if (!controller.signal.aborted) { showToast({ key: 'readerRunError', type: 'error' }) }
    } finally { setStarting(false) }
  }
  const video = isVideo(file)
  const [result, setResult] = useState<Preview>()
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [sourceMode, setSourceMode] = useState(false)
  const [saving, setSaving] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const pane = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const source = fileSource(folder, file, signal)
    const urls: string[] = []
    const url = (blob: Blob) => {
      signal.throwIfAborted()
      const address = URL.createObjectURL(blob)
      urls.push(address)
      return address
    }
    const load = async (): Promise<Preview> => {
      if (pdf) {
        return withPdf(source, signal, async doc => {
          signal.throwIfAborted()
          setPages(doc.numPages)
          const item = await doc.getPage(page)
          try { return { image: url(await renderPdfPage(item, signal)) } }
          finally { item.cleanup() }
        })
      }
      if (video) {
        const frame = await readVideo(folder, file, position, signal)
        signal.throwIfAborted()
        if (!frame.jpeg) { throw Error('No frame') }
        setDuration(frame.duration_ms)
        return { image: 'data:image/jpeg;base64,' + frame.jpeg }
      }
      if (ext === 'docx') { return { content: await wordView(source, signal, url) } }
      if (ext === 'xlsx') {
        const preview = await readTextAttachment(source, XLSX_MIME, 200000, signal)
        return { text: preview.text, partial: preview.truncated }
      }
      if (file.mimeType.startsWith('image/') || /^(png|jpg|jpeg|webp|gif|bmp)$/.test(ext)) {
        const image = await loadFile(folder, file.id)
        if (!image) { throw Error('Missing image') }
        return { image: url(image) }
      }
      if (html || md || file.mimeType.startsWith('text/') || /^(txt|csv|json|xml|yaml|yml|log|py|js|ts|css|sql|sh|java|c|cpp|rs|kt)$/.test(ext)) {
        const end = Math.min(file.size, html ? 4194304 : 524288)
        const text = draftHtml ? await draftHtml.slice(0, end).text() : new TextDecoder().decode(await source.read(0, end))
        return { text, html: html ? staticPage(text) : undefined, partial: end < file.size }
      }
      return {}
    }
    setResult(undefined)
    pane.current?.scrollTo(0, 0)
    const timer = setTimeout(() => {
      void load().then(value => { if (!signal.aborted) { setResult(value) } })
        .catch(() => { if (!signal.aborted) { setResult({ failed: true }) } })
    }, video ? 180 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
      urls.forEach(address => URL.revokeObjectURL(address))
    }
  }, [folder, file, draftHtml, page, pdf, md, html, ext, video, position])

  const save = async () => {
    setSaving(true)
    try {
      if (draftHtml) { await saveLocalFile(file.name, draftHtml) }
      else { await downloadOriginal(folder, file) }
    }
    catch { showToast({ key: 'chatFilesLoadError', type: 'error' }) }
    finally { setSaving(false) }
  }

  return <Modal className={styles.reader} mainClassName={styles.main} closable onClose={onClose}
    title={<div className={styles.name}>{file.name}<small>{formatSize(file.size)}</small></div>}
    footer={<div className={styles.toolbar}>
      {pdf && pages > 0 ? <>
        <Button size="s" variant="outlined" aria-label={t('readerPrev')} disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>
        <label><input key={page} aria-label={t('readerPage')} type="number" inputMode="numeric" min={1} max={pages}
          defaultValue={page} onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur() } }}
          onBlur={e => {
            const next = e.currentTarget.valueAsNumber
            if (Number.isInteger(next) && next > 0 && next <= pages) { setPage(next) }
            else { e.currentTarget.value = String(page) }
          }} /> / {pages}</label>
        <Button size="s" variant="outlined" aria-label={t('readerNext')} disabled={page >= pages} onClick={() => setPage(page + 1)}>›</Button>
      </> : null}
      {result?.image && !video && <Button size="s" variant="outlined" aria-label={t('readerZoom')}
        onClick={() => setZoom(zoom === 3 ? 1 : zoom + 1)}>{zoom}×</Button>}
      {(html || md) && <Button size="s" variant="outlined" onClick={() => setSourceMode(!sourceMode)}>
        {t(sourceMode ? 'readerView' : 'readerSource')}</Button>}
      <Button size="s" variant={playable ? 'outlined' : 'primary'} disabled={saving} onClick={() => void save()}>
        {t(saving ? 'gatewayWorkspaceDownloading' : 'readerSave')}
      </Button>
      {playable && <Button size="s" disabled={starting || !file.size} onClick={() => void run()}>
        {t(starting ? 'readerStarting' : 'readerRun')}
      </Button>}
    </div>}>
    {result?.partial && <small>{t('readerPartial')}</small>}
    {html && !sourceMode && <small>{t(playable ? 'readerInteractive' : 'readerHtml')}</small>}
    <div className={styles.pane} ref={pane}>
      {!result ? <p role="status">{t('chatFilesLoading')}</p>
        : result.failed ? <p role="alert">{t('chatFilesLoadError')}</p>
        : result.image ? <img className={styles.page} src={result.image} alt={file.name} style={{ width: zoom * 100 + '%' }} />
        : result.html && !sourceMode ? <iframe sandbox="" referrerPolicy="no-referrer" title={file.name} srcDoc={result.html} />
        : result.content ? <article className={styles.paper}>{result.content}</article>
        : result.text !== undefined ? md && !sourceMode
          ? <div className={styles.markdown}><Markdown content={result.text} cacheKey={file.id} loading={false} disableLink /></div>
          : <pre>{result.text}</pre>
        : <p>{t('readerUnsupported')}</p>}
    </div>
    {video && duration > 0 && <label className={styles.scrub}>{t('readerVideo')} · {(position / 1000).toFixed(1)} / {(duration / 1000).toFixed(1)} s
      <input type="range" min={0} max={duration - 1} value={position} onChange={e => setPosition(e.currentTarget.valueAsNumber)} />
    </label>}
  </Modal>
}
