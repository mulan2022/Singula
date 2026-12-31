// One instance per Gateway. Only numbered response frames are cached, never
// the request, key, or a command that could start another model generation.
const windowSize = 16
const validToken = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)

export class ModelStreams {
  #jobs = new Map()
  #bytes = 0
  constructor({ retention = 120_000, capacity = 64 * 1024 * 1024 } = {}) {
    this.retention = retention
    this.capacity = capacity
  }

  #drop(job) {
    if (this.#jobs.get(job.id) !== job) return
    this.#jobs.delete(job.id)
    clearTimeout(job.timer)
    this.#bytes -= job.bytes
    job.frames.clear()
    job.send = undefined
    if (!job.complete) job.controller.abort()
  }

  #expire(job) {
    if (!job.timer) job.timer = setTimeout(() => this.#drop(job), this.retention).unref()
  }

  detach(send) {
    for (const job of this.#jobs.values()) {
      if (job.send !== send) continue
      job.send = undefined
      this.#expire(job)
    }
  }

  close() {
    for (const job of this.#jobs.values()) this.#drop(job)
  }

  #flush(job) {
    while (job.send && job.sent < Math.min(job.last, job.ack + windowSize)) {
      job.send(job.frames.get(++job.sent).message)
    }
  }

  open(id, token, controller, send) {
    const fail = code => send({ type: 'model/reply', requestId: id, kind: 'error', code })
    if (!validToken(token) || this.#jobs.has(id)) { fail('invalid'); return }
    if (this.#jobs.size >= 24) { fail('busy'); return }
    const job = { id, token, controller, send, frames: new Map(), bytes: 0, sent: 0, ack: 0, last: 0 }
    this.#jobs.set(id, job)
    return fields => {
      if (job.complete || controller.signal.aborted) return
      const size = 256 + Buffer.byteLength(fields.text ?? '')
      if (this.#bytes + size > this.capacity) {
        const receiver = job.send
        this.#drop(job)
        receiver?.({ type: 'model/reply', requestId: id, kind: 'error', code: 'buffer_full' })
        return
      }
      job.bytes += size
      this.#bytes += size
      const seq = ++job.last
      job.frames.set(seq, { size, message: { type: 'model/reply', requestId: id, seq, ...fields } })
      if (fields.kind === 'end' || fields.kind === 'error') {
        job.complete = true
        this.#expire(job)
      }
      this.#flush(job)
    }
  }

  control({ type, requestId, resumeToken, after }, send) {
    const job = this.#jobs.get(requestId)
    const resume = type === 'model/resume'
    const missing = () => {
      if (resume) send({ type: 'model/reply', requestId, kind: 'error', code: 'expired' })
    }
    if (!job || job.token !== resumeToken) return missing()
    if (type === 'model/cancel') return this.#drop(job)
    if (!resume && job.send !== send) return
    if (!Number.isSafeInteger(after) || after < job.ack || after > job.sent) return missing()
    for (let i = job.ack + 1; i <= after; ++i) {
      const { size } = job.frames.get(i)
      job.bytes -= size
      this.#bytes -= size
      job.frames.delete(i)
    }
    job.ack = after
    if (job.complete && job.ack === job.last) return this.#drop(job)
    if (resume) {
      clearTimeout(job.timer)
      job.timer = undefined
      job.send = send
      job.sent = after
      if (job.complete) this.#expire(job)
      send({ type: 'model/reply', requestId, kind: 'resumed' })
    }
    this.#flush(job)
  }
}
