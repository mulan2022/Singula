// A chat can have concurrent requests. Associate recovery with its own signal,
// including the child signal used for the HTTP header deadline.
type Recovery = { count: number; notify?: (waiting: boolean) => void }
const states = new WeakMap<AbortSignal, Recovery>()
export const watchRecovery = (signal: AbortSignal, notify: (waiting: boolean) => void) => {
  states.set(signal, { count: 0, notify })
  return () => states.delete(signal)
}
export const linkRecovery = (parent: AbortSignal | null | undefined, child: AbortSignal) => {
  if (!parent) { return }
  const state = states.get(parent) ?? { count: 0 }
  states.set(parent, state)
  states.set(child, state)
}
export const isRecovering = (signal?: AbortSignal | null) => !!signal && !!states.get(signal)?.count
export function beginRecovery(signal?: AbortSignal | null) {
  const state = signal && states.get(signal)
  if (state && ++state.count === 1) { state.notify?.(true) }
  return () => {
    if (state && --state.count === 0) { state.notify?.(false) }
  }
}
