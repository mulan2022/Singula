import { useLayoutEffect, useRef } from 'react'
import { showToast, useToast } from './toastState.js'

declare global {
  interface Window {
    singulaBack?: () => 'background' | 'handled'
  }
}

// A gesture belongs to one layer. Changes to its content must not reorder it.
const layers = new Set<() => void>()

export const useAndroidBackLayer = (open: boolean, back: () => void) => {
  const handler = useRef(back)
  handler.current = back
  useLayoutEffect(() => {
    if (!open) { return }
    const run = () => handler.current()
    layers.add(run)
    return () => { layers.delete(run) }
  }, [open])
}

export const bindAndroidBack = (backFromChat: () => boolean) => {
  const clearHint = () => {
    const { message } = useToast.getState()
    if (typeof message === 'object' && message?.key === 'backAgainToBackground') {
      useToast.setState({ message: null })
      return true
    }
    return false
  }
  window.singulaBack = () => {
    const top = Array.from(layers).at(-1)
    if (top) {
      clearHint()
      top()
      return 'handled'
    }
    if (backFromChat()) {
      clearHint()
      return 'handled'
    }
    // The second gesture counts only while the home screen hint is visible.
    if (clearHint()) { return 'background' }
    showToast({ key: 'backAgainToBackground' })
    return 'handled'
  }
  document.addEventListener('click', clearHint, true)
  document.addEventListener('input', clearHint, true)
  document.addEventListener('visibilitychange', clearHint)
  return () => {
    delete window.singulaBack
    document.removeEventListener('click', clearHint, true)
    document.removeEventListener('input', clearHint, true)
    document.removeEventListener('visibilitychange', clearHint)
  }
}
