import { translate } from '../../i18n/index.js'
import { base64 } from './historyNative.js'

declare global {
  interface Window {
    AndroidHtmlPlayer?: {
      begin(token: string, size: number): string
      append(token: string, ticket: string, bytes: string): boolean
      launch(token: string, ticket: string, document: string, labels: string): boolean
      cancel(token: string, ticket: string): void
    }
  }
}

export const isHtmlFile = (name: string) => /\.html?$/i.test(name)

export async function playHtml(folder: string, file: { id: string; name: string; size: number },
  read: (start: number, end: number) => Promise<Uint8Array>, signal: AbortSignal) {
  const player = window.AndroidHtmlPlayer
  const token = window.__singulaHistory
  if (!player || !token || !isHtmlFile(file.name)) { throw Error('HTML player unavailable') }
  const ticket = player.begin(token, file.size)
  if (!ticket) { throw Error('Could not prepare HTML') }
  try {
    // Transfer the original document, including scripts and bytes outside the static preview.
    const chunk = 96 * 1024
    for (let start = 0; start < file.size; start += 8 * chunk) {
      const bytes = await read(start, Math.min(file.size, start + 8 * chunk))
      signal.throwIfAborted()
      for (let i = 0; i < bytes.length; i += chunk) {
        if (!player.append(token, ticket, base64(bytes.subarray(i, i + chunk)))) {
          throw Error('Incomplete HTML')
        }
      }
    }
    const labels = {
      name: file.name, back: translate('close'), restart: translate('readerRestart'),
      full: translate('readerFullscreen'), exitFull: translate('readerExitFull'), error: translate('readerRunError'),
    }
    if (!player.launch(token, ticket, JSON.stringify([folder, file.id]), JSON.stringify(labels))) {
      throw Error('Cannot launch HTML')
    }
  } catch (error) {
    player.cancel(token, ticket)
    throw error
  }
}
