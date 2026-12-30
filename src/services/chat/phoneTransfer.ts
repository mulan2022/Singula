import { createId } from '../../utils/id.js'
import { discoverCredentials, exportSharedKeys, transferSetting } from '../apiCredentials.js'
import { storedSummary, transferHistory } from './db.js'
import {
  CHAT_MEMORY_STORAGE_KEY, DIARY_STORAGE_KEY, LEGACY_CREDENTIALS, getActiveFolderId, readFolderValue, scopedStorageKey, writeFolderValue,
} from './folderStorage.js'
import { base64, decode, encode, partSize } from './historyNative.js'
import type { ChatFolder } from './types.js'

const apiKeys = ['api-key', 'provider-profiles', 'selected-model', 'dream-model', 'image-generation', 'sampling']
  .map(name => 'chat-demo:' + name).concat(LEGACY_CREDENTIALS)
const allKeys = [...apiKeys, 'chat-demo:thinking', 'chat-demo:search', 'chat-demo:compact',
  DIARY_STORAGE_KEY, CHAT_MEMORY_STORAGE_KEY]
const tables = ['sessions', 'files', 'diaries'] as const
type Send = (part: string) => Promise<void>
type Pull = () => Promise<string>
type Progress = (count: number, total: number) => void
type Folder = { name: string; id: string; settings: Record<string, string | null> }
type Manifest = { active: string; folders: Folder[]; total: number; sessions: number; api: boolean; sharedKeys?: string }

function requireValid(ok: unknown): asserts ok {
  if (!ok) { throw new Error('Invalid phone transfer') }
}

const memory = (text: string | null) => {
  if (!text) { return null }
  const data = JSON.parse(text)
  requireValid(data && typeof data === 'object' && !Array.isArray(data))
  // A new folder must never connect to the original folder's remote library.
  delete data.semanticPeer
  delete data.semanticLibrary
  if (data.recallMode === 'rag') { data.recallMode = 'bm25' }
  return JSON.stringify(data)
}

const sendRow = async (send: Send, value: object) => {
  const blob = encode(value)
  for (let offset = 0; offset < blob.size; offset += partSize) {
    const chunk = new Uint8Array(await blob.slice(offset, offset + partSize).arrayBuffer())
    await send((offset + partSize < blob.size ? ':' : '.') + base64(chunk))
  }
}

const pullRow = async (pull: Pull) => {
  const parts: BlobPart[] = []
  for (;;) {
    const frame = await pull()
    requireValid(frame[0] === '.' || frame[0] === ':')
    const data = atob(frame.slice(1))
    requireValid(data.length > 0 && data.length <= partSize && parts.length < 4096)
    const bytes = new Uint8Array(data.length)
    for (let i = 0; i < data.length; i++) { bytes[i] = data.charCodeAt(i) }
    parts.push(bytes)
    if (frame[0] === '.') { return decode(new Blob(parts)) }
  }
}

// A single read transaction holds a consistent snapshot. Never assemble a whole archive in RAM.
export const sendPhoneData = async (api: boolean, send: Send, progress: Progress) => {
  const result = await transferHistory('read', async tx => {
    const folders = (await tx.objectStore('folders').getAll()).map(({ id, name }) => ({
      id, name,
      settings: Object.fromEntries((api ? apiKeys : allKeys).map(key => [
        key, key === CHAT_MEMORY_STORAGE_KEY ? memory(readFolderValue(id, key)) :
          transferSetting(id, key),
      ])),
    }))
    const groups = api ? [] : await Promise.all(tables.map(async table => ({
      table, keys: await tx.objectStore(table).getAllKeys(),
    })))
    const total = groups.reduce((n, group) => n + group.keys.length, 0)
    const sessions = groups[0]?.keys.length ?? 0
    const header: Manifest = { active: getActiveFolderId(), folders, total, sessions, api, sharedKeys: exportSharedKeys() }
    await sendRow(send, header)
    let count = 0
    progress(0, total)
    for (const { table, keys } of groups) {
      for (const key of keys) {
        const row = table === 'diaries' && key.length === 3
          ? await tx.objectStore(table).get(key)
          : table !== 'diaries' && key.length === 2 ? await tx.objectStore(table).get(key) : undefined
        requireValid(row)
        await sendRow(send, { table, row })
        progress(++count, total)
      }
    }
    return { sessions, count: folders.length }
  })
  await send('end')
  return result
}

export const receivePhoneData = async (api: boolean, pull: Pull, progress: Progress, suffix: string) => {
  const header: Manifest = await pullRow(pull)
  requireValid(header.api === api && Array.isArray(header.folders) && header.folders.length &&
    Number.isSafeInteger(header.total) && header.total >= 0 && (!api || header.total === 0))
  const ids = new Map<string, string>()
  const folders: ChatFolder[] = []
  const written: [string, string][] = []
  const now = Date.now()
  try {
    const result = await transferHistory('write', async tx => {
      for (const item of header.folders) {
        requireValid(typeof item.id === 'string' && !ids.has(item.id) && typeof item.name === 'string' && item.name.trim())
        const id = createId()
        ids.set(item.id, id)
        const folder = { name: item.name + suffix, id, createdAt: now + folders.length, updatedAt: now }
        await tx.objectStore('folders').add(folder)
        folders.push(folder)
      }
      const active = ids.get(header.active)
      requireValid(active)
      progress(0, header.total)
      let sessions = 0
      for (let i = 0; i < header.total; i++) {
        const { table, row } = await pullRow(pull)
        const folderId = ids.get(row.folderId)
        requireValid(folderId)
        row.folderId = folderId
        if (table === 'sessions') {
          requireValid(typeof row.id === 'string' && typeof row.title === 'string' && Array.isArray(row.messages))
          await tx.objectStore('sessions').add(row)
          await tx.objectStore('sessionSummaries').add(storedSummary(row))
          sessions++
        } else if (table === 'files') {
          requireValid(typeof row.id === 'string' && row.blob instanceof Blob)
          await tx.objectStore('files').add(row)
        } else {
          requireValid(table === 'diaries' && typeof row.sessionId === 'string' && typeof row.day === 'string')
          await tx.objectStore('diaries').add(row)
        }
        progress(i + 1, header.total)
      }
      requireValid(sessions === header.sessions && await pull() === 'end')
      // Write only into fresh namespaces, after the complete authenticated stream arrives.
      // Keep provider credentials out of the SQLite history and its recovery snapshots.
      for (const [index, item] of header.folders.entries()) {
        const id = folders[index].id
        for (const key of api ? apiKeys : allKeys) {
          const value = item.settings[key]
          if (value === null || (value === undefined && (key === 'chat-demo:dream-model' || key === LEGACY_CREDENTIALS))) { continue }
          requireValid(typeof value === 'string')
          written.push([id, key])
          if (key === CHAT_MEMORY_STORAGE_KEY) {
            writeFolderValue(id, key, memory(value))
          } else {
            localStorage.setItem(scopedStorageKey(id, key), value)
          }
          requireValid(readFolderValue(id, key) === value)
        }
      }
      return { sessions, count: folders.length, folders, active }
    })
    discoverCredentials(header.sharedKeys)
    return result
  } catch (error) {
    for (const [id, key] of written) {
      try { writeFolderValue(id, key, null) } catch { /* No published folder references this ID. */ }
    }
    throw error
  }
}
