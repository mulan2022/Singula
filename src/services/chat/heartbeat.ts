import { runScheduledHeartbeat } from './store.js'
import { bindDiarySchedule, runDiaryWake } from './diary.js'

type WakeEvent = Parameters<typeof runScheduledHeartbeat>[0] & { kind?: 'diary' }

export const bindAndroidHeartbeat = () => {
  bindDiarySchedule()
  const bridge = window.AndroidHeartbeat
  if (!bridge) {
    return
  }
  let current: { id: string; controller: AbortController } | undefined
  const check = () => {
    const event = JSON.parse(bridge.pending() || 'null') as WakeEvent | null
    if (current && event?.id === current.id) {
      return
    }
    current?.controller.abort()
    current = undefined
    if (!event) {
      return
    }
    const controller = new AbortController()
    current = { id: event.id, controller }
    const task = event.kind === 'diary'
      ? runDiaryWake(event.dueAt ?? event.at, controller.signal)
      : runScheduledHeartbeat(event, controller.signal)
    void task.then(({ state, text }) => {
      if (!controller.signal.aborted) {
        bridge.complete(event.id, state, text.slice(0, 4000))
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        bridge.complete(event.id, 'error', 'Heartbeat 无法执行')
      }
    })
  }
  window.addEventListener('android-heartbeat', check)
  check()
}
