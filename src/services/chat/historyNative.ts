/** Android only. The Java object is frame-visible. Its random capability is delivered to the main page only. */
declare global {
  interface Window {
    AndroidHistory?: {
      inspectVideo?(token: string, key: string, ms: number): string
      videoResult?(token: string, id: string): string
      event?(token: string, stage: number, count: number, reason: number): void
      call(token: string, operation: string, table: string, key: string, argument: string, part: number): string
    }
    __singulaHistory?: string
  }
}

export const hasNativeHistory = () => typeof window !== 'undefined' && !!window.AndroidHistory
export type Stage = 'starting' | 'copying' | 'ready' | 'protected' | 'failed' | 'backupFailed' | 'missingLegacy'
export const historyState: { stage: Stage; copied: number } = { stage: 'starting', copied: 0 }
// Diagnostic events contain only bounded codes and aggregate counts. Never pass raw exception text or keys.
export const historyEvent = (stage: number, count = 0, reason = 0) => {
  try {
    if (window.__singulaHistory) { window.AndroidHistory?.event?.(window.__singulaHistory, stage, count, reason) }
  } catch { /* Diagnostics must not affect persistence. */ }
}
export const reportHistoryFailure = (error: unknown) => {
  const messages = ['Bad migration source', 'Invalid primary key', 'Migration size mismatch',
    'Migration content mismatch', 'Migration key mismatch', 'Missing default folder', 'Missing legacy database',
    'Native database unavailable', 'Invalid numeric field', 'Reserved attachment field', 'Mismatched row',
    'Incomplete record', 'Invalid attachment', 'Incomplete attachment', 'Missing record', 'Truncated history']
  const kinds = ['Error','TypeError','RangeError','SyntaxError','NotFoundError','NotReadableError','SecurityError',
    'AbortError','DataError','UnknownError','QuotaExceededError','InvalidStateError','VersionError','TransactionInactiveError']
  const code = error instanceof Error ? messages.indexOf(error.message) + 1 : 0
  const category = error instanceof Error ? kinds.indexOf(error.name) + 1 : 0
  historyEvent(40, historyState.copied, code || 100 + category)
}
export const reportHistory = (stage: Stage, copied = 0) => {
  if (historyState.stage === 'protected' && stage === 'backupFailed') { return }
  Object.assign(historyState, { stage, copied })
  if (copied % 100 === 0) {
    historyEvent(1 + ['starting','copying','ready','protected','failed','backupFailed','missingLegacy'].indexOf(stage), copied)
  }
  window.dispatchEvent(new Event('singula-history-state'))
}

export const waitForHistory = async () => {
  for (let i = 0; i < 300 && !window.__singulaHistory; i++) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  if (!window.__singulaHistory) { throw new Error('Missing history capability') }
}

export const nativeCall = (method: string, table = '', key = '', argument = '', part = 0) => {
  const token = window.__singulaHistory
  if (!token) { throw new Error('History not initialized') }
  const output = window.AndroidHistory?.call(token, method, table, key, argument, part)
  if (typeof output !== 'string' || !output.startsWith('+')) {
    historyEvent(41, historyState.copied, 1 + ['state','begin','has','add','put','chunk','delete','keys','read',
      'commit','abort','memoryRead','memoryWrite','backup','restore','status'].indexOf(method))
    if (output === '!backup') { reportHistory('backupFailed') }
    if (output === '!protected') { reportHistory('protected') }
    if ((method === 'memoryWrite' || method === 'memoryRead') && historyState.stage !== 'protected') { reportHistory('failed') }
    throw new Error('History operation failed: ' + method)
  }
  return output.slice(1)
}

export const lastSnapshot = () => {
  if (!hasNativeHistory() || !window.__singulaHistory) { return 0 }
  try { return Number(nativeCall('status')) || 0 } catch { return 0 }
}

// Row format v1. A short JSON header references binary data by offset, including nested
// request captures and favorite snapshots. Never pass a multi-megabyte row through the bridge.
export const partSize = 96 * 1024
const marker = '$singulaBlobV1'
export const encode = (value: unknown) => {
  const blobs: Blob[] = []
  let size = 0
  const text = JSON.stringify(value, (_, v: unknown) => {
    if (v instanceof Blob) {
      const offset = size
      blobs.push(v)
      size += v.size
      return { [marker]: [offset, v.size, v.type] }
    }
    if (v && typeof v === 'object' && Object.hasOwn(v, marker)) { throw new Error('Reserved attachment field') }
    if (typeof v === 'number' && !Number.isFinite(v)) { throw new Error('Invalid numeric field') }
    return v
  })
  const json = new TextEncoder().encode(text)
  const header = new Uint8Array(4)
  new DataView(header.buffer).setUint32(0, json.length)
  return new Blob([header, json, ...blobs])
}

export const decode = async (row: Blob) => {
  const length = new DataView(await row.slice(0, 4).arrayBuffer()).getUint32(0)
  const start = 4 + length
  if (start > row.size) { throw new Error('Incomplete record') }
  let used = 0
  const result = JSON.parse(await row.slice(4, start).text(), (_, v) => {
    if (v && typeof v === 'object' && Object.hasOwn(v, marker)) {
      const [offset, size, type] = v[marker]
      if (offset !== used || !Number.isSafeInteger(size) || size < 0 || typeof type !== 'string') {
        throw new Error('Invalid attachment')
      }
      used += size
      return row.slice(start + offset, start + used, type)
    }
    return v
  })
  if (start + used !== row.size) { throw new Error('Incomplete attachment') }
  return result
}

export const base64 = (bytes: Uint8Array) => {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(text)
}

const unbase64 = (data: string) => {
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < bytes.length; i++) { bytes[i] = text.charCodeAt(i) }
  return bytes
}

/** A files row has exactly one blob, preceded by the small JSON envelope in encode(). */
export const readFileSlice = async (folderId: string, id: string, size: number, start: number, end: number) => {
  const key = JSON.stringify([folderId, id])
  const chunk = (part: number) => unbase64(nativeCall('read', 'files', key, '', part).slice(1))
  const first = chunk(0)
  const header = 4 + new DataView(first.buffer).getUint32(0)
  const row = JSON.parse(new TextDecoder().decode(first.subarray(4, header)))
  if (header > first.length || row.id !== id || row.folderId !== folderId ||
      row.blob?.[marker]?.[0] !== 0 || row.blob[marker][1] !== size) { throw Error('Invalid attachment') }
  const result = new Uint8Array(end - start)
  for (let pos = start; pos < end;) {
    const part = Math.floor((header + pos) / partSize)
    const offset = (header + pos) % partSize
    const data = (part ? chunk(part) : first).subarray(offset, offset + end - pos)
    if (!data.length) { throw Error('Incomplete attachment') }
    result.set(data, pos - start)
    pos += data.length
    if (part % 16 === 15) { await new Promise(resolve => setTimeout(resolve, 0)) }
  }
  return result
}

const readEncoded = async (table: string, key: string) => {
  const chunks: BlobPart[] = []
  for (let part = 0; ; part++) {
    const data = nativeCall('read', table, key, '', part)
    if (!data) {
      if (part > 0) { throw new Error('Truncated history') }
      return undefined
    }
    chunks.push(unbase64(data.slice(1)))
    if (chunks.length >= 64) { chunks.splice(0, chunks.length, new Blob(chunks)) }
    if (data[0] === '.') { return new Blob(chunks) }
    if (part % 16 === 15) { await new Promise(resolve => setTimeout(resolve, 0)) }
  }
}

export const readRow = async (table: string, key: string) => {
  const data = await readEncoded(table, key)
  return data && decode(data)
}

export const writeRow = async (table: string, key: string, value: object, add: boolean, verify = false) => {
  const row = encode(value)
  const entry = value as { folderId?: string; sessionId?: string; journalId?: string }
  const indexes = [entry.folderId, entry.sessionId, entry.journalId].map(item => JSON.stringify(item ?? '')).join('\n')
  nativeCall(add ? 'add' : 'put', table, key, indexes, Math.ceil(row.size / partSize))
  for (let offset = 0; offset < row.size; offset += partSize) {
    const bytes = new Uint8Array(await row.slice(offset, offset + partSize).arrayBuffer())
    nativeCall('chunk', table, key, base64(bytes), offset / partSize)
  }
  if (verify) {
    const saved = await readEncoded(table, key)
    if (!saved || saved.size !== row.size) { throw new Error('Migration size mismatch') }
    // Compare every byte, including all message branches and nested original attachment data.
    for (let offset = 0; offset < row.size; offset += partSize) {
      const source = new Uint8Array(await row.slice(offset, offset + partSize).arrayBuffer())
      const target = new Uint8Array(await saved.slice(offset, offset + partSize).arrayBuffer())
      if (source.some((n, i) => n !== target[i])) { throw new Error('Migration content mismatch') }
    }
    await decode(saved)
  }
}
