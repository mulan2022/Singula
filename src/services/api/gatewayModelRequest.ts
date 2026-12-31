import { translate } from '../../i18n/index.js'
import { planModelBody } from '../../../gateway/src/model-delta.js'
import {
  gatewayDeltaCache, gatewayRoute, modelGatewayPeer, pairedGatewayReady, sendGatewayCommand, subscribeGatewayMessages, subscribeGatewayRoute,
} from '../code/gatewayClient.js'
import { beginRecovery } from './streamRecovery.js'

const recoveryMs = 120_000

// A tool can finish while the link is down. Wait before sending its result
// for the first time. Once sent, only the cursor may cross a new connection.
function waitForPeer(peer: string, signal?: AbortSignal | null) {
  const clear = beginRecovery(signal)
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timer)
      off()
      signal?.removeEventListener('abort', abort)
      clear()
      if (error) { reject(error) } else { resolve() }
    }
    const abort = () => finish(signal?.reason)
    const timer = window.setTimeout(() => finish(Error(translate('modelReconnectTimeout'))), recoveryMs)
    const off = subscribeGatewayMessages(message => {
      if (message.type !== 'gateway/config/result') { return }
      finish(modelGatewayPeer() === peer && pairedGatewayReady() ? undefined : Error(translate('modelGatewayOffline')))
    })
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function cancelRequest(peer: string | undefined, requestId: string, resumeToken?: string) {
  const send = () => {
    if (!pairedGatewayReady() || modelGatewayPeer() !== peer) { return false }
    try { sendGatewayCommand({ type: 'model/cancel', requestId, resumeToken }); return true } catch { return false }
  }
  if (send() || !resumeToken || !peer || modelGatewayPeer() !== peer) { return }
  // Offline Stop must never reattach the stream or replay the prompt.
  const off = subscribeGatewayMessages(message => {
    if (message.type === 'gateway/config/result' && (modelGatewayPeer() !== peer || send())) {
      clearTimeout(timer)
      off()
    }
  })
  const timer = window.setTimeout(off, recoveryMs)
}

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
  const peer = modelGatewayPeer()
  if (!pairedGatewayReady() && peer && operation !== 'models') { await waitForPeer(peer, signal) }
  signal?.throwIfAborted()
  if (!pairedGatewayReady() || peer !== modelGatewayPeer()) { throw new Error(translate('modelGatewayOffline')) }
  const body = operation === 'models' ? undefined : String(init.body ?? '')
  const encoder = new TextEncoder()
  const bytes = body ? encoder.encode(body) : undefined
  if (bytes && bytes.length > 20 * 1024 * 1024) {
    throw new Error(translate('modelGatewayTooLarge'))
  }
  const plan = operation === 'chat' && gatewayDeltaCache() && body && bytes ? await planModelBody(body, bytes, signal) : null
  signal?.throwIfAborted()
  if (!pairedGatewayReady() && peer && operation !== 'models') { await waitForPeer(peer, signal) }
  signal?.throwIfAborted()
  if (!pairedGatewayReady() || peer !== modelGatewayPeer()) {
    throw new Error(translate('modelGatewayOffline'))
  }
  const cache = gatewayDeltaCache()
  const resumeToken = peer && operation !== 'models' && cache?.resume ? crypto.randomUUID() : undefined
  const requestId = crypto.randomUUID()
  return new Promise<Response>((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let done = false
    let batches = 0
    let after = 0
    let recovery: { clear: () => void; timer: number } | undefined
    const recovered = () => {
      if (recovery) {
        clearTimeout(recovery.timer)
        recovery.clear()
        recovery = undefined
      }
    }
    const finish = (cancel = false) => {
      if (done) { return }
      done = true
      recovered()
      clearTimeout(timer)
      unsubscribe()
      offRoute()
      signal?.removeEventListener('abort', abort)
      if (cancel) { cancelRequest(peer, requestId, resumeToken) }
    }
    const fail = (error: unknown, cancel = false) => {
      finish(cancel)
      if (controller) { controller.error(error) } else { reject(error) }
    }
    const abort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'), true)
    const offline = () => {
      if (done) { return }
      if (!resumeToken || !peer || peer !== modelGatewayPeer()) { fail(Error(translate('modelGatewayOffline'))); return }
      recovery ??= {
        clear: beginRecovery(signal),
        timer: window.setTimeout(() => fail(Error(translate('modelReconnectTimeout')), true), recoveryMs),
      }
    }
    const cursor = (type: 'model/resume' | 'model/ack') => {
      if (!resumeToken || !pairedGatewayReady() || peer !== modelGatewayPeer()) { return }
      try { sendGatewayCommand({ type, requestId, resumeToken, after }) } catch { offline() }
    }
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
          sendGatewayCommand({ type: 'model/request', requestId, operation, key, delta, resumeToken })
        } else {
          sendGatewayCommand({ type: 'model/request', requestId, operation, key, body, resumeToken })
        }
      } catch { offline() }
    }
    const offRoute = subscribeGatewayRoute(() => { if (gatewayRoute() === 'offline') { offline() } })
    const timer = window.setTimeout(() => fail(new Error(translate('modelGatewayTimeout')), true),
      operation === 'models' ? 25_000 : 620_000)
    const unsubscribe = subscribeGatewayMessages((message) => {
      if (done) { return }
      if (message.type === 'gateway/close') { offline(); return }
      if (message.type === 'gateway/config/result' && recovery) {
        if (peer !== modelGatewayPeer() || !gatewayDeltaCache()?.resume) { fail(Error(translate('modelResumeExpired'))) }
        else { cursor('model/resume') }
        return
      }
      if (!('requestId' in message) || message.requestId !== requestId) { return }
      if (message.type === 'error') { fail(new Error(translate('modelGatewayUpgrade'))); return }
      if (message.type !== 'model/reply') { return }
      if (message.kind === 'resumed') { recovered(); return }
      if (resumeToken && message.seq !== undefined) {
        if (message.seq <= after) { return }
        if (message.seq !== after + 1) {
          if (!recovery) { offline(); cursor('model/resume') }
          return
        }
        after = message.seq
        if (after % 8 === 0 || message.kind === 'end' || message.kind === 'error') { cursor('model/ack') }
      }
      if (message.kind === 'missing') {
        // The gateway only requests missing blocks before dispatch. Never
        // retry a network failure or replay a partially received response.
        send(message.ids)
      } else if (message.kind === 'error') {
        const code = message.code
        fail(new Error(translate(operation === 'image' && code === 'invalid' ? 'modelGatewayUpgrade'
          : code === 'expired' ? 'modelResumeExpired'
          : code === 'buffer_full' ? 'modelResumeFull'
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
