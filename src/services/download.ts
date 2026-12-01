type AndroidFiles = {
  begin(): boolean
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
  name: string, type: string, chunks: AsyncIterable<Uint8Array<ArrayBuffer>>, signal?: AbortSignal,
) => {
  const files = androidFiles()
  signal?.throwIfAborted()
  if (!files) {
    const parts: BlobPart[] = []
    for await (const chunk of chunks) {
      signal?.throwIfAborted()
      parts.push(chunk)
    }
    signal?.throwIfAborted()
    saveBrowserFile(name, new Blob(parts, { type }))
    return
  }

  if (!files.begin()) {
    throw new Error('无法创建导出文件')
  }
  try {
    for await (const chunk of chunks) {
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
    files.cancel()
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
  await saveLocalFileStream(name, blob.type, readBlob())
}
