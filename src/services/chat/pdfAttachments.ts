import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

export const withPdf = async <Result>(
  blob: Blob | { size: number; read: (start: number, end: number) => Promise<Uint8Array> },
  signal: AbortSignal,
  use: (pdf: PDFDocumentProxy) => Promise<Result>
): Promise<Result> => {
  signal.throwIfAborted()
  const assets = new URL('./static/pdfjs/', document.baseURI)
  const asset = (name: string) => new URL(name, assets).href
  const pdfjs: typeof import('pdfjs-dist') = await import(/* webpackIgnore: true */ asset('pdf.js'))
  pdfjs.GlobalWorkerOptions.workerSrc = asset('worker.js')
  const rangeChunkSize = 192 * 1024
  const data = blob instanceof Blob ? new Uint8Array(await blob.arrayBuffer()) : undefined
  let range: InstanceType<typeof pdfjs.PDFDataRangeTransport> | undefined
  let fail!: (reason: unknown) => void
  const failed = new Promise<never>((_, reject) => { fail = reject })
  if (!(blob instanceof Blob)) {
    const initial = await blob.read(0, Math.min(blob.size, rangeChunkSize))
    const transport = new pdfjs.PDFDataRangeTransport(blob.size, initial, true)
    transport.requestDataRange = (begin, end) => {
      void blob.read(begin, end).then(chunk => transport.onDataRange(begin, chunk)).catch(fail)
    }
    range = transport
  }
  signal.throwIfAborted()
  const task = pdfjs.getDocument({
    ...(range ? { range, rangeChunkSize, disableAutoFetch: true, disableStream: true } : { data }),
    cMapUrl: asset('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts/'),
    wasmUrl: asset('wasm/'),
    useWasm: false,
  })
  const cancel = () => { fail(signal.reason) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([task.promise.then(use), failed])
  } finally {
    signal.removeEventListener('abort', cancel)
    await task.destroy().catch(() => {})
  }
}

export const pdfPageText = async (page: PDFPageProxy) => {
  const { items } = await page.getTextContent()
  return items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
}

export const renderPdfPage = async (page: PDFPageProxy, signal: AbortSignal): Promise<Blob> => {
  signal.throwIfAborted()
  const original = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: 1600 / Math.max(original.width, original.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const rendering = page.render({ canvas, viewport })
  const cancel = () => rendering.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await rendering.promise
    signal.throwIfAborted()
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Cannot encode PDF page')), 'image/png')
    })
  } finally {
    signal.removeEventListener('abort', cancel)
    canvas.width = canvas.height = 0
  }
}
