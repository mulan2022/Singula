import {
  embeddingPeer, sendGatewayCommand, subscribeGatewayMessages,
} from '../code/gatewayClient.js'
export type Library = { peer: string; library: string }
type Action = 'begin' | 'check' | 'put' | 'finish' | 'query' | 'drop'
export const recallRequest = (
  { peer, library }: Library, action: Action, data: object, signal: AbortSignal,
) => new Promise<unknown>((resolve, reject) => {
  signal.throwIfAborted()
  if (!peer || peer !== embeddingPeer()) { throw new Error('Gateway disconnected') }
  const requestId = crypto.randomUUID()
  const cleanup = () => {
    clearTimeout(timer)
    unsubscribe()
    signal.removeEventListener('abort', cancel)
  }
  const cancel = () => {
    cleanup()
    if (peer === embeddingPeer()) {
      try { sendGatewayCommand({ type: 'embedding/cancel', requestId }) } catch { /* Disconnected. */ }
    }
    reject(new Error('Embedding cancelled'))
  }
  const timer = window.setTimeout(cancel, action === 'query' ? 3500 : action === 'begin' || action === 'put' ? 155_000 : 12_000)
  const unsubscribe = subscribeGatewayMessages(message => {
    if (message.type === 'gateway/close' || peer !== embeddingPeer()) { cancel(); return }
    if (!('requestId' in message) || message.requestId !== requestId) { return }
    cleanup()
    if (message.type === 'recall/result' && message.result) { resolve(message.result) }
    else { reject(new Error('Recall unavailable')) }
  })
  signal.addEventListener('abort', cancel, { once: true })
  try { sendGatewayCommand({ type: 'recall/request', requestId, library, action, data }) }
  catch { cancel() }
})

export const jpegPreview = async (blob: Blob) => {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) { throw new Error('Canvas unavailable') }
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.86).split(',')[1]
  } finally { bitmap.close() }
}
