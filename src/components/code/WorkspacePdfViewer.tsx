import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import styles from './WorkspacePdfViewer.module.css'

const decodeBase64Bytes = (base64: string) => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export const WorkspacePdfViewer = ({ base64, name }: { base64: string; name: string }) => {
  const t = useTranslate()
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const [pageNum, setPageNum] = useState(1)
  const [pageCount, setPageCount] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [loading, setLoading] = useState(true)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let disposed = false
    let loadingTask: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null
    docRef.current = null
    setPageNum(1)
    setPageCount(0)
    setZoom(1)
    setLoading(true)
    setError('')

    const load = async () => {
      try {
        const assets = new URL('./static/pdfjs/', document.baseURI)
        const asset = (file: string) => new URL(file, assets).href
        const pdfjs: typeof import('pdfjs-dist') = await import(/* webpackIgnore: true */ asset('pdf.js'))
        pdfjs.GlobalWorkerOptions.workerSrc = asset('worker.js')
        const data = decodeBase64Bytes(base64)
        if (disposed) { return }
        const task = pdfjs.getDocument({
          data,
          cMapUrl: asset('cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: asset('standard_fonts/'),
          wasmUrl: asset('wasm/'),
          useWasm: false,
        })
        loadingTask = task
        const pdf = await task.promise
        if (disposed) {
          await task.destroy().catch(() => {})
          return
        }
        docRef.current = pdf
        setPageCount(pdf.numPages)
        setPageNum(1)
        setLoading(false)
      } catch (cause) {
        if (!disposed) {
          setLoading(false)
          setError(cause instanceof Error && cause.message ? cause.message : t('gatewayPdfFailed'))
        }
      }
    }

    void load()
    return () => {
      disposed = true
      docRef.current = null
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {})
      }
    }
  }, [base64, t])

  useEffect(() => {
    const pdf = docRef.current
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!pdf || !canvas || !stage || pageCount === 0) { return }

    let cancelled = false
    let activeRender: RenderTask | null = null
    setRendering(true)

    const draw = async () => {
      try {
        const page = await pdf.getPage(pageNum)
        if (cancelled) { return }
        const baseViewport = page.getViewport({ scale: 1 })
        const availableWidth = Math.max(240, stage.clientWidth - 20)
        const cssScale = (availableWidth / baseViewport.width) * zoom
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const renderViewport = page.getViewport({ scale: cssScale * dpr })
        const cssWidth = Math.ceil(baseViewport.width * cssScale)
        const cssHeight = Math.ceil(baseViewport.height * cssScale)

        canvas.width = Math.ceil(renderViewport.width)
        canvas.height = Math.ceil(renderViewport.height)
        canvas.style.width = `${cssWidth}px`
        canvas.style.height = `${cssHeight}px`

        const task = page.render({ canvas, viewport: renderViewport })
        activeRender = task
        await task.promise
        if (!cancelled) {
          setRendering(false)
          setError('')
        }
      } catch (cause) {
        if (!cancelled) {
          const message = cause instanceof Error ? cause.message : ''
          if (!/cancel/iu.test(message)) {
            setRendering(false)
            setError(message || t('gatewayPdfFailed'))
          }
        }
      }
    }

    void draw()
    return () => {
      cancelled = true
      try { activeRender?.cancel() } catch { /* Already completed. */ }
    }
  }, [pageNum, pageCount, zoom, t])

  return (
    <div className={styles.viewer} data-testid="workspace-pdf-viewer" aria-label={name}>
      {pageCount > 0 ? (
        <div className={styles.bar}>
          <div className={styles.group}>
            <Button
              variant="outlined"
              size="s"
              disabled={pageNum <= 1 || rendering}
              onClick={() => setPageNum((current) => Math.max(1, current - 1))}
            >
              {t('gatewayPdfPrev')}
            </Button>
            <span className={styles.pageLabel}>
              {t('gatewayPdfPage', { current: pageNum, total: pageCount })}
            </span>
            <Button
              variant="outlined"
              size="s"
              disabled={pageNum >= pageCount || rendering}
              onClick={() => setPageNum((current) => Math.min(pageCount, current + 1))}
            >
              {t('gatewayPdfNext')}
            </Button>
          </div>
          <div className={styles.group}>
            <Button
              variant="outlined"
              size="s"
              aria-label={t('gatewayPdfZoomOut')}
              disabled={zoom <= 0.75}
              onClick={() => setZoom((current) => Math.max(0.75, Number((current - 0.25).toFixed(2))))}
            >
              −
            </Button>
            <span className={styles.zoomLabel}>{Math.round(zoom * 100)}%</span>
            <Button
              variant="outlined"
              size="s"
              aria-label={t('gatewayPdfZoomIn')}
              disabled={zoom >= 2.5}
              onClick={() => setZoom((current) => Math.min(2.5, Number((current + 0.25).toFixed(2))))}
            >
              +
            </Button>
          </div>
        </div>
      ) : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {loading ? <p className={styles.status} role="status">{t('gatewayPdfLoading')}</p> : null}
      <div ref={stageRef} className={styles.stage}>
        <canvas ref={canvasRef} className={styles.canvas} />
      </div>
    </div>
  )
}
