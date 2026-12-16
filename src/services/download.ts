type AndroidFiles = {
  begin(): boolean
  resumeDownload?(key: string, size: number): number
  pauseDownload?(): void
  append(chunk: string): boolean
  chooseDestination(name: string, type: string): boolean
  cancel(): void
}

const androidFiles = () =>
  (window as Window & { AndroidLocalFiles?: AndroidFiles }).AndroidLocalFiles

export const isAndroidApp = () => androidFiles() !== undefined

const chunkSize = 32 * 1024

const saveBrowserFile = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export const saveLocalFileStream = async (
  name: string, type: string, source: (offset: number) => AsyncIterable<Uint8Array<ArrayBuffer>>, signal?: AbortSignal,
  download?: { revisionKey: string; size: number },
) => {
  const files = androidFiles()
  signal?.throwIfAborted()
  if (!files) {
    const parts: BlobPart[] = []
    for await (const chunk of source(0)) {
      signal?.throwIfAborted()
      parts.push(chunk)
    }
    signal?.throwIfAborted()
    saveBrowserFile(name, new Blob(parts, { type }))
    return
  }

  let resumable = false
  let start = 0
  if (download && files.resumeDownload && files.pauseDownload) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(download.revisionKey))
    const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    signal?.throwIfAborted()
    start = files.resumeDownload(key, download.size)
    if (start < 0) { throw new Error('无法创建下载文件') }
    resumable = true
  } else if (!files.begin()) { throw new Error('无法创建导出文件') }
  try {
    for await (const chunk of source(start)) {
      signal?.throwIfAborted()
      for (let offset = 0; offset < chunk.length; offset += chunkSize) {
        const part = chunk.subarray(offset, offset + chunkSize)
        if (!files.append(btoa(String.fromCharCode(...part)))) {
          throw new Error('无法写入导出文件')
        }
      }
    }
    signal?.throwIfAborted()
    if (!files.chooseDestination(name, type || 'application/octet-stream')) {
      throw new Error('无法打开保存窗口')
    }
  } catch (error) {
    if (resumable && files.pauseDownload) { files.pauseDownload() } else { files.cancel() }
    throw error
  }
}

export const saveLocalFile = async (name: string, blob: Blob) => {
  if (!androidFiles()) { saveBrowserFile(name, blob); return }
  const readBlob = async function* () {
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      yield new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer())
    }
  }
  await saveLocalFileStream(name, blob.type, readBlob)
}
