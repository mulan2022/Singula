import type { IDBPDatabase, StoreNames } from 'idb'
import type { ChatDB } from './db.js'
import { DEFAULT_FOLDER_ID, DEFAULT_FOLDER_NAME } from './types.js'
import { historyEvent, historyState, hasNativeHistory, nativeCall, readRow, reportHistory, reportHistoryFailure, waitForHistory, writeRow } from './historyNative.js'
import {
  bindMemoryStorage, CHAT_MEMORY_STORAGE_KEY, readActiveFolderId, readFolderValue,
  retainedFolderIds, setActiveFolderId,
} from './folderStorage.js'

export type HistoryTable = StoreNames<ChatDB>
export type HistoryMode = 'read' | 'write' | 'protect'
type Key<T extends HistoryTable> = ChatDB[T]['key']
type Value<T extends HistoryTable> = ChatDB[T]['value']
type Index = 'folderId' | 'folderSession' | 'folderJournal'
type Filter = string | [string, string]
type Legacy = () => Promise<IDBPDatabase<ChatDB>>
interface Rows<T extends HistoryTable> {
  getAll(folder?: string): Promise<Value<T>[]>
  getAllKeys(folder?: string): Promise<Key<T>[]>
  get(key: Key<T>): Promise<Value<T> | undefined>
  getKey(key: Key<T>): Promise<Key<T> | undefined>
  put(value: Value<T>): Promise<unknown>
  add(value: Value<T>): Promise<unknown>
  delete(key: Key<T>): Promise<void>
  index(name: Index): {
    getAll(value: Filter): Promise<Value<T>[]>
    getAllKeys(value: Filter): Promise<Key<T>[]>
  }
}
export interface HistoryTx {
  objectStore<T extends HistoryTable>(name: T): Rows<T>
}

const tables: HistoryTable[] = [
  'folders', 'sessions', 'sessionSummaries', 'files', 'requestJournals', 'requestPayloads',
  'favorites', 'favoriteSnapshots', 'diaries', 'sessionsStaging', 'filesStaging',
]
const primaryKey = (table: HistoryTable, value: object) => {
  const obj = value as Record<string, unknown>
  const fields = table === 'folders' || table === 'favorites' || table === 'favoriteSnapshots'
    ? [obj.id] : table === 'diaries' ? [obj.folderId, obj.sessionId, obj.day] : [obj.folderId, obj.id]
  if (!fields.every(v => typeof v === 'string')) { throw new Error('Invalid primary key') }
  return JSON.stringify(fields.length === 1 ? fields[0] : fields)
}

// Browser builds and the migration source keep the v15 schema and key ordering.
async function webTransaction<R>(legacy: Legacy, names: HistoryTable[], mode: HistoryMode, work: (tx: HistoryTx) => Promise<R>) {
  const db = await legacy()
  const tx = db.transaction(names, mode === 'read' ? 'readonly' : 'readwrite')
  const range = (folder?: string) => folder === undefined ? undefined : IDBKeyRange.bound([folder], [folder, []], false, true)
  const done = tx.done
  void done.catch(() => {})
  try {
    const result = await work({
      objectStore<T extends HistoryTable>(name: T): Rows<T> {
        const raw = tx.objectStore(name)
        // The operations below are the common subset of the typed v15 stores.
        const store = raw as unknown as Rows<T>
        return {
          getAll: folder => raw.getAll(range(folder)) as Promise<Value<T>[]>,
          getAllKeys: folder => raw.getAllKeys(range(folder)) as Promise<Key<T>[]>,
          get: key => store.get(key), getKey: key => store.getKey(key),
          put: item => store.put(item), add: item => store.add(item),
          delete: key => store.delete(key), index: field => store.index(field),
        }
      },
    })
    await done
    return result
  } catch (error) {
    try { tx.abort() } catch { /* Already aborted by IndexedDB. */ }
    await done.catch(() => {})
    throw error
  }
}

function nativeRows<T extends HistoryTable>(table: T): Rows<T> {
  const keys = async (index?: Index, filter?: Filter): Promise<Key<T>[]> => {
    const values = Array.isArray(filter) ? filter : [filter]
    const arg = values.map(v => JSON.stringify(v)).join('\n')
    const data = nativeCall('keys', table, index ?? '', arg)
    return data ? data.split('\n').map(k => JSON.parse(k)) : []
  }
  const get = async (key: Key<T>): Promise<Value<T> | undefined> => {
    const id = JSON.stringify(key)
    const value = await readRow(table, id)
    if (value !== undefined && primaryKey(table, value) !== id) { throw new Error('Mismatched row') }
    return value
  }
  const list = async (index?: Index, filter?: Filter) => {
    const rows: Value<T>[] = []
    for (const key of await keys(index, filter)) {
      const value = await get(key)
      if (value === undefined) { throw new Error('Missing record') }
      rows.push(value)
    }
    return rows
  }
  return {
    get,
    getKey: async key => nativeCall('has', table, JSON.stringify(key)) === '1' ? key : undefined,
    getAll: folder => list(folder === undefined ? undefined : 'folderId', folder),
    getAllKeys: folder => keys(folder === undefined ? undefined : 'folderId', folder),
    put: value => writeRow(table, primaryKey(table, value), value, false),
    add: value => writeRow(table, primaryKey(table, value), value, true),
    delete: async key => { nativeCall('delete', table, JSON.stringify(key)) },
    index: index => ({ getAll: filter => list(index, filter), getAllKeys: filter => keys(index, filter) }),
  }
}

const marker = 'singula:history:sqlite-v1'
let initialized = false
let queue: Promise<void> = Promise.resolve()

export const snapshotHistory = () => {
  const task = queue.then(() => {
    if (!initialized) { throw new Error('Not initialized') }
    nativeCall('backup')
    reportHistory('ready')
  })
  queue = task.catch(() => { reportHistory('backupFailed') })
  return queue
}

// Name enumeration is not authoritative. Probe the existing version without a schema
// change, aborting creation if there was no database. All other open failures propagate.
const probeLegacy = () => new Promise<boolean>((resolve, reject) => {
  const request = indexedDB.open('chat-demo')
  let missing = false
  request.onupgradeneeded = event => {
    missing = event.oldVersion === 0
    request.transaction?.abort()
  }
  request.onerror = event => {
    event.preventDefault()
    if (missing && request.error?.name === 'AbortError') { resolve(false) }
    else { reject(request.error ?? new Error('Legacy probe failed')) }
  }
  request.onsuccess = () => {
    request.result.close()
    resolve(true)
  }
})

const attachMemory = () => {
  const matched = bindMemoryStorage((op, key, value) => nativeCall(op, '', key, value))
  historyEvent(25, matched)
}

/** Explicit opt-in only. A lost WebView DB must never silently initialize empty history.
 * Reject stale confirmations if either database or a snapshot has since appeared.
 */
export const startWithRetainedData = (nameFor: (n: number) => string) => {
  const task = queue.then(async () => {
    if (initialized || historyState.stage !== 'missingLegacy' || localStorage.getItem(marker) !== null ||
        nativeCall('state') !== 'new' || await probeLegacy()) {
      throw new Error('Storage state changed')
    }
    reportHistory('copying')
    attachMemory()
    const ids = retainedFolderIds()
    const original = Object.entries(localStorage).filter(([key]) => key.startsWith('chat-demo:folder:'))
    const now = Date.now()
    const oldTime = Number(localStorage.getItem('chat-demo:history-created-at'))
    const created = Number.isSafeInteger(oldTime) && oldTime > 0 && oldTime <= now ? oldTime : now
    nativeCall('begin', '', '', 'migration')
    try {
      for (const [index, id] of ids.entries()) {
        const name = id === DEFAULT_FOLDER_ID ? DEFAULT_FOLDER_NAME : nameFor(index)
        await writeRow('folders', JSON.stringify(id), {
          id, name, createdAt: index === 0 ? created : now + index, updatedAt: now + index,
        }, true, true)
      }
      const keys = new Set(await nativeRows('folders').getAllKeys())
      if (keys.size !== ids.length || ids.some(id => !keys.has(id)) ||
          original.some(([key, value]) => localStorage.getItem(key) !== value)) {
        throw new Error('Retained data verification failed')
      }
      nativeCall('commit')
    } catch (error) {
      nativeCall('abort')
      throw error
    }
    historyEvent(26, ids.length)
    historyEvent(27, original.length)
    localStorage.setItem(marker, '1')
    if (!oldTime) { localStorage.setItem('chat-demo:history-created-at', String(created)) }
    const active = readActiveFolderId()
    if (!ids.includes(active) || (!readFolderValue(active, CHAT_MEMORY_STORAGE_KEY) &&
        readFolderValue(DEFAULT_FOLDER_ID, CHAT_MEMORY_STORAGE_KEY))) {
      setActiveFolderId(DEFAULT_FOLDER_ID)
    }
    nativeCall('backup')
    historyEvent(28)
  })
  queue = task.catch(() => {})
  return task
}

// Once the SQLite store is published, never touch the legacy DB again.
const initialize = async (legacy: Legacy) => {
  await waitForHistory()
  const state = nativeCall('state')
  if (state === 'new' && localStorage.getItem(marker) === null) {
    reportHistory('copying')
    const exists = await probeLegacy()
    historyEvent(10, Number(exists))
    if (!exists && (localStorage.getItem('chat-demo:history-created-at') !== null ||
      Object.keys(localStorage).some(k => k.endsWith('chat-demo:chat-memory')) || retainedFolderIds().length > 1)) {
      attachMemory()
      reportHistory('missingLegacy')
      throw new Error('Missing legacy database')
    }
    const db = exists ? await legacy() : null
    let count = 0
    nativeCall('begin', '', '', 'migration')
    try {
      if (!db) {
        const now = Date.now()
        await writeRow('folders', JSON.stringify(DEFAULT_FOLDER_ID), {
          id: DEFAULT_FOLDER_ID, name: DEFAULT_FOLDER_NAME, createdAt: now, updatedAt: now,
        }, true, true)
      }
      for (const table of tables) {
        if (!db) { break }
        const source = await db.getAllKeys(table)
        historyEvent(11 + tables.indexOf(table), source.length)
        for (const key of source) {
          const value = await db.get(table, key)
          const id = JSON.stringify(key)
          if (!value || primaryKey(table, value) !== id) { throw new Error('Bad migration source') }
          await writeRow(table, id, value, true, true)
          if (++count % 20 === 0) {
            reportHistory('copying', count)
            await new Promise(resolve => setTimeout(resolve, 1))
          }
        }
        const actual = new Set((await nativeRows(table).getAllKeys()).map(k => JSON.stringify(k)))
        const current = await db.getAllKeys(table)
        if (source.length !== actual.size || current.length !== actual.size ||
            !current.every(k => actual.has(JSON.stringify(k)))) { throw new Error('Migration key mismatch') }
      }
      if (nativeCall('has', 'folders', JSON.stringify(DEFAULT_FOLDER_ID)) !== '1') { throw new Error('Missing default folder') }
      historyEvent(22, count)
      nativeCall('commit')
      historyEvent(23, count)
    } catch (error) {
      nativeCall('abort')
      throw error
    }
  } else if (state !== 'ready') {
    reportHistory('protected')
    throw new Error('Native database unavailable')
  }
  try { localStorage.setItem(marker, '1') } catch { /* Native marker is authoritative. */ }
  attachMemory()
  historyEvent(24)
  initialized = true
  reportHistory('ready')
}

export function runHistory<R>(names: HistoryTable[], mode: HistoryMode, work: (tx: HistoryTx) => Promise<R>, legacy: Legacy): Promise<R> {
  if (!hasNativeHistory()) {
    // Never split new writes between SQLite and a stale WebView database if the bridge fails.
    if (typeof window !== 'undefined' && (window.location.origin === 'https://localhost' ||
        !!window.__singulaHistory)) {
      reportHistory('protected')
      return Promise.reject(new Error('Native storage bridge is missing'))
    }
    return webTransaction(legacy, names, mode, work)
  }
  // All callers, including favorites and headless tasks, share one ordered writer.
  const result = queue.then(async () => {
    if (!initialized) {
      try { await initialize(legacy) } catch (error) {
        reportHistoryFailure(error)
        if (historyState.stage !== 'protected' && historyState.stage !== 'missingLegacy') { reportHistory('failed') }
        throw error
      }
    }
    if (historyState.stage === 'protected') { throw new Error('Protected history') }
    nativeCall('begin', '', '', mode)
    try {
      const value = await work({ objectStore: nativeRows })
      nativeCall('commit')
      return value
    } catch (error) {
      reportHistoryFailure(error)
      nativeCall('abort')
      throw error
    }
  })
  queue = result.then(() => {}, () => {})
  return result
}
