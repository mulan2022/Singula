import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { describeTool, readPreview, type Patch, type Picture, type ToolDetail } from '../../services/code/toolActivity.js'
import { Button } from '../base/Button.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { WorkspaceImage } from './WorkspaceImage.js'
import styles from './GatewayPanel.module.css'

type Context = { sessionId: string; openFile: (path: string) => void }

function FullView({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const t = useTranslate()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return createPortal(
    <dialog data-tool-full="" ref={ref} aria-label={title} onCancel={close}>
      <header><strong>{title}</strong>
        <Button variant="outlined" size="s" data-exit-full="preview" onClick={close}>{t('gatewayExitFullscreen')}</Button>
      </header>
      {children}
    </dialog>, document.body)
}

// Immutable tool results can be revisited without another download. Project
// paths remain live and are rechecked on every explicit open.
const recent = new Map<string, string>()
function remember(key: string, value: string) {
  recent.set(key, value)
  let size = [...recent.values()].reduce((sum, item) => sum + item.length, 0)
  for (const [id, item] of recent) {
    if (size <= 16 * 1024 * 1024 && recent.size <= 12) { break }
    recent.delete(id)
    size -= item.length
  }
}

function PictureButton({ picture, sessionId, index }: Context & { picture: Picture; index: number }) {
  const t = useTranslate()
  const [url, setUrl] = useState<string>()
  const [full, setFull] = useState(false)
  const [attempt, retry] = useState(0)
  const [percent, setPercent] = useState(0)
  const { path, src, ticket } = picture
  const cacheKey = ticket ? sessionId + '/' + ticket.imageId : ''
  const title = path || t('gatewayToolImageNumber', { index: String(index + 1) })
  useEffect(() => {
    if (!full) { return }
    const cached = src || recent.get(cacheKey)
    if (cached) { setUrl(cached); return }
    if ((!path && !ticket) || !sessionId) { setUrl(''); return }
    return readPreview(sessionId, path || '', true, value => {
      if (value && cacheKey) { remember(cacheKey, value) }
      setUrl(value)
    }, ticket, setPercent)
  }, [full, sessionId, path, src, ticket, cacheKey, attempt])
  const open = () => { setPercent(0); setUrl(undefined); setFull(true); retry(n => n + 1) }
  return (
    <div data-thumbnail="">
      <button type="button" title={title} aria-label={t('gatewayViewPicture', { name: title })} onClick={open}>
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="3" width="16" height="14" rx="3" />
          <path d="M2 14l5-5 4 4 3-3 4 4"/><circle cx="13" cy="7.5" r="1"/>
        </svg>
        <span data-picture-name={path || undefined}>{path ? path.split('/').pop() : title}</span>
      </button>
      {full ? (
        <FullView title={title} close={() => { setFull(false); setUrl(undefined) }}>
          {url ? <WorkspaceImage src={url} name={title} full expand={() => {}}
            onError={() => { recent.delete(cacheKey); setUrl('') }} />
            : <div data-image-state="">
              {url === '' ? <button type="button" onClick={open}>{t('gatewayToolImageMissing')}</button>
                : <span role="status">{t('gatewayPictureProgress', { percent: String(percent) })}</span>}
            </div>}
        </FullView>
      ) : null}
    </div>
  )
}

export function Gallery({ pictures, ...context }: Context & { pictures: Picture[] }) {
  return <div data-gallery="">
    {pictures.map((picture, index) => (
      <PictureButton key={context.sessionId + ':' + (picture.ticket?.imageId || picture.path || index)}
        picture={picture} index={index} {...context} />
    ))}
  </div>
}

function PatchRow({ patch, sessionId, openFile, single }: Context & { patch: Patch; single: boolean }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState(false)
  const [current, setCurrent] = useState<{ diff: string; truncated?: boolean }>()
  const { path, kind, diff } = patch
  useEffect(() => {
    if (!open || diff || !sessionId) { return }
    setCurrent(undefined)
    return readPreview(sessionId, path, false, (value, truncated) => setCurrent({ diff: value, truncated }))
  }, [sessionId, path, open, diff])
  const text = diff || current?.diff
  const lines = useMemo(() => text?.split(/\r?\n/u).map(line => ({
    line, mark: /^(?:--- |\+\+\+ |diff |index |@@)/u.test(line) ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '',
  })), [text])
  const renderDiff = () => (
    <>
      {!diff ? <small>{t('gatewayToolCurrent')}</small> : null}
      {current?.truncated ? <small>{t('gatewayDiffTruncated')}</small> : null}
      {lines ? (
        <div className={styles.diffViewer} data-tool-diff="">
          {lines.map(({ line, mark }, i) => <div className={styles.diffLine} key={i} data-mark={mark}>{line || ' '}</div>)}
        </div>
      ) : <small>{t(current || !sessionId ? 'gatewayDiffEmpty' : 'gatewayChangesLoading')}</small>}
    </>
  )
  return (
    <div data-patch={single ? 'single' : 'group'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {single ? <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true"><path d="M3 14L14 3l3 3L6 17H3z M12 5l3 3" /></svg> : null}
        <span>{t(kind === 'added' ? 'gatewayToolAdd' : kind === 'deleted' ? 'gatewayToolDelete' : 'gatewayToolEdit')}</span>
        <strong>{path}</strong>
        {lines && !current?.truncated ? (
          <span data-counts=""><b>+{lines.filter(line => line.mark === 'add').length}</b>
            <b>−{lines.filter(line => line.mark === 'del').length}</b></span>
        ) : null}
        <IconChevronRightOutline14 />
      </button>
      {open ? <>
        {renderDiff()}
        <div data-patch-actions="">
          {text ? <Button size="s" variant="outlined" onClick={() => setFull(true)}>{t('gatewayFullscreen')}</Button> : null}
          {kind !== 'deleted' ? (
            <Button size="s" variant="outlined" onClick={() => openFile(path)}>{t('gatewayToolOpenFile')}</Button>
          ) : null}
        </div>
      </> : null}
      {full ? <FullView title={path} close={() => setFull(false)}>{renderDiff()}</FullView> : null}
    </div>
  )
}

type Props = Context & {
  cwd: string
  detail: ToolDetail
  state?: string
}

export const ToolActivity = memo(function ToolActivity({ detail, cwd, state, ...context }: Props) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const info = useMemo(() => describeTool(detail, cwd), [detail, cwd])
  const { pictures, patches, command, label } = info
  const completed = state === 'done'
  const single = completed && patches.length === 1 && pictures.length === 0
  const heading = pictures.length ? t('gatewayToolImages', { count: String(pictures.length) })
    : patches.length || detail.name === 'fileChange' ? t('gatewayToolEdits')
      : command ? t('gatewayToolCommand') : info.kind === 'read' ? t('gatewayToolRead') : detail.name
  const icon = pictures.length ? 'M2 3h16v14H2z M2 14l5-5 4 4 3-3 4 4 M13 7h.1'
    : patches.length ? 'M3 14L14 3l3 3L6 17H3z M12 5l3 3'
      : 'M2 3h16v14H2z M5 7l3 3-3 3 M11 13h4'
  return (
    <div data-tool-activity={state}>
      {!single && <button type="button" data-tool-toggle="" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
        <span>{heading}</span>
        {label && !pictures.length && !patches.length ? <code>{label}</code> : null}
        {!completed ? <span>{t(state === 'failed' ? 'gatewayToolFailed' : state === 'interrupted' ? 'gatewayToolInterrupted' : 'gatewayRunning')}</span> : null}
        <IconChevronRightOutline14 />
      </button>}
      {open && !single ? <div data-tool-details="">
        {detail.input ? <><small>{t('gatewayToolInput')}</small><pre>{detail.input}</pre></> : null}
        {detail.output ? <><small>{t('gatewayToolOutput')}</small><pre>{detail.output}</pre></> : null}
        {detail.exit !== undefined ? <small>{t('gatewayToolExit', { code: String(detail.exit) })}</small> : null}
        {!detail.input && !detail.output && detail.exit === undefined ? <small>{t('gatewayToolMissing')}</small> : null}
      </div> : null}
      {pictures.length && (completed || detail.images.length) ? <Gallery pictures={pictures} {...context} /> : null}
      {completed && patches.map(patch => <PatchRow key={patch.path} patch={patch} single={single} {...context} />)}
    </div>
  )
})
