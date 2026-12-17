// A live session owns its draft and all asynchronous work created from it.
// Keep File objects in memory only, scoped to this GatewayPanel instance.
export type PendingPrompt = { id: string; row: string; text: string }

export type Composer = {
  text: string
  files: File[]
  upload?: AbortController
  progress?: string
  failure?: string
  pending?: PendingPrompt
  unconfirmed?: boolean
  guided?: boolean
}

const empty: Composer = { text: '', files: [] }

export const composerStatus = (state: Composer | undefined) =>
  state?.upload ? 'uploading' : state?.failure || state?.unconfirmed ? 'attention'
    : state?.pending ? 'confirming' : state?.files.length || state?.text ? 'draft' : undefined

export class SessionComposers {
  private states = new Map<string, Composer>()
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  snapshot = () => this.states
  get = (id: string) => this.states.get(id) ?? empty

  private publish(next: Map<string, Composer>) {
    this.states = next
    this.listeners.forEach(listener => listener())
  }

  update(id: string, patch: Partial<Composer>) {
    if (!id) { return }
    const next = new Map(this.states)
    next.set(id, { ...this.get(id), ...patch })
    this.publish(next)
  }

  restore(id: string) {
    const { pending, text } = this.get(id)
    if (!pending) { return }
    this.update(id, {
      pending: undefined, guided: false, unconfirmed: true,
      text: text ? pending.text + '\n\n' + text : pending.text,
    })
    return pending.row
  }

  // Only the explicitly requested reattachment of the same conversation
  // can inherit a draft. Never continue an interrupted upload on a new ID.
  reattach(previous: string, id: string) {
    const current = this.states.get(previous)
    if (!current || previous === id || this.states.has(id)) { return }
    const next = new Map(this.states)
    next.delete(previous)
    next.set(id, {
      ...current, guided: false, progress: undefined, upload: undefined,
      unconfirmed: current.unconfirmed || !!current.upload,
    })
    this.publish(next)
    current.upload?.abort()
  }

  close(id: string) {
    const current = this.states.get(id)
    if (!current) { return }
    const next = new Map(this.states)
    next.delete(id)
    this.publish(next)
    current.upload?.abort()
  }

  clear() {
    const previous = this.states
    this.states = new Map()
    previous.forEach(state => state.upload?.abort())
  }
}
