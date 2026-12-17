import { sendGatewayCommand, streamWorkspaceDownload, subscribeGatewayMessages, type GatewaySessionEvent, type GatewayWorkspaceFile } from './gatewayClient.js'

import { describeTool as legacySummary, type ToolSummary } from '../../../gateway/src/tool-summary.js'
export { workspaceRelativePath } from '../../../gateway/src/tool-summary.js'

type End = Extract<GatewaySessionEvent, { kind: 'tool_call_ended' }>
type Ticket = Extract<NonNullable<End['content']>[number], { type: 'image_ref' }>
type ToolEvent = Extract<GatewaySessionEvent, { callId: string }>
export type ToolDetail = {
  name: string
  input: string
  output: string
  images: (string | Ticket)[]
  activity?: ToolSummary
  changes?: End['fileChanges']
  exit?: number
}
export type Patch = { path: string; diff: string; kind: string }
export type Picture = { path?: string; src?: string; ticket?: Ticket }
const MAX_INPUT = 192 * 1024
const MAX_OUTPUT = 24 * 1024
const imageMime = /^image\/(?:jpeg|jpg|png|gif|webp|avif|bmp|svg\+xml|x-icon)$/iu
const cut = (str: string) => str.length > MAX_OUTPUT ? '…\n' + str.slice(-MAX_OUTPUT) : str

export function toolUpdate(event: ToolEvent, prev?: ToolDetail): ToolDetail | undefined {
  switch (event.kind) {
    case 'tool_call_started':
      return { name: (event.toolName || event.tool).slice(0, 120), input: event.input?.slice(0, MAX_INPUT) ?? '', output: '', images: [] }
    case 'tool_call_input':
      return prev && { ...prev, input: event.input.slice(0, MAX_INPUT) }
    case 'tool_call_input_delta':
      return prev && { ...prev, input: (prev.input + event.delta).slice(0, MAX_INPUT) }
    case 'tool_call_progress':
      return prev && { ...prev, output: cut((event.output ?? prev.output) + (event.outputDelta ?? '')) }
    case 'tool_call_ended': {
      if (!prev) { return }
      let output = ''
      const images: ToolDetail['images'] = []
      for (const part of Array.isArray(event.content) ? event.content : []) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          output = cut((output ? output + '\n' : '') + part.text)
        } else if (part?.type === 'image' && imageMime.test(part.mediaType) && typeof part.data === 'string' && part.data) {
          images.push('data:' + part.mediaType + ';base64,' + part.data)
        } else if (part?.type === 'image_ref' && imageMime.test(part.mediaType) && typeof part.imageId === 'string') {
          images.push(part)
        }
      }
      return { ...prev, output: output || prev.output, images, exit: event.exitCode ?? undefined,
        activity: event.activity,
        changes: Array.isArray(event.fileChanges) ? event.fileChanges.filter(item => typeof item?.path === 'string') : undefined }
    }
  }
}

export function describeTool(detail: ToolDetail, cwd: string): Omit<ToolSummary, 'pictures'> & { pictures: Picture[] } {
  // Older gateways and in-flight commands have no normalized summary yet.
  const summary = detail.activity ?? legacySummary({ ...detail, images: detail.images.filter(src => typeof src === 'string') }, cwd)
  return { ...summary, pictures: detail.images.length
    ? detail.images.map(src => typeof src === 'string' ? { src } : { ticket: src }) : summary.pictures }
}

// The installed Gateway echoes the UUID on errors and session + path on success.
// A failed inline read must never fail a prompt or close the workspace viewer.
const pending = new Set<string>()
export const isPreviewError = (id?: string) => !!id && pending.has(id)
export function readPreview(sessionId: string, path: string, image: boolean, receive: (value: string, truncated?: boolean) => void,
  ticket?: Ticket, progress?: (percent: number) => void) {
  const controller = new AbortController()
  const { signal } = controller
  const requestId = crypto.randomUUID()
  pending.add(requestId)
  const timer = window.setTimeout(() => finish(''), 30000)
  const load = async (file: GatewayWorkspaceFile & { downloadRevision: string }) => {
    window.clearTimeout(timer)
    if (!imageMime.test(file.mime) || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 20 * 1024 * 1024) {
      finish('')
      return
    }
    const bytes = new Uint8Array(file.size)
    let offset = 0
    try {
      for await (const part of streamWorkspaceDownload(sessionId, file, signal, 0, undefined, true, true)) {
        bytes.set(part, offset)
        offset += part.length
        progress?.(Math.floor(offset / file.size * 100))
      }
      if (!signal.aborted) {
        const reader = new FileReader()
        reader.onload = () => finish(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => finish('')
        reader.readAsDataURL(new Blob([bytes], { type: file.mime }))
      }
    } catch { finish('') }
  }
  const unsubscribe = subscribeGatewayMessages(msg => {
    if (msg.type === 'error' && msg.requestId === requestId) { finish(''); return }
    if (!('sessionId' in msg) || msg.sessionId !== sessionId) { return }
    if (image && !ticket && msg.type === 'workspace/read/result' && msg.relativePath === path &&
      (!msg.requestId || msg.requestId === requestId)) {
      if (msg.downloadRevision) {
        unsubscribe()
        void load({ ...msg, downloadRevision: msg.downloadRevision })
        return
      }
      finish(!imageMime.test(msg.mime) ? '' : msg.base64 ? 'data:' + msg.mime + ';base64,' + msg.base64
        : msg.mime === 'image/svg+xml' && msg.text ? 'data:image/svg+xml,' + encodeURIComponent(msg.text) : '')
    } else if (!image && msg.type === 'git/diff/result' && msg.path === path) {
      finish(msg.diff, msg.truncated)
    }
  })
  function cancel() {
    controller.abort()
    window.clearTimeout(timer)
    unsubscribe()
    queueMicrotask(() => pending.delete(requestId))
  }
  function finish(value: string, truncated?: boolean) {
    if (signal.aborted) { return }
    cancel()
    receive(value, truncated)
  }
  try {
    if (ticket) {
      void load({ imageId: ticket.imageId, downloadRevision: ticket.imageId, name: '', relativePath: '',
        size: ticket.size, mime: ticket.mediaType })
    } else if (image) {
      sendGatewayCommand({ type: 'workspace/read', sessionId, path, requestId, previewImage: 1 })
    } else { sendGatewayCommand({ type: 'git/diff', sessionId, path, requestId }) }
  } catch { finish('') }
  return cancel
}
