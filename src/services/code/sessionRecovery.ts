// A revision belongs to a single Gateway session, not to the currently selected view.
// Keep the high water mark across reconnects. A gap needs a snapshot even if a later
// event (for example turn_ended) has already advanced the number.
export class SessionRecovery {
  private readonly sessions = new Map<string, { last: number; gap: boolean }>()

  observe(id: string, revision?: number) {
    if (revision === undefined) { return true }
    const previous = this.sessions.get(id)
    if (previous && revision <= previous.last) { return false }
    const gap = !!previous?.gap || revision > (previous?.last ?? 0) + 1
    this.sessions.set(id, { last: revision, gap })
    return true
  }

  snapshot(id: string, revision?: number) {
    if (revision === undefined) { this.sessions.delete(id); return true }
    if (revision < (this.sessions.get(id)?.last ?? -1)) { return false }
    this.sessions.set(id, { last: revision, gap: false })
    return true
  }

  confirmed(id: string) {
    const cursor = this.sessions.get(id)
    return cursor?.gap ? undefined : cursor?.last
  }

  forget(id: string) { this.sessions.delete(id) }
}
