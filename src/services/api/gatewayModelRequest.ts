import { translate } from '../../i18n/index.js'
import { planModelBody } from '../../../gateway/src/model-delta.js'
import {
  gatewayDeltaCache, gatewayRoute, pairedGatewayReady, sendGatewayCommand, subscribeGatewayMessages, subscribeGatewayRoute,
} from '../code/gatewayClient.js'

// Reuse the live Code connection, including its authenticated direct link.
// A broken stream is never replayed: the upstream may already have billed it.
export const gatewayModelRequest = async (path: string, init: RequestInit): Promise<Response> => {
  const signal = init.signal
  signal?.throwIfAborted()
  const operation = path === '/models' && (init.method ?? 'GET') === 'GET' ? 'models'
    : path === '/chat/completions' && init.method === 'POST' ? 'chat'
      : path === '/images/generations' && init.method === 'POST' ? 'image' : undefined
  if (!operation) { throw new Error(translate('modelGatewayUnsupported')) }
  const key = new Headers(init.headers).get('authorization')?.match(/^Bearer (sk-local-[a-f0-9]{48})$/)?.[1]
  if (!key) { throw new Error(translate('modelGatewayKey')) }
  if (!pairedGatewayReady()) { throw new Error(translate('modelGatewayOffline')) }
  const body = operation === 'models' ? undefined : String(init.body ?? '')
  const encoder = new TextEncoder()
  const bytes = body ? encoder.encode(body) : undefined
  if (bytes && bytes.length > 20 * 1024 * 1024) {
    throw new Error(translate('modelGatewayTooLarge'))
  }
  const cache = gatewayDeltaCache()
  const plan = operation === 'chat' && cache && body && bytes ? await planModelBody(body, bytes, signal) : null
  signal?.throwIfAborted()
  if (!pairedGatewayReady() || cache !== gatewayDeltaCache()) {
    throw new Error(translate('modelGatewayOffline'))
  }
  const requestId = crypto.randomUUID()
  return new Promise<Response>((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let done = false
    let batches = 0
    const finish = (cancel = false) => {
      if (done) { return }
      done = true
      clearTimeout(timer)
      unsubscribe()
      offRoute()
      signal?.removeEventListener('abort', abort)
      if (cancel && pairedGatewayReady()) {
        try { sendGatewayCommand({ type: 'model/cancel', requestId }) } catch { /* Already closed. */ }
      }
    }
    const fail = (error: unknown, cancel = false) => {
      finish(cancel)
      if (controller) { controller.error(error) } else { reject(error) }
    }
    const abort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'), true)
    const offline = () => fail(new Error(translate('modelGatewayOffline')))
    const send = (ids?: string[]) => {
      if (done) { return }
      if (ids && (!plan || controller || ids.some(id => !plan.ids.has(id)) || batches >= 48)) {
        fail(new Error(translate('modelGatewayUnavailable')), true)
        return
      }
      try {
        if (plan && cache) {
          const needed = ids ?? Array.from(plan.ids).filter(id => !cache.known.has(id))
          const delta = plan.batch(needed)
          batches++
          sendGatewayCommand({ type: 'model/request', requestId, operation, key, delta })
        } else {
          sendGatewayCommand({ type: 'model/request', requestId, operation, key, body })
        }
      } catch { offline() }
    }
    const offRoute = subscribeGatewayRoute(() => { if (gatewayRoute() === 'offline') { offline() } })
    const timer = window.setTimeout(() => fail(new Error(translate('modelGatewayTimeout')), true),
      operation === 'models' ? 25_000 : 620_000)
    const unsubscribe = subscribeGatewayMessages((message) => {
      if (done) { return }
      if (message.type === 'gateway/close') { offline(); return }
      if (!('requestId' in message) || message.requestId !== requestId) { return }
      if (message.type === 'error') { fail(new Error(translate('modelGatewayUpgrade'))); return }
      if (message.type !== 'model/reply') { return }
      if (message.kind === 'missing') {
        // The gateway only requests missing blocks before dispatch. Never
        // retry a network failure or replay a partially received response.
        send(message.ids)
      } else if (message.kind === 'error') {
        const code = message.code
        fail(new Error(translate(operation === 'image' && code === 'invalid' ? 'modelGatewayUpgrade'
          : code === 'timeout' ? 'modelGatewayTimeout'
          : code === 'busy' ? 'modelGatewayBusy' : 'modelGatewayUnavailable')))
      } else if (message.kind === 'head' && !controller && ![204, 205, 304].includes(message.status)) {
        if (plan && cache && message.status < 400) {
          for (const id of plan.ids) {
            cache.known.delete(id)
            cache.known.add(id)
          }
          for (const id of cache.known) {
            if (cache.known.size <= 16384) { break }
            cache.known.delete(id)
          }
        }
        const stream = new ReadableStream<Uint8Array>({
          start(value) { controller = value },
          cancel() { finish(true) },
        })
        resolve(new Response(stream, {
          status: message.status, headers: { 'Content-Type': message.sse ? 'text/event-stream' : 'application/json' },
        }))
      } else if (message.kind === 'data' && controller) {
        controller.enqueue(encoder.encode(message.text))
      } else if (message.kind === 'end' && controller) {
        finish()
        controller.close()
      } else {
        fail(new Error(translate('modelGatewayUnavailable')), true)
      }
    })
    signal?.addEventListener('abort', abort, { once: true })
    send()
  })
}
