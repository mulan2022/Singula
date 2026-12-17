import { imageReferenceLimit, isPinnedImage, type ImageGenerationSettings } from './imageProviders.js'
export * from './imageProviders.js'
import { providerTransport } from './providerTransport.js'
import { gatewayModelRequest } from './gatewayModelRequest.js'
import type { TranslationMessage } from '../../i18n/index.js'

export class ImageGenerationError extends Error {
  constructor(readonly reason: TranslationMessage) {
    super(reason.key)
  }
}

const imageType = (bytes: Uint8Array) => {
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
    return { type: 'image/png', extension: 'png' }
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return { type: 'image/jpeg', extension: 'jpg' }
  }
  const decoder = new TextDecoder()
  if (decoder.decode(bytes.subarray(0, 4)) === 'RIFF' && decoder.decode(bytes.subarray(8, 12)) === 'WEBP') {
    return { type: 'image/webp', extension: 'webp' }
  }
  return null
}

const referenceDataUrl = async (blob: Blob, signal: AbortSignal): Promise<string> => {
  const mime = imageType(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))?.type
  signal.throwIfAborted()
  if (!mime) { throw new Error('Reference images must be PNG, JPEG or WebP files.') }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => reader.abort()
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted || typeof reader.result !== 'string') {
        reject(signal.reason ?? new Error('The reference image could not be read.'))
      } else {
        resolve(reader.result)
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    reader.readAsDataURL(blob.slice(0, blob.size, mime))
  })
}

const imageRequest = (settings: ImageGenerationSettings, prompt: string, references: string[]) => {
  const { provider, model } = settings
  switch (provider) {
    case 'gateway':
      if (!isPinnedImage(model)) { throw new ImageGenerationError({ key: 'imageGatewayMissing' }) }
      return { url: '/images/generations', payload: { model, prompt } }
    case 'qwen': {
      const host = settings.workspaceId
        ? `${settings.workspaceId}.${settings.region}.maas.aliyuncs.com`
        : 'cn-beijing.maas.qianwenaiapi.com'
      return {
        url: `https://${host}/api/v1/services/aigc/multimodal-generation/generation`,
        payload: {
          model,
          input: { messages: [{ role: 'user', content: [...references.map((image) => ({ image })), { text: prompt }] }] },
          parameters: { n: 1, response_format: 'b64_json' },
        },
      }
    }
    case 'gemini':
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        payload: { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } },
      }
    case 'seedream':
      return {
        url: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
        payload: {
          model, prompt, response_format: 'b64_json', sequential_image_generation: 'disabled',
          ...(references.length ? { image: references.length === 1 ? references[0] : references } : {}),
        },
      }
    case 'openai':
      return { url: 'https://api.openai.com/v1/images/generations', payload: { model, prompt, n: 1 } }
  }
}

// Provider messages can contain prompt fragments or signed URLs. Keep only the machine-readable code.
const qwenErrorCode = (value: unknown) => {
  if (!value || typeof value !== 'object') { return undefined }
  const { code, error } = value as { code?: unknown; error?: { code?: unknown } }
  const candidate = code ?? error?.code
  return typeof candidate === 'string' && /^[a-z][a-z0-9_.]{0,63}$/i.test(candidate) &&
    !/^(?:success|ok|eyJ)/i.test(candidate) ? candidate : undefined
}

const failedImageResponse = (status?: number, code?: string) => {
  const diagnostic = [status ? `HTTP ${status}` : undefined, code].filter(Boolean).join(' · ')
  const key = status === 401 || /^invalid_?api_?key$/i.test(code ?? '') ? 'imageFailureAuth'
    : status === 402 || /arrearage|insufficient.balance/i.test(code ?? '') ? 'imageFailureBalance'
      : status === 429 || /throttling|quota|ratelimit/i.test(code ?? '') ? 'imageFailureRate'
        : status === 403 || status === 404 || /access.?denied|model.?not.?found/i.test(code ?? '') ? 'imageFailureAccess'
          : status === 400 || status === 413 || /invalid.?parameter/i.test(code ?? '') ? 'imageFailureInput'
            : 'imageFailureRequest'
  return new ImageGenerationError({ key, params: { diagnostic } })
}

export const generateChatImage = async (
  settings: ImageGenerationSettings, prompt: string, signal: AbortSignal, references: Blob[] = []
) => {
  const { provider, apiKey } = settings
  if (references.length > imageReferenceLimit(provider)) {
    throw new Error('This image channel does not accept that many reference images.')
  }
  const mib = 1024 * 1024
  if (references.some((blob) => blob.size > 10 * mib) || references.reduce((bytes, blob) => bytes + blob.size, 0) > 12 * mib) {
    throw new Error('Reference images must be at most 10 MiB each and 12 MiB combined.')
  }
  const encodedReferences = await Promise.all(references.map((blob) => referenceDataUrl(blob, signal)))
  const { url, payload } = imageRequest(settings, prompt, encodedReferences)
  const timeout = AbortSignal.timeout(provider === 'gateway' ? 620_000 : 175_000)
  const checkAborted = () => {
    signal.throwIfAborted()
    if (timeout.aborted) { throw new ImageGenerationError({ key: 'imageFailureTimeout' }) }
  }
  const transport = provider === 'gateway' ? gatewayModelRequest : providerTransport
  const response = await transport(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(provider === 'gemini' ? { 'x-goog-api-key': apiKey } : { Authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, timeout]),
  }).catch((error: unknown) => {
    checkAborted()
    if (provider === 'gateway' && error instanceof Error) { throw error }
    const rejected = error instanceof Error && error.message === 'The Android API transport rejected the request.'
    throw new ImageGenerationError({ key: rejected ? 'imageFailureTransport' : 'imageFailureNetwork' })
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    checkAborted()
    if (response.status === 502 && body.trim() === 'Provider Connection Failed') {
      throw new ImageGenerationError({ key: 'imageFailureNetwork' })
    }
    let code: string | undefined
    if (provider === 'qwen') {
      try { code = qwenErrorCode(JSON.parse(body)) } catch { /* A gateway can return plain text. */ }
    }
    throw failedImageResponse(response.status, code)
  }
  const result = await response.json().catch(() => {
    checkAborted()
    throw new ImageGenerationError({ key: 'imageFailureImage' })
  }) as {
    data?: { b64_json?: string }[]
    choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[]
    candidates?: { content?: { parts?: { thought?: boolean; inlineData?: { data?: string } }[] } }[]
    output?: { choices?: { message?: { content?: { image?: string }[] } }[] }
  }
  const encoded = provider === 'qwen' ? result?.output?.choices?.[0]?.message?.content?.find((part) => part.image)?.image
    : provider === 'gemini' ? result?.candidates?.[0]?.content?.parts?.find((part) =>
      !part.thought && part.inlineData?.data)?.inlineData?.data
      : provider === 'gateway' && settings.model === 'antigravity/gemini-nano-banana-3'
        ? result?.choices?.[0]?.message?.images?.[0]?.image_url?.url
        : result?.data?.[0]?.b64_json
  if (typeof encoded !== 'string' || !encoded || encoded.length > 24 * 1024 * 1024) {
    const code = provider === 'qwen' ? qwenErrorCode(result) : undefined
    throw code ? failedImageResponse(undefined, code) : new ImageGenerationError({ key: 'imageFailureImage' })
  }
  let data: string
  try {
    data = atob(encoded.replace(/^data:image\/(?:png|jpe?g|webp);base64,/i, ''))
  } catch {
    throw new ImageGenerationError({ key: 'imageFailureImage' })
  }
  const bytes = Uint8Array.from(data, (char) => char.charCodeAt(0))
  const format = imageType(bytes)
  if (!format) { throw new ImageGenerationError({ key: 'imageFailureImage' }) }
  const { type, extension } = format
  return { blob: new Blob([bytes], { type }), extension }
}
