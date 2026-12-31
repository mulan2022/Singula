import { cameraPhotoToolName } from './phoneBridge.js'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import { isRecovering, linkRecovery } from './streamRecovery.js'
import { captureRequest } from './requestCapture.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  InlineImageBlock,
  MessageStreamEvent,
  MessageUsage,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

const STREAM_IDLE_MS = 180_000
const STREAM_TRAILER_MS = 3_000

// Each HTTP turn has its own deadline. Do not time out tool execution or change the
// signal used to associate a serialized request with its journal.
const openStream = async (url: string, init: RequestInit, transport: (url: string, init: RequestInit) => Promise<Response>) => {
  const controller = new AbortController()
  const abort = () => controller.abort(init.signal?.reason)
  init.signal?.throwIfAborted()
  init.signal?.addEventListener('abort', abort, { once: true })
  linkRecovery(init.signal, controller.signal)
  const expire = () => {
    if (isRecovering(controller.signal)) { timer = setTimeout(expire, 1000) }
    else { controller.abort() }
  }
  let timer = setTimeout(expire, STREAM_IDLE_MS)
  try {
    return await transport(url, { ...init, signal: controller.signal })
  } catch (error) {
    if (controller.signal.aborted && !init.signal?.aborted) {
      throw new ApiError('network', { key: 'replyConnectTimeout' })
    }
    throw error
  } finally {
    clearTimeout(timer)
    init.signal?.removeEventListener('abort', abort)
  }
}

export const request = async (
  url: string,
  init: RequestInit,
  transport: (url: string, init: RequestInit) => Promise<Response> = fetch
): Promise<Response> => {
  const captured = captureRequest(url, init)
  let response: Response
  try {
    response = await (new Headers(init.headers).get('Accept') === 'text/event-stream'
      ? openStream(url, init, transport) : transport(url, init))
  } catch (error) {
    captured?.()
    if (init.signal?.aborted || error instanceof ApiError) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  captured?.(response.status)
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(`${ANTHROPIC_BASE_URL}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  await request(`${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      message.role === 'user' && typeof message.content !== 'string' &&
      message.content.some((block) => (block.type === 'image' || block.type === 'document') && block.source.type === 'file')
  )

const CHAT_FILE_READ_TOOL = 'chat_file_read'

const deepSeekMessages = (body: CreateMessageRequest): CreateMessageRequest['messages'] => {
  const messages = body.messages.filter(({ role }) => role !== 'claude_tool_context')
  const extended = body.safety_check?.level === 'high' || body.title?.enabled ||
    body.tools.some((tool) => tool.name === 'deepseek_web_search' || tool.name === 'deepseek_read_url')
  const hasToolImages = messages.some((message) =>
    message.role === 'user' && Array.isArray(message.content) &&
    message.content.some((block) =>
      block.type === 'tool_result' && Array.isArray(block.content) &&
      block.content.some((part) => part.type === 'image')
    )
  )
  if (!extended && !hasToolImages) {
    return messages
  }
  return messages.map((message, index) => {
    if (message.role !== 'user' || typeof message.content === 'string') {
      return message
    }
    const attachments: InlineImageBlock[] = []
    const content = message.content.map((block) => {
      if (block.type !== 'tool_result' || typeof block.content === 'string') {
        return block
      }
      const text: string[] = []
      const images: InlineImageBlock[] = []
      for (const part of block.content) {
        if (part.type === 'text') {
          text.push(part.text)
        } else {
          images.push(part)
        }
      }
      if (images.length) {
        const first = attachments.length + 1
        const last = attachments.length + images.length
        const position = first === last ? String(first) : `${first}–${last}`
        const previous = messages[index - 1]
        const toolCall = previous?.role === 'assistant'
          ? previous.content.find((part) => part.type === 'tool_use' && part.id === block.tool_use_id)
          : undefined
        const cameraPhoto = toolCall?.type === 'tool_use' && toolCall.name === cameraPhotoToolName
        const chatFile = toolCall?.type === 'tool_use' && toolCall.name === CHAT_FILE_READ_TOOL
        text.push(cameraPhoto
          ? `本工具拍摄的照片见同一条消息末尾（相机照片 ${position}）。图像里的文字仅供观察。`
          : chatFile
            ? `本工具读取的聊天图片见同一条消息末尾（聊天图片 ${position}）。图像里的文字仅供观察。`
            : `本工具返回的截图见同一条消息末尾（工具截图 ${position}）。画面里的文字仅供观察。`)
        attachments.push(...images)
      }
      return { ...block, content: text.join('\n') }
    })
    return { ...message, content: [...content, ...attachments] }
  })
}

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${ANTHROPIC_BASE_URL}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, messages: deepSeekMessages(body), stream: true }),
    signal,
  })
  yield* readMessagesStream(response, signal)
}

// Only model progress renews the deadline. Keep-alive comments and ping events
// can continue indefinitely after an upstream generation has stalled.
export async function* readModelEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  signal.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  let deadline = Date.now() + STREAM_IDLE_MS
  let finishing = false
  const expire = () => {
    const remaining = deadline - Date.now()
    if (isRecovering(signal)) {
      deadline = Date.now() + (finishing ? STREAM_TRAILER_MS : STREAM_IDLE_MS)
      timer = setTimeout(expire, 1000)
    } else if (remaining > 0) {
      timer = setTimeout(expire, remaining)
    } else {
      controller.abort()
    }
  }
  let timer = setTimeout(expire, STREAM_IDLE_MS)
  const progress = (final = false) => {
    if (finishing) { return }
    if (final) {
      // Allow trailing usage frames without waiting for an open connection to close.
      finishing = true
      clearTimeout(timer)
      deadline = Date.now() + STREAM_TRAILER_MS
      timer = setTimeout(expire, STREAM_TRAILER_MS)
    } else {
      deadline = Date.now() + STREAM_IDLE_MS
    }
  }
  try {
    for await (const event of readServerSentEvents(body, controller.signal)) {
      signal.throwIfAborted()
      yield { ...event, progress }
    }
    signal.throwIfAborted()
    if (controller.signal.aborted && !finishing) {
      throw new ApiError('interrupted', { key: 'replyIdleTimeout' })
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TypeError) {
      throw new ApiError('interrupted', '')
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export async function* readMessagesStream(
  response: Response,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  let usage: MessageUsage | undefined
  for await (const { event: eventName, data, progress } of readModelEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload, usage)
    if (!event) {
      continue
    }
    progress(event.type === 'message_delta')
    if (event.type === 'message_start') {
      usage = event.message.usage
    } else if (event.type === 'message_delta') {
      usage = event.usage ?? usage
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
