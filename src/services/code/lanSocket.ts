// The native side can only reach a paired host on its own Wi-Fi subnet.
// This carries the same protected-channel frames as the public WebSocket.
declare global {
  interface Window {
    AndroidGatewayLan?: {
      discover(id: string, token: string): void
      write(id: string, binary: boolean, data: string): boolean
      buffered(id: string): number
      close(id: string): void
    }
  }
}

export class LanSocket {
  readonly id = crypto.randomUUID()
  readyState: number = WebSocket.CONNECTING
  binaryType = 'arraybuffer'
  get bufferedAmount() { return window.AndroidGatewayLan?.buffered(this.id) ?? 0 }
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: (() => void) | null = null

  constructor(token: string) {
    window.addEventListener('singula-lan', this.receive)
    try { window.AndroidGatewayLan?.discover(this.id, token) }
    catch { queueMicrotask(() => this.close()) }
  }

  private receive = (event: Event) => {
    const [id, kind, value] = (event as CustomEvent).detail
    if (id !== this.id) { return }
    if (kind === 'open') {
      this.readyState = WebSocket.OPEN
      this.onopen?.()
    } else if (kind === 'close') {
      this.close()
    } else if (this.readyState === WebSocket.OPEN) {
      const raw = atob(value)
      const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
      const data = kind === 'binary' ? bytes.buffer : new TextDecoder().decode(bytes)
      this.onmessage?.(new MessageEvent('message', { data }))
    }
  }

  send(data: string | ArrayBuffer) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
    let raw = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    if (!window.AndroidGatewayLan?.write(this.id, typeof data !== 'string', btoa(raw))) {
      this.close()
      throw new Error('LAN socket closed')
    }
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WebSocket.CLOSED) { return }
    this.readyState = WebSocket.CLOSED
    window.removeEventListener('singula-lan', this.receive)
    try { window.AndroidGatewayLan?.close(this.id) } catch { /* WebView destroyed */ }
    this.onclose?.(new CloseEvent('close', { code, reason }))
  }
}
