export const DEFAULT_FOLDER_ID = 'default'

const ACTIVE_FOLDER_KEY = 'chat-demo:active-folder'
const FOLDER_PREFIX = 'chat-demo:folder:'
export const CHAT_MEMORY_STORAGE_KEY = 'chat-demo:chat-memory'
export const DIARY_STORAGE_KEY = 'chat-demo:diary-enabled-at'
export const LEGACY_CREDENTIALS = 'chat-demo:legacy-endpoint-keys'

/** 这些旧 key 都属于文件夹；语言、主题等全局 UI 设置不在此列表中。 */
const FOLDER_SETTINGS_KEYS = [
  'chat-demo:api-key',
  'chat-demo:image-generation',
  'chat-demo:selected-model',
  'chat-demo:dream-model',
  'chat-demo:provider-profiles',
  LEGACY_CREDENTIALS,
  'chat-demo:thinking',
  'chat-demo:search',
  'chat-demo:tool-search',
  'chat-demo:code-mode',
  'chat-demo:compact',
  'chat-demo:phone-tools',
] as const
const SCOPED_KEYS = [...FOLDER_SETTINGS_KEYS, CHAT_MEMORY_STORAGE_KEY] as const

let currentFolderId = DEFAULT_FOLDER_ID
type MemoryStore = (op: 'memoryRead' | 'memoryWrite', key: string, value: string) => string
let memoryStore: MemoryStore | undefined
const savedMemory = new Map<string, string | null>()

/** Only folder memory and the active ID cross this boundary. Never copy provider keys. */
export const bindMemoryStorage = (store: MemoryStore) => {
  // A disabled or lost WebView storage area must not hide an existing native database.
  const legacy = new Map<string, string>()
  let activeId: string | null = null
  try {
    activeId = localStorage.getItem(ACTIVE_FOLDER_KEY)
    for (const key of Object.keys(localStorage)) {
      if (key !== CHAT_MEMORY_STORAGE_KEY &&
          (!key.startsWith(FOLDER_PREFIX) || !key.endsWith(':' + CHAT_MEMORY_STORAGE_KEY))) { continue }
      const value = localStorage.getItem(key)
      if (value !== null) { legacy.set(key, value) }
    }
  } catch { /* Native copies can still be read by folder ID. */ }
  let verified = 0
  for (const [key, old] of legacy) {
    const value = store('memoryRead', key, '')
    if (value === '') {
      store('memoryWrite', key, old)
      if (store('memoryRead', key, '') !== old) { throw new Error('Memory copy failed') }
    }
    if (value === '' || value === old) { verified++ }
    savedMemory.set(key, value === '' ? old : value === 'null' ? null : value)
  }
  memoryStore = store
  const active = store('memoryRead', ACTIVE_FOLDER_KEY, '')
  if (active) { currentFolderId = active }
  else {
    currentFolderId = activeId ?? DEFAULT_FOLDER_ID
    store('memoryWrite', ACTIVE_FOLDER_KEY, currentFolderId)
  }
  return verified
}

/** Only the folder identifiers survive outside the original history database. */
export const retainedFolderIds = () => {
  const ids = new Set([DEFAULT_FOLDER_ID])
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(FOLDER_PREFIX)) { continue }
    const suffix = key.slice(FOLDER_PREFIX.length)
    const end = suffix.indexOf(':')
    if (end <= 0) { continue }
    const encoded = suffix.slice(0, end)
    const id = decodeURIComponent(encoded)
    if (id && encodeURIComponent(id) === encoded) { ids.add(id) }
  }
  return Array.from(ids)
}

export const getActiveFolderId = () => currentFolderId

export const setActiveFolderId = (folderId: string, remember = true) => {
  if (remember && memoryStore && currentFolderId !== folderId) {
    memoryStore('memoryWrite', ACTIVE_FOLDER_KEY, folderId)
  }
  currentFolderId = folderId
  if (!remember) { return }
  try {
    localStorage.setItem(ACTIVE_FOLDER_KEY, folderId)
  } catch {
    // 存储不可用时仍在当前页面内保持文件夹上下文。
  }
}

export const readActiveFolderId = () => {
  if (memoryStore) { return currentFolderId }
  try {
    return localStorage.getItem(ACTIVE_FOLDER_KEY) ?? DEFAULT_FOLDER_ID
  } catch {
    return DEFAULT_FOLDER_ID
  }
}

export const scopedStorageKey = (folderId: string, legacyKey: string) =>
  `${FOLDER_PREFIX}${encodeURIComponent(folderId)}:${legacyKey}`

/** Keep only a creation timestamp outside IndexedDB. Never replace it when a new empty DB appears. */
export const historyStoreChanged = (folders: { id: string; createdAt: number }[], empty: boolean) => {
  const marker = 'chat-demo:history-created-at'
  const initial = folders.find(folder => folder.id === DEFAULT_FOLDER_ID)
  if (!initial) { return true }
  try {
    const previous = localStorage.getItem(marker)
    if (previous !== null && previous !== String(initial.createdAt)) { return true }
    const active = readActiveFolderId()
    if (!folders.some(folder => folder.id === active)) { return true }
    if (empty) {
      const prefixes = folders.map(folder => scopedStorageKey(folder.id, ''))
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (key?.startsWith(FOLDER_PREFIX) && !prefixes.some(prefix => key.startsWith(prefix))) { return true }
      }
      if (previous === null) {
        const memory = readFolderValue(DEFAULT_FOLDER_ID, CHAT_MEMORY_STORAGE_KEY)
        if (memory && Object.keys(JSON.parse(memory)?.checkpoints ?? {}).length) { return true }
      }
    }
    if (previous === null) { localStorage.setItem(marker, String(initial.createdAt)) }
  } catch {
    // Local storage is optional. A read error must not block access to IndexedDB.
  }
  return false
}

export const readFolderValue = (folderId: string, legacyKey: string) => {
  const key = scopedStorageKey(folderId, legacyKey)
  if (legacyKey === CHAT_MEMORY_STORAGE_KEY && memoryStore) {
    if (!savedMemory.has(key)) {
      const text = memoryStore('memoryRead', key, '')
      savedMemory.set(key, !text || text === 'null' ? null : text)
    }
    return savedMemory.get(key) ?? null
  }
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const writeFolderValue = (folderId: string, legacyKey: string, value: string | null) => {
  if (legacyKey === CHAT_MEMORY_STORAGE_KEY && memoryStore) {
    const key = scopedStorageKey(folderId, legacyKey)
    memoryStore('memoryWrite', key, value ?? 'null')
    savedMemory.set(key, value)
  }
  try {
    if (value === null) {
      localStorage.removeItem(scopedStorageKey(folderId, legacyKey))
    } else {
      localStorage.setItem(scopedStorageKey(folderId, legacyKey), value)
    }
  } catch (error) {
    // A full browser quota must not turn a failed Dream commit into a success.
    // Android already committed the canonical copy before this optional mirror.
    if (legacyKey === CHAT_MEMORY_STORAGE_KEY && !memoryStore) { throw error }
  }
}

/** 首次升级时复制旧配置；已存在的文件夹配置永远不被旧值覆盖。 */
export const migrateLegacyFolderStorage = () => {
  for (const key of SCOPED_KEYS) {
    try {
      const legacy = localStorage.getItem(key)
      const scoped = scopedStorageKey(DEFAULT_FOLDER_ID, key)
      if (legacy !== null && localStorage.getItem(scoped) === null) {
        localStorage.setItem(scoped, legacy)
      }
    } catch {
      // localStorage 不可用时，各读取函数会使用默认值。
    }
  }
}

export const copyFolderStorage = (sourceFolderId: string, targetFolderId: string) => {
  for (const key of FOLDER_SETTINGS_KEYS) {
    writeFolderValue(targetFolderId, key, readFolderValue(sourceFolderId, key))
  }
}

export const deleteFolderStorage = (folderId: string) => {
  writeFolderValue(folderId, 'chat-demo:sampling', null)
  for (const key of SCOPED_KEYS) {
    writeFolderValue(folderId, key, null)
  }
  writeFolderValue(folderId, DIARY_STORAGE_KEY, null)
}
