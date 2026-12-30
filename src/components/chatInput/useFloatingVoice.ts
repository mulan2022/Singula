import { useEffect, useRef } from 'react'
import { useChatStore } from '../../services/chat/store.js'
import { acceptNativeSpeech, readNativeAudio, transcribeRecording, voiceCloudKey, type SpeechEvent } from './nativeSpeech.js'

/** Android delivers text or a one-use recording token only after release. */
export const useFloatingVoice = (enabled: boolean, onText: (text: string) => void) => {
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  useEffect(() => {
    if (!enabled) { return }
    let active: { id: string; key: string; controller?: AbortController } | undefined
    const report = (id: string, status: string, cloudConfigured = false) =>
      window.AndroidFloatingChat?.voiceState?.(id, status, cloudConfigured)
    const clear = () => {
      active?.controller?.abort()
      if (active) { report(active.id, 'idle') }
      active = undefined
    }
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<SpeechEvent>).detail
      if (!detail?.id) { return }
      const { action, id } = detail
      if (action === 'start') {
        if (active?.id === id) { return }
        if (active || useChatStore.getState().importingHistory) {
          report(id, 'rejected')
          return
        }
        active = { id, key: voiceCloudKey() }
        report(id, 'starting', !!active.key)
      } else if (active?.id === id) {
        if (action === 'cancel') { clear(); return }
        if (active.controller) { return }
        if (action === 'audio') {
          const hold = active
          const controller = new AbortController()
          hold.controller = controller
          void transcribeRecording(hold.key, signal => readNativeAudio(detail.text, signal), controller)
            .then(text => {
              if (active !== hold) { return }
              clear()
              if (text) { onTextRef.current(text) }
            })
          return
        }
        active = undefined
        acceptNativeSpeech(detail, onTextRef.current)
      }
    }
    const unsubscribe = useChatStore.subscribe((state, previous) => {
      if (state.importingHistory || state.activeId !== previous.activeId ||
          state.activeFolderId !== previous.activeFolderId) { clear() }
    })
    window.addEventListener('android-floating-voice', handle)
    return () => {
      window.removeEventListener('android-floating-voice', handle)
      unsubscribe()
      clear()
    }
  }, [enabled])
}
