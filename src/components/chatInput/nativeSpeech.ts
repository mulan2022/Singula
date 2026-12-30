import type { TranslationKey } from '../../i18n/index.js'
import { ApiError } from '../../services/api/client.js'
import { transcribe } from '../../services/api/speech.js'
import { getProviderKey, useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'

export type SpeechEvent = { id: string; action: string; text?: string }

const errors: Record<string, TranslationKey> = {
  missingKey: 'voiceCloudMissingKey',
  denied: 'voiceInputPermissionDenied',
  microphone: 'voiceInputRecordingFailed',
  busy: 'voiceSystemBusy',
  network: 'voiceSystemNetwork',
  unavailable: 'voiceSystemUnavailable',
  timeout: 'voiceSystemTimeout',
  language: 'voiceSystemLanguage',
  empty: 'voiceInputEmpty',
  short: 'voiceInputHoldLonger',
}

export const voiceCloudKey = () => getProviderKey(useSettings.getState(), 'deepseek').trim()

export const readNativeAudio = async (token: string | undefined, signal: AbortSignal) => {
  if (!token || !/^[a-f0-9-]{36}$/i.test(token)) { throw new Error('Invalid recording token') }
  const response = await fetch('/_voice_audio/' + token, { signal, cache: 'no-store' })
  if (!response.ok) { throw new Error('Recording unavailable') }
  return response.blob()
}

const cloudError = (error: unknown): TranslationKey => {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) { return 'voiceCloudAuth' }
    if (error.status === 402) { return 'voiceCloudBalance' }
    if (error.status === 429) { return 'voiceCloudBusy' }
    if (error.kind === 'network') { return 'voiceCloudNetwork' }
  }
  return 'voiceInputFailed'
}

export const transcribeRecording = async (
  key: string,
  readAudio: (signal: AbortSignal) => Promise<Blob | null>,
  controller: AbortController
) => {
  if (!key) { showToast({ key: 'voiceCloudMissingKey', type: 'error' }); return }
  const { signal } = controller
  let timedOut = false
  const timer = window.setTimeout(() => { timedOut = true; controller.abort() }, 90_000)
  let reading = true
  try {
    const audio = await readAudio(signal)
    if (signal.aborted) { return }
    reading = false
    const text = audio?.size ? (await transcribe(key, audio, signal)).trim() : ''
    if (signal.aborted) { return }
    if (text) { return text }
    showToast({ key: 'voiceInputEmpty' })
  } catch (error) {
    if (!signal.aborted) {
      showToast({ key: reading ? 'voiceInputReadFailed' : cloudError(error), type: 'error' })
    }
  } finally {
    window.clearTimeout(timer)
    if (timedOut) { showToast({ key: 'voiceCloudNetwork', type: 'error' }) }
  }
  return undefined
}

export const acceptNativeSpeech = ({ action, text }: SpeechEvent, onText: (value: string) => void) => {
  if (action === 'cancel') { return }
  if (action === 'result') {
    if (text?.trim()) { onText(text.trim()) }
    else { showToast({ key: 'voiceInputEmpty' }) }
    return
  }
  showToast({ key: errors[action] ?? 'voiceSystemFailed', type: 'error' })
}
