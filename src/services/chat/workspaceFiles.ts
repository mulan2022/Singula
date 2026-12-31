import { getFileExt } from '../attachments.js'
import { isAndroidApp, saveLocalFile, saveLocalFileStream } from '../download.js'
import { loadFile, loadFileRange } from './db.js'
import { base64, hasNativeHistory } from './historyNative.js'
import type { FileAttachment } from './types.js'

export const fileSource = (folder: string, file: FileAttachment, signal?: AbortSignal) => ({
  size: file.size,
  read: async (start: number, end: number) => {
    signal?.throwIfAborted()
    const bytes = await loadFileRange(folder, file.id, file.size, start, end)
    signal?.throwIfAborted()
    return bytes
  },
})

export const downloadOriginal = async (folder: string, file: FileAttachment) => {
  if (!isAndroidApp()) {
    const blob = await loadFile(folder, file.id)
    if (!blob) { throw Error('Missing file') }
    return saveLocalFile(file.name, blob)
  }
  const source = fileSource(folder, file)
  await saveLocalFileStream(file.name, file.mimeType, async function* (start) {
    const step = 768 * 1024
    for (let i = start; i < file.size; i += step) {
      yield await source.read(i, Math.min(i + step, file.size))
    }
  })
}

export const readExcerpt = async (source: ReturnType<typeof fileSource>, args: Record<string, unknown>) => {
  const binary = args.mode === 'bytes'
  const { offset = 0, length = binary ? 4096 : 12000 } = args
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > source.size ||
      typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > 32768) {
    throw Error('Invalid byte range')
  }
  const end = Math.min(offset + length, source.size)
  const data = await source.read(offset, end)
  let next = end
  if (!binary && end < source.size) {
    // Carry an unfinished UTF-8 character over to the next call.
    let last = data.length - 1
    while (last > 0 && (data[last] & 192) === 128) { last-- }
    const lead = data[last]
    const width = lead >= 240 ? 4 : lead >= 224 ? 3 : lead >= 192 ? 2 : 1
    if (last && last + width > data.length) { next = offset + last }
  }
  return {
    offset, next_offset: next < source.size ? next : null,
    ...(binary ? { base64: base64(data) } : { text: new TextDecoder().decode(data.subarray(0, next - offset)) }),
  }
}

export const isVideo = (file: FileAttachment) => file.mimeType.startsWith('video/') ||
  ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', '3gp', 'flv', 'mpeg'].includes(getFileExt(file.name))

type VideoInfo = { width: number; height: number; duration_ms: number; jpeg?: string }

export const readVideo = async (folder: string, file: FileAttachment, ms: number, signal: AbortSignal): Promise<VideoInfo> => {
  if (hasNativeHistory()) {
    const token = window.__singulaHistory
    const bridge = window.AndroidHistory
    const id = token && bridge?.inspectVideo?.(token, JSON.stringify([folder, file.id]), ms)
    if (!id || !token) { throw Error('Video unavailable') }
    for (let i = 0; i < 400; i++) {
      signal.throwIfAborted()
      const result = bridge?.videoResult?.(token, id)
      if (!result) { throw Error('Video unavailable') }
      if (result !== 'pending') { return JSON.parse(result) }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw Error('Video timeout')
  }
  const blob = await loadFile(folder, file.id)
  if (!blob) { throw Error('Missing video') }
  const video = document.createElement('video')
  const url = URL.createObjectURL(blob)
  const wait = (event: string) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const done = () => { cleanup(); resolve() }
    const failed = () => { cleanup(); reject(Error('Video unavailable')) }
    const timer = setTimeout(failed, 15000)
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', failed)
      video.removeEventListener('error', failed)
      video.removeEventListener(event, done)
    }
    video.addEventListener(event, done)
    video.addEventListener('error', failed)
    signal.addEventListener('abort', failed)
  })
  try {
    video.muted = true
    video.preload = 'metadata'
    video.src = url
    await wait('loadedmetadata')
    const { videoWidth: width, videoHeight: height, duration } = video
    const info = { width, height, duration_ms: Math.round(duration * 1000) }
    if (ms < 0 || ms >= info.duration_ms) { return info }
    video.currentTime = ms / 1000
    await wait('seeked')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1024 / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) { throw Error('Canvas unavailable') }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return { ...info, jpeg: canvas.toDataURL('image/jpeg', 0.82).split(',')[1] }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
