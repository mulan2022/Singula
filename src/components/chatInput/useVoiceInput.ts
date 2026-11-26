import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslationMessage } from '../../i18n/index.js'
import { transcribe } from '../../services/api/speech.js'
import { readNativeRecording } from '../../services/speech/nativeRecording.js'
import { startRecording, type Recording } from '../../services/speech/recorder.js'
import { getProviderKey, useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'

export type VoiceInputStatus = 'idle' | 'starting' | 'recording' | 'transcribing'

/**
 * 录音依赖 getUserMedia，只在安全上下文可用（HTTPS、localhost、file://）。
 * 普通 HTTP 页面上直接禁用入口，避免点击后必然失败。
 */
const AVAILABLE = typeof window === 'undefined' || window.isSecureContext

const describeRecordingError = (error: unknown): TranslationMessage => {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return { key: 'voiceInputPermissionDenied' }
    }
    if (error.name === 'NotFoundError') {
      return { key: 'voiceInputNoDevice' }
    }
  }
  return { key: 'voiceInputRecordingFailed' }
}

/**
 * 语音输入（oneshot）：点击开始录音，再次点击结束并转写，结果交给 onText 填入输入框。
 * 转写中再次点击取消。录满 120 秒自动结束。
 */
export const useVoiceInput = (onText: (text: string) => void) => {
  const [status, setStatus] = useState<VoiceInputStatus>('idle')
  /** 本次录音已录秒数，只在录音中递增 */
  const [seconds, setSeconds] = useState(0)
  const recordingRef = useRef<{ recording: Recording; key: string } | null>(null)
  const nativeRun = useRef<{ id: string; key: string } | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const operationRef = useRef(0)
  const statusRef = useRef<VoiceInputStatus>('idle')
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next
    setStatus(next)
  }, [])

  const cancelOperation = useCallback(() => {
    operationRef.current++
    const native = nativeRun.current
    nativeRun.current = null
    if (native) { window.AndroidVoiceRecording?.cancel(native.id) }
    recordingRef.current?.recording.cancel()
    recordingRef.current = null
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])

  const cancel = useCallback(() => {
    cancelOperation()
    updateStatus('idle')
  }, [cancelOperation, updateStatus])

  const submitRecording = useCallback(async (
    key: string,
    readAudio: (signal: AbortSignal) => Promise<Blob | null>
  ) => {
    const operation = operationRef.current
    const controller = new AbortController()
    controllerRef.current = controller
    updateStatus('transcribing')
    try {
      const audio = await readAudio(controller.signal)
      if (operationRef.current !== operation) {
        return
      }
      if (!audio) {
        showToast({ key: 'voiceInputEmpty' })
        return
      }
      const text = await transcribe(key, audio, controller.signal)
      if (controller.signal.aborted || operationRef.current !== operation) {
        return
      }
      if (text.trim()) {
        onTextRef.current(text.trim())
      } else {
        showToast({ key: 'voiceInputEmpty' })
      }
    } catch {
      if (operationRef.current === operation && !controller.signal.aborted) {
        showToast({ key: 'voiceInputFailed' })
      }
    } finally {
      if (operationRef.current === operation) {
        controllerRef.current = null
        updateStatus('idle')
      }
    }
  }, [updateStatus])

  const finish = useCallback(() => {
    const native = nativeRun.current
    if (native) {
      updateStatus('transcribing')
      window.AndroidVoiceRecording?.finish(native.id)
      return
    }
    const current = recordingRef.current
    if (!current) { return }
    recordingRef.current = null
    void submitRecording(current.key, async () => {
      try {
        return await current.recording.stop()
      } finally {
        current.recording.cancel()
      }
    })
  }, [submitRecording, updateStatus])

  const start = useCallback(async () => {
    const native = window.AndroidVoiceRecording
    if ((!native && !AVAILABLE) || statusRef.current !== 'idle') { return false }
    const key = getProviderKey(useSettings.getState(), 'deepseek')
    if (!key) { return false }
    const operation = ++operationRef.current
    updateStatus('starting')
    if (native) {
      const id = crypto.randomUUID()
      nativeRun.current = { id, key }
      native.start(id)
      return true
    }
    try {
      const recording = await startRecording(() => {
        if (operationRef.current === operation) {
          showToast({ key: 'voiceInputLimitReached' })
          void finish()
        }
      })
      if (operationRef.current !== operation) {
        recording.cancel()
        return false
      }
      recordingRef.current = { recording, key }
      updateStatus('recording')
      return true
    } catch (error) {
      if (operationRef.current === operation) {
        updateStatus('idle')
        showToast(describeRecordingError(error))
      }
      return false
    }
  }, [finish, updateStatus])

  const toggle = useCallback(() => {
    if (statusRef.current === 'idle') {
      void start()
    } else if (statusRef.current === 'recording') {
      void finish()
    } else {
      cancel()
    }
  }, [start, finish, cancel])

  useEffect(() => {
    const onNativeRecording = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; action: string }>).detail
      const run = nativeRun.current
      if (!run || run.id !== detail?.id) { return }
      const { action } = detail
      if (action === 'recording') {
        updateStatus('recording')
        return
      }
      if (action === 'limit') {
        showToast({ key: 'voiceInputLimitReached' })
        return
      }
      nativeRun.current = null
      if (action === 'audio') {
        void submitRecording(run.key, async (signal) => {
          try {
            return await readNativeRecording(run.id, signal)
          } finally {
            window.AndroidVoiceRecording?.cancel(run.id)
          }
        })
      } else {
        updateStatus('idle')
        if (action === 'denied') { showToast({ key: 'voiceInputPermissionDenied' }) }
        if (action === 'empty') { showToast({ key: 'voiceInputEmpty' }) }
        if (action === 'failed') { showToast({ key: 'voiceInputRecordingFailed' }) }
      }
    }
    window.addEventListener('android-composer-voice', onNativeRecording)
    return () => window.removeEventListener('android-composer-voice', onNativeRecording)
  }, [submitRecording, updateStatus])

  useEffect(() => {
    if (status !== 'recording') {
      return
    }
    const startedAt = Date.now()
    setSeconds(0)
    // 半秒刷新一次，让显示的秒数与实际录音时长保持一致
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 500)
    return () => clearInterval(timer)
  }, [status])

  useEffect(() => cancelOperation, [cancelOperation])

  /** 当前录音的频谱分析节点，未录音时为 null */
  const getAnalyser = useCallback(() => recordingRef.current?.recording.analyser ?? null, [])

  const native = typeof window !== 'undefined' && !!window.AndroidVoiceRecording
  return { status, seconds, getAnalyser, toggle, cancel, native, available: native || AVAILABLE }
}
